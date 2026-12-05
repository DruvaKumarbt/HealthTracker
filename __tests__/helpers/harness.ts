import {createMockApi, MockApi, MockApiConfig} from '../../src/data/api/mockApi';
import {MeasurementRepo} from '../../src/data/db/measurementRepo';
import {OutboxRepo} from '../../src/data/db/outboxRepo';
import {SyncStateRepo} from '../../src/data/db/syncStateRepo';
import {SqlDb} from '../../src/data/db/types';
import {SyncEngine} from '../../src/sync/syncEngine';
import {createTestDb} from './testDb';

export const T0 = Date.UTC(2026, 8, 21, 10, 0);

export interface Harness {
  db: SqlDb;
  api: MockApi;
  clock: {t: number; now(): number};
  online: {value: boolean};
  repo: MeasurementRepo;
  outbox: OutboxRepo;
  syncState: SyncStateRepo;
  engine: SyncEngine;
  scheduled: Array<{ms: number; fn: () => void}>;
  makeEngine(): SyncEngine;
}

export async function createHarness(apiConfig: Partial<MockApiConfig> = {}): Promise<Harness> {
  const db = await createTestDb();
  const clock = {t: T0, now() { return this.t; }};
  const online = {value: true};
  let n = 0;
  const newId = () => `id-${++n}`;
  const api = createMockApi({
    config: {latencyMs: 0, jitterMs: 0, ...apiConfig},
    random: () => 0.99, // never trips probabilistic faults unless a test lowers the thresholds
    sleep: async () => {},
  });
  const repo = new MeasurementRepo(db, clock, newId);
  const outbox = new OutboxRepo(db);
  const syncState = new SyncStateRepo(db);
  const scheduled: Array<{ms: number; fn: () => void}> = [];
  const makeEngine = () =>
    new SyncEngine({
      db, api, outbox, measurements: repo, syncState, clock,
      random: () => 1,
      isOnline: () => online.value,
      timers: {set: (fn, ms) => { const h = {ms, fn}; scheduled.push(h); return h; }, clear: () => {}},
      backoff: {baseMs: 1000, capMs: 60_000},
    });
  return {db, api, clock, online, repo, outbox, syncState, engine: makeEngine(), scheduled, makeEngine};
}
