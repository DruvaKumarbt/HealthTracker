export type Scalar = string | number | null;

/**
 * Minimal async SQL surface the repositories depend on. Production uses
 * op-sqlite (JSI, native thread); tests use better-sqlite3 in memory.
 */
export interface SqlDb {
  run(sql: string, params?: Scalar[]): Promise<void>;
  all<T = Record<string, Scalar>>(sql: string, params?: Scalar[]): Promise<T[]>;
  /** Runs `fn` atomically; rolls back if it throws. Not re-entrant. */
  transaction<T>(fn: (tx: SqlDb) => Promise<T>): Promise<T>;
}
