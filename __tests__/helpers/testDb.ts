import Database from 'better-sqlite3';
import {migrate} from '../../src/data/db/migrations';
import {Scalar, SqlDb} from '../../src/data/db/types';

/** In-memory SQLite with the production schema; same SQL as op-sqlite runs. */
export async function createTestDb(): Promise<SqlDb> {
  const raw = new Database(':memory:');
  let chain: Promise<unknown> = Promise.resolve();
  const base = {
    async run(sql: string, params: Scalar[] = []) {
      raw.prepare(sql).run(...params);
    },
    async all<T>(sql: string, params: Scalar[] = []) {
      return raw.prepare(sql).all(...params) as T[];
    },
  };
  const db: SqlDb = {
    ...base,
    transaction<T>(fn: (tx: SqlDb) => Promise<T>) {
      const next = chain.then(async () => {
        raw.exec('BEGIN');
        try {
          const out = await fn(base as unknown as SqlDb);
          raw.exec('COMMIT');
          return out;
        } catch (e) {
          raw.exec('ROLLBACK');
          throw e;
        }
      });
      chain = next.catch(() => undefined);
      return next;
    },
  };
  await migrate(db);
  return db;
}
