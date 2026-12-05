import {SqlDb} from './types';

export type OpType = 'create' | 'update' | 'delete';
export type OpState = 'pending' | 'sending' | 'failed';

export interface OutboxOp {
  seq: number;
  opId: string;
  entityId: string;
  op: OpType;
  payload: string;
  baseVersion: number;
  attempts: number;
  nextAttemptAt: number;
  state: OpState;
  lastError: string | null;
}

interface Row {
  seq: number;
  op_id: string;
  entity_id: string;
  op: OpType;
  payload: string;
  base_version: number;
  attempts: number;
  next_attempt_at: number;
  state: OpState;
  last_error: string | null;
}

const map = (r: Row): OutboxOp => ({
  seq: r.seq,
  opId: r.op_id,
  entityId: r.entity_id,
  op: r.op,
  payload: r.payload,
  baseVersion: r.base_version,
  attempts: r.attempts,
  nextAttemptAt: r.next_attempt_at,
  state: r.state,
  lastError: r.last_error,
});

/**
 * Enqueues a local mutation, coalescing into the entity's latest *pending* op so
 * the server sees one request per burst of edits. Ops already `sending` are
 * never rewritten (the in-flight request must stay identical for idempotency).
 * Must be called inside the same transaction as the row mutation.
 */
export async function enqueueOp(
  tx: SqlDb,
  args: {
    opId: string;
    entityId: string;
    op: OpType;
    payload: unknown;
    baseVersion: number;
  },
): Promise<void> {
  const payload = JSON.stringify(args.payload);
  const latest = await tx.all<Row>(
    `SELECT * FROM outbox WHERE entity_id = ? ORDER BY seq DESC LIMIT 1`,
    [args.entityId],
  );
  const last = latest[0];
  if (last && last.state === 'pending') {
    if (last.op === 'create' && args.op === 'update') {
      await tx.run(`UPDATE outbox SET payload = ? WHERE seq = ?`, [payload, last.seq]);
      return;
    }
    if (last.op === 'update' && args.op === 'update') {
      await tx.run(`UPDATE outbox SET payload = ? WHERE seq = ?`, [payload, last.seq]);
      return;
    }
    if (last.op === 'update' && args.op === 'delete') {
      await tx.run(`UPDATE outbox SET op = 'delete', payload = ? WHERE seq = ?`, [payload, last.seq]);
      return;
    }
  }
  await tx.run(
    `INSERT INTO outbox (op_id, entity_id, op, payload, base_version) VALUES (?, ?, ?, ?, ?)`,
    [args.opId, args.entityId, args.op, payload, args.baseVersion],
  );
}

export class OutboxRepo {
  constructor(private readonly db: SqlDb) {}

  /**
   * Head op per entity that is due. Per-entity FIFO; entities with a failed op
   * are blocked so later edits can't leapfrog a rejected one.
   */
  async nextDue(now: number): Promise<OutboxOp | null> {
    const rows = await this.db.all<Row>(
      `SELECT * FROM outbox o
        WHERE o.state = 'pending' AND o.next_attempt_at <= ?
          AND o.seq = (SELECT MIN(seq) FROM outbox o2 WHERE o2.entity_id = o.entity_id)
        ORDER BY o.seq LIMIT 1`,
      [now],
    );
    return rows[0] ? map(rows[0]) : null;
  }

  async get(opId: string): Promise<OutboxOp | null> {
    const rows = await this.db.all<Row>(`SELECT * FROM outbox WHERE op_id = ?`, [opId]);
    return rows[0] ? map(rows[0]) : null;
  }

  async forEntity(entityId: string): Promise<OutboxOp[]> {
    const rows = await this.db.all<Row>(
      `SELECT * FROM outbox WHERE entity_id = ? ORDER BY seq`,
      [entityId],
    );
    return rows.map(map);
  }

  async markSending(opId: string): Promise<void> {
    await this.db.run(`UPDATE outbox SET state = 'sending' WHERE op_id = ?`, [opId]);
  }

  async markRetry(opId: string, nextAttemptAt: number, error: string): Promise<void> {
    await this.db.run(
      `UPDATE outbox SET state = 'pending', attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE op_id = ?`,
      [nextAttemptAt, error, opId],
    );
  }

  async markFailed(opId: string, error: string): Promise<void> {
    await this.db.run(
      `UPDATE outbox SET state = 'failed', last_error = ? WHERE op_id = ?`,
      [error, opId],
    );
  }

  /** Crash recovery: anything left `sending` was interrupted. Safe: server is idempotent. */
  async resetSending(): Promise<number> {
    const before = await this.db.all<{c: number}>(
      `SELECT COUNT(*) c FROM outbox WHERE state = 'sending'`,
    );
    await this.db.run(`UPDATE outbox SET state = 'pending' WHERE state = 'sending'`);
    return Number(before[0]?.c ?? 0);
  }

  async counts(): Promise<{pending: number; failed: number}> {
    const rows = await this.db.all<{state: OpState; c: number}>(
      `SELECT state, COUNT(*) c FROM outbox GROUP BY state`,
    );
    const get = (s: OpState) => Number(rows.find(r => r.state === s)?.c ?? 0);
    return {pending: get('pending') + get('sending'), failed: get('failed')};
  }

  async earliestRetryAt(): Promise<number | null> {
    const rows = await this.db.all<{t: number | null}>(
      `SELECT MIN(next_attempt_at) t FROM outbox WHERE state = 'pending'`,
    );
    return rows[0]?.t ?? null;
  }

  /** User chose "retry" on failed ops. */
  async retryFailed(): Promise<void> {
    await this.db.run(
      `UPDATE outbox SET state = 'pending', attempts = 0, next_attempt_at = 0, last_error = NULL WHERE state = 'failed'`,
    );
  }

  async failedOps(): Promise<OutboxOp[]> {
    const rows = await this.db.all<Row>(`SELECT * FROM outbox WHERE state = 'failed' ORDER BY seq`);
    return rows.map(map);
  }
}
