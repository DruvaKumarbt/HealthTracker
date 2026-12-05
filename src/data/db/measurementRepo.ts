import {Measurement, MetricType, Source} from '../../domain/measurement';
import {NormalizedSample} from '../../domain/normalize';
import {enqueue} from './outboxRepo';
import {SqlDb} from './types';

export interface Clock {
  now(): number;
}
export type IdGen = () => string;

/** pending = waiting to upload · synced = server has it · local = device sample, never uploaded */
export type RecordSyncState = 'pending' | 'synced' | 'local';

export interface StoredMeasurement extends Measurement {
  syncStatus: RecordSyncState;
}

interface Row {
  id: string;
  metric: MetricType;
  value: number;
  measured_at: number;
  source: Source;
  external_id: string | null;
  updated_at: number;
  deleted_at: number | null;
  sync_status: RecordSyncState;
}

const map = (r: Row): StoredMeasurement => ({
  id: r.id,
  metric: r.metric,
  value: r.value,
  measuredAt: r.measured_at,
  source: r.source,
  externalId: r.external_id,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
  syncStatus: r.sync_status,
});

const toRecord = ({syncStatus: _ignored, ...record}: StoredMeasurement): Measurement => record;

export interface Cursor {
  measuredAt: number;
  id: string;
}

/** Stores the server's copy of a record locally and marks it synced (insert or replace). */
export async function saveServerCopy(tx: SqlDb, rec: Measurement): Promise<void> {
  await tx.run(
    `INSERT INTO measurements (id, metric, value, measured_at, source, external_id, updated_at, deleted_at, sync_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'synced')
     ON CONFLICT(id) DO UPDATE SET metric = excluded.metric, value = excluded.value, measured_at = excluded.measured_at,
       updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, sync_status = 'synced'`,
    [rec.id, rec.metric, rec.value, rec.measuredAt, rec.source, rec.externalId, rec.updatedAt, rec.deletedAt],
  );
}

export class MeasurementRepo {
  constructor(
    private readonly db: SqlDb,
    private readonly clock: Clock,
    private readonly newId: IdGen,
  ) {}

  /** Every manual write saves the row AND queues its upload in ONE transaction. */
  async create(input: {metric: MetricType; value: number; measuredAt: number}): Promise<StoredMeasurement> {
    const m: Measurement = {
      id: this.newId(),
      metric: input.metric,
      value: input.value,
      measuredAt: input.measuredAt,
      source: 'manual',
      externalId: null,
      updatedAt: this.clock.now(),
      deletedAt: null,
    };
    await this.save(m);
    return (await this.get(m.id))!;
  }

  async update(id: string, patch: {value?: number; measuredAt?: number}): Promise<StoredMeasurement> {
    const cur = await this.get(id);
    if (!cur || cur.deletedAt !== null) {
      throw new Error(`Measurement ${id} not found`);
    }
    if (cur.source !== 'manual') {
      throw new Error('Only manual measurements can be edited');
    }
    await this.save({
      ...toRecord(cur),
      value: patch.value ?? cur.value,
      measuredAt: patch.measuredAt ?? cur.measuredAt,
      updatedAt: this.clock.now(),
    });
    return (await this.get(id))!;
  }

  /** Deleting marks the row deleted (a "tombstone") so the delete can be uploaded too. */
  async remove(id: string): Promise<void> {
    const cur = await this.get(id);
    if (!cur || cur.deletedAt !== null) {
      return;
    }
    const now = this.clock.now();
    await this.save({...toRecord(cur), deletedAt: now, updatedAt: now});
  }

  private async save(m: Measurement): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.run(
        `INSERT INTO measurements (id, metric, value, measured_at, source, external_id, updated_at, deleted_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
         ON CONFLICT(id) DO UPDATE SET value = excluded.value, measured_at = excluded.measured_at,
           updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, sync_status = 'pending'`,
        [m.id, m.metric, m.value, m.measuredAt, m.source, m.externalId, m.updatedAt, m.deletedAt],
      );
      await enqueue(tx, {entityId: m.id, opId: this.newId(), record: m});
    });
  }

  async get(id: string): Promise<StoredMeasurement | null> {
    const r = await this.db.all<Row>(`SELECT * FROM measurements WHERE id = ?`, [id]);
    return r[0] ? map(r[0]) : null;
  }

  /** Keyset pagination: stable while new rows arrive and fast on years of data (unlike OFFSET). */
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

  /**
   * Imports device samples. They stay on this phone (no outbox): each device can read its own
   * provider again at any time. The unique (source, external_id) index makes re-imports safe.
   */
  async upsertDeviceSamples(samples: readonly NormalizedSample[]): Promise<number> {
    let inserted = 0;
    await this.db.transaction(async tx => {
      const now = this.clock.now();
      for (const s of samples) {
        const exists = await tx.all(`SELECT 1 FROM measurements WHERE source = 'device' AND external_id = ?`, [s.externalId]);
        if (exists.length > 0) {
          continue;
        }
        await tx.run(
          `INSERT INTO measurements (id, metric, value, measured_at, source, external_id, updated_at, deleted_at, sync_status)
           VALUES (?, ?, ?, ?, 'device', ?, ?, NULL, 'local')`,
          [this.newId(), s.metric, s.value, s.measuredAt, s.externalId, now],
        );
        inserted++;
      }
    });
    return inserted;
  }
}
