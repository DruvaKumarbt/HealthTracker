import {ApiError} from '../../src/data/api/types';
import {pickDisplayed} from '../../src/domain/conflict';
import {createHarness, Harness, T0} from '../helpers/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});

const serverValue = (id: string) => h.api.serverRecords().find(r => r.id === id)?.value;

describe('offline queue', () => {
  it('stores locally while offline, then syncs when back online', async () => {
    h.online.value = false;
    const m = await h.repo.create({metric: 'weight', value: 72.8, measuredAt: T0});
    await h.engine.trigger();
    expect(h.engine.getStatus()).toMatchObject({phase: 'offline', pending: 1});
    expect(h.api.serverRecords()).toHaveLength(0);
    expect((await h.repo.get(m.id))?.syncStatus).toBe('pending');

    h.online.value = true;
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(72.8);
    expect(h.engine.getStatus()).toMatchObject({phase: 'idle', pending: 0});
    expect((await h.repo.get(m.id))?.syncStatus).toBe('synced');
  });

  it('coalesces create+edits into a single request with the final value', async () => {
    const m = await h.repo.create({metric: 'weight', value: 72.8, measuredAt: T0});
    await h.repo.update(m.id, {value: 72.7});
    await h.repo.update(m.id, {value: 72.6});
    expect((await h.outbox.forEntity(m.id))).toHaveLength(1);
    await h.engine.trigger();
    expect(h.api.requestLog).toHaveLength(1);
    expect(serverValue(m.id)).toBe(72.6);
  });

  it('cancels a never-synced record entirely when deleted offline', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.repo.remove(m.id);
    expect(await h.repo.get(m.id)).toBeNull();
    await h.engine.trigger();
    expect(h.api.requestLog).toHaveLength(0);
  });

  it('syncs a delete of an already-synced record as a tombstone', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    await h.repo.remove(m.id);
    await h.engine.trigger();
    expect(h.api.serverRecords()[0].deletedAt).not.toBeNull();
    expect(await h.repo.listPage({metric: 'weight', limit: 10})).toHaveLength(0);
  });

  it('queues an edit made while the create is in flight and rebases it after the ack', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    const op = (await h.outbox.nextDue(T0))!;
    await h.outbox.markSending(op.opId); // simulate request in flight
    await h.repo.update(m.id, {value: 71}); // must NOT rewrite the in-flight op
    expect(await h.outbox.forEntity(m.id)).toHaveLength(2);
    await h.outbox.resetSending();
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(71);
    expect(h.api.serverRecords()[0].version).toBe(2);
  });
});

describe('retry & failure handling', () => {
  it('backs off on 503 and succeeds on a later attempt', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    h.api.injectFailures([new ApiError('retryable', 'down', 503)]);
    await h.engine.trigger();
    let [op] = await h.outbox.forEntity(m.id);
    expect(op).toMatchObject({state: 'pending', attempts: 1});
    expect(op.nextAttemptAt).toBe(T0 + 1000); // base * 2^0, jitter pinned to max
    expect(h.engine.getStatus().phase).toBe('error');
    expect(h.scheduled.at(-1)?.ms).toBe(1000); // retry timer armed

    await h.engine.trigger(); // too early: nothing is due
    expect(h.api.requestLog).toHaveLength(0);

    h.clock.t += 1000;
    h.scheduled.at(-1)!.fn();
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(70);
    [op] = await h.outbox.forEntity(m.id);
    expect(op).toBeUndefined();
  });

  it('grows delay exponentially and caps it', async () => {
    await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      h.api.injectFailures([new ApiError('retryable', 'down', 503)]);
      await h.engine.trigger();
      delays.push(h.scheduled.at(-1)!.ms);
      h.clock.t += 10 * 60_000;
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  });

  it('does not duplicate when the response is lost after the server applied it', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    h.api.config.lostResponseRate = 1;
    h.api.config.offline = false;
    // random() = 0.99 < 1 -> response lost every time
    await h.engine.trigger();
    expect(h.api.serverRecords()).toHaveLength(1);
    expect((await h.outbox.forEntity(m.id))[0].attempts).toBe(1);

    h.api.config.lostResponseRate = 0;
    h.clock.t += 5000;
    await h.engine.trigger();
    expect(h.api.serverRecords()).toHaveLength(1);
    expect(h.api.serverRecords()[0].version).toBe(1); // applied exactly once
    expect(await h.outbox.forEntity(m.id)).toHaveLength(0);
  });

  it('is idempotent when the server receives the same request twice', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.repo.update(m.id, {value: 71});
    h.api.config.duplicateRequestRate = 1;
    await h.engine.trigger();
    expect(h.api.serverRecords()[0].version).toBe(1);
  });

  it('marks 4xx rejections failed, keeps syncing others, and supports retry', async () => {
    const a = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    const b = await h.repo.create({metric: 'weight', value: 71, measuredAt: T0 + 1});
    h.api.injectFailures([new ApiError('rejected', 'bad', 422)]);
    await h.engine.trigger();
    expect(serverValue(a.id)).toBeUndefined();
    expect(serverValue(b.id)).toBe(71);
    expect(h.engine.getStatus()).toMatchObject({phase: 'error', failed: 1});
    await h.engine.retryFailed();
    expect(serverValue(a.id)).toBe(70);
    expect(h.engine.getStatus()).toMatchObject({phase: 'idle', failed: 0});
  });
});

describe('lifecycle', () => {
  it('recovers ops left in `sending` by a killed app', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    const op = (await h.outbox.nextDue(T0))!;
    await h.outbox.markSending(op.opId); // app killed mid-request
    expect(await h.outbox.nextDue(T0)).toBeNull(); // would be stuck forever without recovery

    const fresh = h.makeEngine(); // new process
    await fresh.start();
    expect(serverValue(m.id)).toBe(70);
  });

  it('coalesces concurrent triggers (single-flight)', async () => {
    await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await Promise.all([h.engine.trigger(), h.engine.trigger(), h.engine.trigger()]);
    expect(h.api.requestLog).toHaveLength(1);
  });
});

describe('conflicts & ordering', () => {
  it('server wins when its copy is newer (other device edited later)', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    h.clock.t += 1000;
    await h.repo.update(m.id, {value: 71}); // local edit @ T0+1000
    const server = h.api.serverRecords()[0];
    h.api.seedRemote({...server, value: 69.5, updatedAt: T0 + 5000}); // other device, later
    await h.engine.trigger();
    expect((await h.repo.get(m.id))?.value).toBe(69.5);
    expect(await h.outbox.forEntity(m.id)).toHaveLength(0);
  });

  it('local wins and is re-pushed when the local edit is newer', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    const server = h.api.serverRecords()[0];
    h.api.seedRemote({...server, value: 69.5, updatedAt: T0 + 100});
    h.clock.t += 5000;
    await h.repo.update(m.id, {value: 71}); // newer than the remote edit
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(71);
    expect((await h.repo.get(m.id))?.syncStatus).toBe('synced');
  });

  it('pull never overwrites an entity with unsynced local edits', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    await h.repo.update(m.id, {value: 71}); // pending
    h.api.seedRemote({...h.api.serverRecords()[0], value: 60, updatedAt: T0 + 9});
    h.online.value = false;
    await h.engine.trigger();
    expect((await h.repo.get(m.id))?.value).toBe(71);
  });

  it('ignores stale or duplicate pulled versions', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    const stale = {...h.api.serverRecords()[0], value: 1, version: 1};
    await h.syncState.set('pull_cursor', '0');
    // replay an old version of the record through a pull
    const apiPull = h.api.pull.bind(h.api);
    h.api.pull = async () => ({records: [stale], cursor: 99});
    await h.engine.trigger();
    h.api.pull = apiPull;
    expect((await h.repo.get(m.id))?.value).toBe(70);
  });

  it('pulls records created on another device', async () => {
    h.api.seedRemote({
      id: 'remote-1', metric: 'weight', value: 80, measuredAt: T0, source: 'manual',
      externalId: null, updatedAt: T0, version: 1, deletedAt: null,
    });
    await h.engine.trigger();
    expect((await h.repo.get('remote-1'))?.value).toBe(80);
  });

  it('10:01-10:04 scenario: user 72.8 -> device 72.5 -> user edit 72.6, offline then synced', async () => {
    h.online.value = false;
    const user = await h.repo.create({metric: 'weight', value: 72.8, measuredAt: T0});
    h.clock.t += 60_000;
    await h.repo.upsertDeviceSamples([{metric: 'weight', value: 72.5, measuredAt: T0 + 60_000, externalId: 'mock:1'}]);
    h.clock.t += 60_000;
    await h.repo.update(user.id, {value: 72.6});
    h.online.value = true;
    await h.engine.trigger();

    const rows = await h.repo.inRange('weight', T0 - 1000, T0 + 3_600_000);
    expect(pickDisplayed(rows)?.value).toBe(72.6);
    expect(serverValue(user.id)).toBe(72.6);
    expect(h.api.requestLog).toHaveLength(1); // device sample never synced; edits coalesced
  });
});

describe('repository', () => {
  it('device import is idempotent', async () => {
    const s = [{metric: 'steps' as const, value: 1000, measuredAt: T0, externalId: 'p:1'}];
    expect(await h.repo.upsertDeviceSamples(s)).toBe(1);
    expect(await h.repo.upsertDeviceSamples(s)).toBe(0);
  });

  it('keyset pagination returns stable, non-overlapping pages', async () => {
    for (let i = 0; i < 25; i++) {
      await h.repo.create({metric: 'weight', value: 70 + i / 10, measuredAt: T0 + i * 1000});
    }
    const p1 = await h.repo.listPage({metric: 'weight', limit: 10});
    const last = p1[p1.length - 1];
    const p2 = await h.repo.listPage({metric: 'weight', limit: 10, after: {measuredAt: last.measuredAt, id: last.id}});
    const p3 = await h.repo.listPage({metric: 'weight', limit: 10, after: {measuredAt: p2[9].measuredAt, id: p2[9].id}});
    const ids = [...p1, ...p2, ...p3].map(r => r.id);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
    expect(p1[0].measuredAt).toBeGreaterThan(p2[0].measuredAt);
  });
});
