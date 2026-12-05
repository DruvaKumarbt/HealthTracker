import {ApiClient, ApiError} from '../data/api/types';
import {saveServerCopy} from '../data/db/measurementRepo';
import {OutboxOp, OutboxRepo} from '../data/db/outboxRepo';
import {SyncStateRepo} from '../data/db/syncStateRepo';
import {SqlDb} from '../data/db/types';
import {isNewer} from '../domain/conflict';
import {Measurement} from '../domain/measurement';

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  phase: SyncPhase;
  pending: number;
  failed: number;
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface SyncDeps {
  db: SqlDb;
  api: ApiClient;
  outbox: OutboxRepo;
  syncState: SyncStateRepo;
  clock: {now(): number};
  isOnline?: () => boolean;
  /** Injectable so tests can pin the retry delay and fire timers by hand. */
  random?: () => number;
  timers?: {set(fn: () => void, ms: number): unknown; clear(handle: unknown): void};
  backoff?: {baseMs: number; capMs: number};
}

const CURSOR_KEY = 'pull_cursor';

/**
 * Offline-first sync in two steps, repeated whenever something triggers it:
 *
 *   1. PUSH  send each queued upload to the server, one at a time
 *   2. PULL  ask the server for anything that changed since last time
 *
 * Why it is safe:
 *  - Uploads stay in the SQLite outbox until the server confirms them, so a crash,
 *    kill or lost connection just means "try again later".
 *  - Every upload carries an opId, and the server ignores an opId it has seen.
 *    Retrying (or a duplicate request) can never apply a change twice.
 *  - Conflicts: the later `updatedAt` wins, and we never overwrite a record that has
 *    an upload still waiting. Late, duplicate or out-of-order responses can't undo newer data.
 *  - Only one sync runs at a time; triggers that arrive meanwhile just ask for one more round.
 */
export class SyncEngine {
  private running: Promise<void> | null = null;
  private again = false;
  private timer: unknown = null;
  private failures = 0;
  private listeners = new Set<() => void>();
  private status: SyncStatus = {phase: 'idle', pending: 0, failed: 0, lastSyncedAt: null, lastError: null};

  private readonly random: () => number;
  private readonly backoff: {baseMs: number; capMs: number};
  private readonly timers: NonNullable<SyncDeps['timers']>;

  constructor(private readonly d: SyncDeps) {
    this.random = d.random ?? Math.random;
    this.backoff = d.backoff ?? {baseMs: 1000, capMs: 5 * 60_000};
    this.timers = d.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: h => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
  }

  // Arrow properties so they can be handed straight to React's useSyncExternalStore.
  getStatus = (): SyncStatus => this.status;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  /** Ask for a sync. Safe to call from anywhere, any number of times. */
  trigger(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.cycle();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** The user pressed "Retry" on uploads the server refused. */
  async retryFailed(): Promise<void> {
    await this.d.outbox.retryFailed();
    await this.trigger();
  }

  dispose(): void {
    this.clearTimer();
    this.listeners.clear();
  }

  // ---------------------------------------------------------------------------

  private async cycle(): Promise<void> {
    if (this.d.isOnline && !this.d.isOnline()) {
      await this.setStatus({phase: 'offline'});
      return;
    }
    await this.setStatus({phase: 'syncing', lastError: null});

    const error = (await this.push()) ?? (await this.pull());
    if (error) {
      this.scheduleRetry();
    } else {
      this.failures = 0;
      this.clearTimer();
    }

    const {failed} = await this.d.outbox.counts();
    if (error) {
      await this.setStatus({phase: 'error', lastError: error});
    } else {
      await this.setStatus({
        phase: failed > 0 ? 'error' : 'idle',
        lastSyncedAt: this.d.clock.now(),
        lastError: failed > 0 ? 'Some changes could not be synced' : null,
      });
    }
  }

  /** Sends queued uploads. Returns an error message if it had to stop, else null. */
  private async push(): Promise<string | null> {
    for (;;) {
      const op = await this.d.outbox.next();
      if (!op) {
        return null;
      }
      try {
        const serverCopy = await this.d.api.push({opId: op.opId, record: JSON.parse(op.payload) as Measurement});
        await this.confirm(op, serverCopy);
      } catch (e) {
        if (e instanceof ApiError && e.kind === 'rejected') {
          await this.d.outbox.markFailed(op.opId, e.message); // retrying can't help; keep going with the rest
          continue;
        }
        return errMsg(e); // network or server trouble: stop here and back off
      }
    }
  }

  /** The server accepted the upload: drop it from the queue and keep the server's copy. */
  private async confirm(op: OutboxOp, serverCopy: Measurement): Promise<void> {
    await this.d.db.transaction(async tx => {
      const stillQueued = await tx.all(`SELECT 1 FROM outbox WHERE op_id = ?`, [op.opId]);
      if (stillQueued.length === 0) {
        return; // the user edited the record meanwhile; the newer upload will handle it
      }
      await tx.run(`DELETE FROM outbox WHERE op_id = ?`, [op.opId]);
      await saveServerCopy(tx, serverCopy);
    });
  }

  /** Fetches changes made elsewhere. Returns an error message on failure, else null. */
  private async pull(): Promise<string | null> {
    try {
      const since = Number((await this.d.syncState.get(CURSOR_KEY)) ?? 0);
      const res = await this.d.api.pull(since);
      await this.d.db.transaction(async tx => {
        for (const remote of res.records) {
          await this.applyRemote(tx, remote);
        }
        const current = Number((await this.d.syncState.get(CURSOR_KEY)) ?? 0);
        if (res.cursor > current) {
          await this.d.syncState.set(CURSOR_KEY, String(res.cursor), tx);
        }
      });
      return null;
    } catch (e) {
      return errMsg(e);
    }
  }

  /** Keep a remote record only if it is genuinely newer and we have no upload waiting for it. */
  private async applyRemote(tx: SqlDb, remote: Measurement): Promise<void> {
    const queued = await tx.all(`SELECT 1 FROM outbox WHERE entity_id = ?`, [remote.id]);
    if (queued.length > 0) {
      return; // our own edit is still on its way; the push step settles it
    }
    const local = await tx.all<{updated_at: number}>(`SELECT updated_at FROM measurements WHERE id = ?`, [remote.id]);
    if (local[0] && !isNewer(remote, {updatedAt: Number(local[0].updated_at)})) {
      return; // duplicate or stale (out-of-order) delivery
    }
    await saveServerCopy(tx, remote);
  }

  /** Wait 1s, 2s, 4s, ... (max 5 min) with some randomness so many phones don't retry in lockstep. */
  private scheduleRetry(): void {
    const {baseMs, capMs} = this.backoff;
    const delay = Math.min(capMs, baseMs * 2 ** this.failures) * (0.5 + this.random() * 0.5);
    this.failures++;
    this.clearTimer();
    this.timer = this.timers.set(() => {
      this.timer = null;
      void this.trigger();
    }, Math.round(delay));
  }

  private clearTimer(): void {
    if (this.timer) {
      this.timers.clear(this.timer);
      this.timer = null;
    }
  }

  private async setStatus(patch: Partial<SyncStatus>): Promise<void> {
    const c = await this.d.outbox.counts();
    this.status = {...this.status, ...patch, pending: c.pending, failed: c.failed};
    this.listeners.forEach(l => l());
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
