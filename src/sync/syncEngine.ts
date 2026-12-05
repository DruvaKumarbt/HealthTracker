import {ApiClient, ApiError} from '../data/api/types';
import {Clock, MeasurementRepo, toPayload} from '../data/db/measurementRepo';
import {OutboxOp, OutboxRepo} from '../data/db/outboxRepo';
import {SyncStateRepo} from '../data/db/syncStateRepo';
import {SqlDb} from '../data/db/types';
import {resolveVersionConflict} from '../domain/conflict';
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
  measurements: MeasurementRepo;
  syncState: SyncStateRepo;
  clock: Clock;
  random?: () => number;
  isOnline?: () => boolean;
  timers?: {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
  backoff?: {baseMs: number; capMs: number};
}

const CURSOR_KEY = 'pull_cursor';

/**
 * Offline-first sync: push the outbox, then pull remote changes.
 *
 * Guarantees:
 *  - single-flight: one drain at a time; triggers arriving mid-flight coalesce into one re-run
 *  - at-least-once delivery + server idempotency (opId) == effectively once
 *  - crash safe: ops are durable; `sending` ops are reset to `pending` on start()
 *  - order-independent reads: remote data is applied only if strictly newer (version) and
 *    never over an entity with unsynced local edits, so late/duplicate/out-of-order
 *    responses can't regress state
 */
export class SyncEngine {
  private running: Promise<void> | null = null;
  private rerun = false;
  private timer: unknown = null;
  private pullGeneration = 0;
  private listeners = new Set<(s: SyncStatus) => void>();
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

  getStatus(): SyncStatus {
    return this.status;
  }

  subscribe(fn: (s: SyncStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Call once at app start: recovers ops interrupted by a kill, then syncs. */
  async start(): Promise<void> {
    await this.d.outbox.resetSending();
    await this.refreshCounts();
    await this.trigger();
  }

  /** Request a sync. Safe to call from anywhere, any number of times. */
  trigger(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.rerun = false;
          await this.cycle();
        } while (this.rerun);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** User chose "retry" on failed ops. */
  async retryFailed(): Promise<void> {
    await this.d.outbox.retryFailed();
    await this.trigger();
  }

  dispose(): void {
    if (this.timer) {
      this.timers.clear(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }

  // ---------------------------------------------------------------------------

  private online(): boolean {
    return this.d.isOnline ? this.d.isOnline() : true;
  }

  private async cycle(): Promise<void> {
    if (!this.online()) {
      await this.setStatus({phase: 'offline'});
      return;
    }
    await this.setStatus({phase: 'syncing', lastError: null});

    let blockedBy: string | null = null;
    try {
      blockedBy = await this.pushPhase();
      if (!blockedBy) {
        blockedBy = await this.pullPhase();
      }
    } catch (e) {
      blockedBy = e instanceof Error ? e.message : String(e);
    }

    await this.scheduleRetry();
    const counts = await this.d.outbox.counts();
    if (blockedBy) {
      await this.setStatus({phase: 'error', lastError: blockedBy});
    } else {
      await this.setStatus({
        phase: counts.failed > 0 ? 'error' : 'idle',
        lastSyncedAt: this.d.clock.now(),
        lastError: counts.failed > 0 ? 'Some changes could not be synced' : null,
      });
    }
  }

  /** Returns an error message if the queue should stop (retryable failure), else null. */
  private async pushPhase(): Promise<string | null> {
    for (;;) {
      const op = await this.d.outbox.nextDue(this.d.clock.now());
      if (!op) {
        return null;
      }
      const stop = await this.pushOne(op);
      if (stop) {
        return stop;
      }
    }
  }

  private async pushOne(op: OutboxOp): Promise<string | null> {
    await this.d.outbox.markSending(op.opId);
    try {
      const server = await this.d.api.push({
        opId: op.opId,
        op: op.op,
        record: JSON.parse(op.payload) as Measurement,
        baseVersion: op.baseVersion,
      });
      await this.applyAck(op, server);
      return null;
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.kind === 'conflict' && e.current) {
          await this.handleConflict(op, e.current);
          return null;
        }
        if (e.kind === 'rejected') {
          await this.d.outbox.markFailed(op.opId, e.message);
          return null;
        }
      }
      // network / retryable / unknown: back off and stop draining (head-of-line is intentional;
      // if the network is down every later op would fail too).
      await this.d.outbox.markRetry(op.opId, this.nextAttemptAt(op.attempts), errMsg(e));
      return errMsg(e);
    }
  }

  private nextAttemptAt(attempts: number): number {
    const {baseMs, capMs} = this.backoff;
    const raw = Math.min(capMs, baseMs * 2 ** attempts);
    const jittered = raw * (0.5 + this.random() * 0.5); // jitter avoids thundering herd
    return this.d.clock.now() + Math.round(jittered);
  }

  /** Server accepted the op. Idempotent: a duplicate/late ack for a removed op is ignored. */
  private async applyAck(op: OutboxOp, server: Measurement): Promise<void> {
    await this.d.db.transaction(async tx => {
      const still = await tx.all(`SELECT 1 FROM outbox WHERE op_id = ?`, [op.opId]);
      if (still.length === 0) {
        return; // stale response for an op that was already settled/cancelled
      }
      await tx.run(`DELETE FROM outbox WHERE op_id = ?`, [op.opId]);
      // Edits made while this op was in flight were based on the old version; rebase them.
      await tx.run(`UPDATE outbox SET base_version = ? WHERE entity_id = ? AND state = 'pending'`, [
        server.version,
        op.entityId,
      ]);
      const remaining = await tx.all<{c: number}>(`SELECT COUNT(*) c FROM outbox WHERE entity_id = ?`, [op.entityId]);
      if (Number(remaining[0].c) === 0) {
        await tx.run(
          `UPDATE measurements SET server_version = ?, version = ?, sync_status = 'synced' WHERE id = ?`,
          [server.version, server.version, op.entityId],
        );
      } else {
        await tx.run(`UPDATE measurements SET server_version = ? WHERE id = ?`, [server.version, op.entityId]);
      }
    });
  }

  private async handleConflict(op: OutboxOp, server: Measurement): Promise<void> {
    const local = await this.d.measurements.get(op.entityId);
    if (!local) {
      await this.d.outbox.markFailed(op.opId, 'Conflict on missing local record');
      return;
    }
    const {winner, resolved} = resolveVersionConflict(local, server);
    await this.d.db.transaction(async tx => {
      if (winner === 'local') {
        // Rebase our edit on the server's version and retry immediately.
        await tx.run(`UPDATE measurements SET server_version = ?, version = ? WHERE id = ?`, [
          server.version,
          resolved.version,
          op.entityId,
        ]);
        await tx.run(
          `UPDATE outbox SET state = 'pending', base_version = ?, payload = ? WHERE op_id = ?`,
          [server.version, JSON.stringify(toPayload({...local, version: resolved.version})), op.opId],
        );
        await tx.run(`UPDATE outbox SET base_version = ? WHERE entity_id = ? AND state = 'pending'`, [
          server.version,
          op.entityId,
        ]);
      } else {
        // Server copy is newer: adopt it and drop our now-obsolete local ops.
        await tx.run(`DELETE FROM outbox WHERE entity_id = ?`, [op.entityId]);
        await overwrite(tx, server);
      }
    });
  }

  /** Returns an error message on a retryable failure, else null. */
  private async pullPhase(): Promise<string | null> {
    const since = Number((await this.d.syncState.get(CURSOR_KEY)) ?? 0);
    const generation = ++this.pullGeneration;
    try {
      const res = await this.d.api.pull(since);
      if (generation !== this.pullGeneration) {
        return null; // superseded by a newer pull
      }
      await this.d.db.transaction(async tx => {
        for (const rec of res.records) {
          await applyRemote(tx, rec);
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

  private async scheduleRetry(): Promise<void> {
    if (this.timer) {
      this.timers.clear(this.timer);
      this.timer = null;
    }
    const at = await this.d.outbox.earliestRetryAt();
    if (at !== null && at > this.d.clock.now()) {
      this.timer = this.timers.set(() => {
        this.timer = null;
        void this.trigger();
      }, at - this.d.clock.now());
    }
  }

  private async refreshCounts(): Promise<void> {
    const c = await this.d.outbox.counts();
    await this.setStatus({pending: c.pending, failed: c.failed});
  }

  private async setStatus(patch: Partial<SyncStatus>): Promise<void> {
    const c = await this.d.outbox.counts();
    this.status = {...this.status, ...patch, pending: c.pending, failed: c.failed};
    this.listeners.forEach(l => l(this.status));
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function overwrite(tx: SqlDb, rec: Measurement): Promise<void> {
  await tx.run(
    `INSERT INTO measurements (id, metric, value, measured_at, source, external_id, updated_at, version, deleted_at, sync_status, server_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?)
     ON CONFLICT(id) DO UPDATE SET metric = excluded.metric, value = excluded.value, measured_at = excluded.measured_at,
       updated_at = excluded.updated_at, version = excluded.version, deleted_at = excluded.deleted_at,
       sync_status = 'synced', server_version = excluded.server_version`,
    [rec.id, rec.metric, rec.value, rec.measuredAt, rec.source, rec.externalId, rec.updatedAt, rec.version, rec.deletedAt, rec.version],
  );
}

/**
 * Applies a pulled record only if it is strictly newer than what we know AND the entity has
 * no unsynced local edits (those win locally and reconcile through push/409).
 */
async function applyRemote(tx: SqlDb, rec: Measurement): Promise<void> {
  const pending = await tx.all(`SELECT 1 FROM outbox WHERE entity_id = ?`, [rec.id]);
  if (pending.length > 0) {
    return;
  }
  const local = await tx.all<{server_version: number}>(`SELECT server_version FROM measurements WHERE id = ?`, [rec.id]);
  if (local[0] && Number(local[0].server_version) >= rec.version) {
    return; // duplicate or stale (out-of-order) delivery
  }
  await overwrite(tx, rec);
}
