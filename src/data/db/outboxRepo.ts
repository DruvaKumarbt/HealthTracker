import {SqlDb} from './types';

export type OpState = 'pending' | 'failed';

export interface OutboxOp {
  entityId: string;
  /** Idempotency key: the server ignores a repeat of an opId it has already applied. */
  opId: string;
  /** JSON snapshot of the record to upload (a deleted record is a snapshot with deletedAt set). */
  payload: string;
  state: OpState;
  lastError: string | null;
}

interface Row {
  entity_id: string;
  op_id: string;
  payload: string;
  state: OpState;
  last_error: string | null;
}

const map = (r: Row): OutboxOp => ({
  entityId: r.entity_id,
  opId: r.op_id,
  payload: r.payload,
  state: r.state,
  lastError: r.last_error,
});

/**
 * Queues "upload this record". There is one row per record: a newer edit simply
 * replaces the older snapshot and gets a fresh opId. Call it inside the same
 * transaction as the row write, so a record and its upload request never get out of step.
 */
export async function enqueue(tx: SqlDb, args: {entityId: string; opId: string; record: unknown}): Promise<void> {
  await tx.run(
    `INSERT INTO outbox (entity_id, op_id, payload) VALUES (?, ?, ?)
     ON CONFLICT(entity_id) DO UPDATE SET op_id = excluded.op_id, payload = excluded.payload,
       state = 'pending', last_error = NULL`,
    [args.entityId, args.opId, JSON.stringify(args.record)],
  );
}

export class OutboxRepo {
  constructor(private readonly db: SqlDb) {}

  /** The oldest waiting upload, or null when there is nothing to send. */
  async next(): Promise<OutboxOp | null> {
    const rows = await this.db.all<Row>(`SELECT * FROM outbox WHERE state = 'pending' ORDER BY rowid LIMIT 1`);
    return rows[0] ? map(rows[0]) : null;
  }

  async forEntity(entityId: string): Promise<OutboxOp | null> {
    const rows = await this.db.all<Row>(`SELECT * FROM outbox WHERE entity_id = ?`, [entityId]);
    return rows[0] ? map(rows[0]) : null;
  }

  /** The server permanently refused it. Stays visible so the user can retry. */
  async markFailed(opId: string, error: string): Promise<void> {
    await this.db.run(`UPDATE outbox SET state = 'failed', last_error = ? WHERE op_id = ?`, [error, opId]);
  }

  async retryFailed(): Promise<void> {
    await this.db.run(`UPDATE outbox SET state = 'pending', last_error = NULL WHERE state = 'failed'`);
  }

  async counts(): Promise<{pending: number; failed: number}> {
    const rows = await this.db.all<{state: OpState; c: number}>(`SELECT state, COUNT(*) c FROM outbox GROUP BY state`);
    const get = (s: OpState) => Number(rows.find(r => r.state === s)?.c ?? 0);
    return {pending: get('pending'), failed: get('failed')};
  }
}
