import {SqlDb} from './types';

export class SyncStateRepo {
  constructor(private readonly db: SqlDb) {}
  async get(key: string): Promise<string | null> {
    const r = await this.db.all<{value: string}>(`SELECT value FROM sync_state WHERE key = ?`, [key]);
    return r[0]?.value ?? null;
  }
  async set(key: string, value: string, tx: SqlDb = this.db): Promise<void> {
    await tx.run(
      `INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  }
}
