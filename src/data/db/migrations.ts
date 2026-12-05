import {SqlDb} from './types';

/** Append-only. Index = schema version - 1; applied in order inside a transaction. */
const MIGRATIONS: readonly string[][] = [
  [
    // Every measurement the app knows about (manual + imported device samples).
    `CREATE TABLE measurements (
       id TEXT PRIMARY KEY NOT NULL,
       metric TEXT NOT NULL,
       value REAL NOT NULL,
       measured_at INTEGER NOT NULL,
       source TEXT NOT NULL,
       external_id TEXT,
       updated_at INTEGER NOT NULL,
       deleted_at INTEGER,
       sync_status TEXT NOT NULL
     )`,
    `CREATE INDEX idx_measurements_metric_time ON measurements(metric, measured_at DESC)`,
    // Re-importing the same device sample can never create a duplicate row.
    `CREATE UNIQUE INDEX idx_measurements_external ON measurements(source, external_id) WHERE external_id IS NOT NULL`,
    // Outbox: ONE row per record that still has to be uploaded (its latest snapshot).
    `CREATE TABLE outbox (
       entity_id TEXT PRIMARY KEY NOT NULL,
       op_id TEXT NOT NULL,
       payload TEXT NOT NULL,
       state TEXT NOT NULL DEFAULT 'pending',
       last_error TEXT
     )`,
    `CREATE TABLE sync_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
  ],
];

export async function migrate(db: SqlDb): Promise<void> {
  const rows = await db.all<{user_version: number}>('PRAGMA user_version');
  const current = Number(rows[0]?.user_version ?? 0);
  for (let v = current; v < MIGRATIONS.length; v++) {
    await db.transaction(async tx => {
      for (const stmt of MIGRATIONS[v]) {
        await tx.run(stmt);
      }
      await tx.run(`PRAGMA user_version = ${v + 1}`);
    });
  }
}
