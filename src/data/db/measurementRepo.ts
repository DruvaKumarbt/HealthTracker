import {Measurement, MetricType, Source} from '../../domain/measurement';
import {NormalizedSample} from '../../domain/normalize';
import {enqueueOp} from './outboxRepo';
import {SqlDb} from './types';

export interface Clock {
  now(): number;
}
export type IdGen = () => string;

export type SyncStatus = 'pending' | 'synced' | 'local';

export interface StoredMeasurement extends Measurement {
  syncStatus: SyncStatus;
  serverVersion: number;
}

interface Row {
  id: string;
  metric: MetricType;
  value: number;
  measured_at: number;
  source: Source;
  external_id: string | null;
  updated_at: number;
  version: number;
  deleted_at: number | null;
  sync_status: SyncStatus;
  server_version: number;
}

const map = (r: Row): StoredMeasurement => ({
  id: r.id,
  metric: r.metric,
  value: r.value,
  measuredAt: r.measured_at,
  source: r.source,
  externalId: r.external_id,
  updatedAt: r.updated_at,
  version: r.version,
  deletedAt: r.deleted_at,
  syncStatus: r.sync_status,
  serverVersion: r.server_version,
});

export interface Cursor {
  measuredAt: number;
  id: string;
}

/** Wire/payload shape for a synced (manual) record. */
export function toPayload(m: Measurement) {
  const {id, metric, value, measuredAt, source, externalId, updatedAt, version, deletedAt} = m;
  return {id, metric, value, measuredAt, source, externalId, updatedAt, version, deletedAt};
}

export class MeasurementRepo {
  constructor(
    private readonly db: SqlDb,
    private readonly clock: Clock,
    private readonly newId: IdGen,
  ) {}

  /** Local write + outbox entry in ONE transaction: no row without its op, no op without its row. */
  async create(input: {metric: MetricType; value: number; measuredAt: number}): Promise<StoredMeasurement> {
    const now = this.clock.now();
    const m: Measurement = {
      id: this.newId(),
      metric: input.metric,
      value: input.value,
      measuredAt: input.measuredAt,
      source: 'manual',
      externalId: null,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    };
    await this.db.transaction(async tx => {
      await tx.run(
        `INSERT INTO measurements (id, metric, value, measured_at, source, external_id, updated_at, version, deleted_at, sync_status, server_version)
         VALUES (?, ?, ?, ?, 'manual', NULL, ?, 1, NULL, 'pending', 0)`,
        [m.id, m.metric, m.value, m.measuredAt, m.updatedAt],
      );
      await enqueueOp(tx, {opId: this.newId(), entityId: m.id, op: 'create', payload: toPayload(m), baseVersion: 0});
    });
    return (await this.get(m.id))!;
  }

  async update(id: string, patch: {value?: number; measuredAt?: number}): Promise<StoredMeasurement> {
    await this.db.transaction(async tx => {
      const cur = await this.getIn(tx, id);
      if (!cur || cur.deletedAt !== null) {
        throw new Error(`Measurement ${id} not found`);
      }
      if (cur.source !== 'manual') {
        throw new Error('Only manual measurements can be edited');
      }
      const next: Measurement = {
        ...cur,
        value: patch.value ?? cur.value,
        measuredAt: patch.measuredAt ?? cur.measuredAt,
        updatedAt: this.clock.now(),
        version: cur.version + 1,
      };
      await tx.run(
        `UPDATE measurements SET value = ?, measured_at = ?, updated_at = ?, version = ?, sync_status = 'pending' WHERE id = ?`,
        [next.value, next.measuredAt, next.updatedAt, next.version, id],
      );
      await enqueueOp(tx, {opId: this.newId(), entityId: id, op: 'update', payload: toPayload(next), baseVersion: cur.serverVersion});
    });
    return (await this.get(id))!;
  }

  async remove(id: string): Promise<void> {
    await this.db.transaction(async tx => {
      const cur = await this.getIn(tx, id);
      if (!cur || cur.deletedAt !== null) {
        return;
      }
      // Never reached the server (create still pending, nothing in flight): cancel entirely.
      const ops = await tx.all<{op: string; state: string}>(
        `SELECT op, state FROM outbox WHERE entity_id = ? ORDER BY seq`,
        [id],
      );
      const neverSynced = ops.length > 0 && ops[0].op === 'create' && ops.every(o => o.state === 'pending');
      if (neverSynced) {
        await tx.run(`DELETE FROM outbox WHERE entity_id = ?`, [id]);
        await tx.run(`DELETE FROM measurements WHERE id = ?`, [id]);
        return;
      }
      const now = this.clock.now();
      const next: Measurement = {...cur, deletedAt: now, updatedAt: now, version: cur.version + 1};
      await tx.run(
        `UPDATE measurements SET deleted_at = ?, updated_at = ?, version = ?, sync_status = 'pending' WHERE id = ?`,
        [now, now, next.version, id],
      );
      await enqueueOp(tx, {opId: this.newId(), entityId: id, op: 'delete', payload: toPayload(next), baseVersion: cur.serverVersion});
    });
  }

  async get(id: string): Promise<StoredMeasurement | null> {
    return this.getIn(this.db, id);
  }

  private async getIn(db: SqlDb, id: string): Promise<StoredMeasurement | null> {
    const r = await db.all<Row>(`SELECT * FROM measurements WHERE id = ?`, [id]);
    return r[0] ? map(r[0]) : null;
  }

  /** Keyset pagination (stable under inserts; O(log n) per page unlike OFFSET). */
  async listPage(args: {metric: MetricType; limit: number; after?: Cursor}): Promise<StoredMeasurement[]> {
    const {metric, limit, after} = args;
    const rows = after
      ? await this.db.all<Row>(
          `SELECT * FROM measurements
            WHERE metric = ? AND deleted_at IS NULL
              AND (measured_at < ? OR (measured_at = ? AND id < ?))
            ORDER BY measured_at DESC, id DESC LIMIT ?`,
          [metric, after.measuredAt, after.measuredAt, after.id, limit],
        )
      : await this.db.all<Row>(
          `SELECT * FROM measurements WHERE metric = ? AND deleted_at IS NULL
            ORDER BY measured_at DESC, id DESC LIMIT ?`,
          [metric, limit],
        );
    return rows.map(map);
  }

  /** Live rows inside [start, end). Bounded by the chart window, never the full history. */
  async inRange(metric: MetricType, start: number, end: number): Promise<StoredMeasurement[]> {
    const rows = await this.db.all<Row>(
      `SELECT * FROM measurements WHERE metric = ? AND deleted_at IS NULL AND measured_at >= ? AND measured_at < ?
        ORDER BY measured_at`,
      [metric, start, end],
    );
    return rows.map(map);
  }

  async latest(metric: MetricType): Promise<StoredMeasurement | null> {
    const rows = await this.listPage({metric, limit: 1});
    return rows[0] ?? null;
  }

  /**
   * Imports device samples. Device data is re-derivable from the provider on each
   * device, so it stays local (no outbox). UNIQUE(source, external_id) makes this idempotent.
   */
  async upsertDeviceSamples(samples: readonly NormalizedSample[]): Promise<number> {
    let inserted = 0;
    await this.db.transaction(async tx => {
      const now = this.clock.now();
      for (const s of samples) {
        const exists = await tx.all(
          `SELECT 1 FROM measurements WHERE source = 'device' AND external_id = ?`,
          [s.externalId],
        );
        if (exists.length > 0) {
          continue;
        }
        await tx.run(
          `INSERT INTO measurements (id, metric, value, measured_at, source, external_id, updated_at, version, deleted_at, sync_status, server_version)
           VALUES (?, ?, ?, ?, 'device', ?, ?, 1, NULL, 'local', 0)`,
          [this.newId(), s.metric, s.value, s.measuredAt, s.externalId, now],
        );
        inserted++;
      }
    });
    return inserted;
  }
}
