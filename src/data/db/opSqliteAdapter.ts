import {open} from '@op-engineering/op-sqlite';
import {Scalar, SqlDb} from './types';

/** Production adapter over op-sqlite. Serializes transactions on one connection. */
export function openOpSqlite(name = 'healthtracker.db'): SqlDb {
  const db = open({name});
  let chain: Promise<unknown> = Promise.resolve();

  const base = {
    async run(sql: string, params?: Scalar[]) {
      await db.execute(sql, params);
    },
    async all<T>(sql: string, params?: Scalar[]) {
      const res = await db.execute(sql, params);
      return res.rows as unknown as T[];
    },
  };

  const self: SqlDb = {
    ...base,
    transaction<T>(fn: (tx: SqlDb) => Promise<T>): Promise<T> {
      const next = chain.then(async () => {
        await db.execute('BEGIN IMMEDIATE');
        try {
          const out = await fn(base as unknown as SqlDb);
          await db.execute('COMMIT');
          return out;
        } catch (e) {
          await db.execute('ROLLBACK');
          throw e;
        }
      });
      chain = next.catch(() => undefined);
      return next;
    },
  };
  return self;
}
