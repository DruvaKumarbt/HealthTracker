import {QueryClient} from '@tanstack/react-query';
import {createMockApi, MockApi} from '../data/api/mockApi';
import {migrate} from '../data/db/migrations';
import {MeasurementRepo} from '../data/db/measurementRepo';
import {openOpSqlite} from '../data/db/opSqliteAdapter';
import {OutboxRepo} from '../data/db/outboxRepo';
import {SyncStateRepo} from '../data/db/syncStateRepo';
import {SqlDb} from '../data/db/types';
import {MockHealthProvider} from '../integrations/health/mockProvider';
import {bindLifecycle, netInfoSource} from '../sync/lifecycle';
import {SyncEngine} from '../sync/syncEngine';
import {newId} from '../util/id';

export interface Services {
  db: SqlDb;
  repo: MeasurementRepo;
  outbox: OutboxRepo;
  api: MockApi;
  engine: SyncEngine;
  provider: MockHealthProvider;
  /** Dev-panel switch: pretend the device is offline without touching the radio. */
  flags: {online: boolean; simulatedOffline: boolean};
  dispose(): void;
}

/** Composition root: the only place concrete implementations are chosen. */
export async function createServices(queryClient: QueryClient): Promise<Services> {
  const db = openOpSqlite();
  await migrate(db);

  const clock = {now: () => Date.now()};
  const repo = new MeasurementRepo(db, clock, () => newId());
  const outbox = new OutboxRepo(db);
  const syncState = new SyncStateRepo(db);
  const api = createMockApi({config: {latencyMs: 400, jitterMs: 300}});
  const provider = new MockHealthProvider({dialect: 'B', historyDays: 120});
  const flags = {online: true, simulatedOffline: false};

  const engine = new SyncEngine({
    db, api, outbox, syncState, clock,
    isOnline: () => flags.online && !flags.simulatedOffline,
  });

  // Whenever a sync round ends, re-read the screens: a pull may have changed the data.
  engine.subscribe(() => {
    if (engine.getStatus().phase !== 'syncing') {
      void queryClient.invalidateQueries({queryKey: ['m']});
    }
  });

  const lifecycle = bindLifecycle(engine, {
    network: {
      subscribe: fn =>
        netInfoSource.subscribe(online => {
          flags.online = online;
          fn(online);
        }),
    },
  });
  void engine.trigger(); // anything left in the outbox by a previous run goes out now; the UI doesn't wait

  return {db, repo, outbox, api, engine, provider, flags, dispose: () => { lifecycle.dispose(); engine.dispose(); }};
}
