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

  it('keeps one upload per record, holding its latest value', async () => {
    const m = await h.repo.create({metric: 'weight', value: 72.8, measuredAt: T0});
    await h.repo.update(m.id, {value: 72.7});
    await h.repo.update(m.id, {value: 72.6});
    expect((await h.outbox.counts()).pending).toBe(1);
    await h.engine.trigger();
    expect(h.api.requestLog).toHaveLength(1);
    expect(serverValue(m.id)).toBe(72.6);
  });

  it('uploads a delete as a tombstone, even for a record that never synced', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.repo.remove(m.id);
    expect(await h.repo.listPage({metric: 'weight', limit: 10})).toHaveLength(0);
    await h.engine.trigger();
    expect(h.api.serverRecords()[0].deletedAt).not.toBeNull();
  });

  it('syncs a delete of an already-synced record', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    await h.repo.remove(m.id);
    await h.engine.trigger();
    expect(h.api.serverRecords()[0].deletedAt).not.toBeNull();
    expect(await h.repo.listPage({metric: 'weight', limit: 10})).toHaveLength(0);
  });

  it('does not lose an edit made while the previous upload is in flight', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    const realPush = h.api.push.bind(h.api);
    let edited = false;
    h.api.push = async req => {
      const res = await realPush(req);
      if (!edited) {
        edited = true;
        h.clock.t += 1000;
        await h.repo.update(m.id, {value: 71}); // user edits before the first ack arrives
      }
      return res;
    };
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(71);
    expect((await h.repo.get(m.id))?.value).toBe(71);
    expect((await h.outbox.counts()).pending).toBe(0);
  });
});

describe('retry & failure handling', () => {
  it('backs off on 503 and succeeds on a later attempt', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    h.api.injectFailures([new ApiError('retryable', 'down', 503)]);
    await h.engine.trigger();
    expect(await h.outbox.forEntity(m.id)).toMatchObject({state: 'pending'}); // still queued
    expect(h.engine.getStatus().phase).toBe('error');
    expect(h.scheduled.at(-1)?.ms).toBe(1000); // retry timer armed

    h.scheduled.at(-1)!.fn(); // the timer fires
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(70);
    expect(await h.outbox.forEntity(m.id)).toBeNull();
  });

  it('grows the delay exponentially and caps it', async () => {
    await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      h.api.injectFailures([new ApiError('retryable', 'down', 503)]);
      await h.engine.trigger();
      delays.push(h.scheduled.at(-1)!.ms);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  });

  it('does not duplicate when the response is lost after the server applied it', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    h.api.config.lostResponseRate = 1; // random() = 0.99 < 1: the response is lost every time
    await h.engine.trigger();
    expect(h.api.serverRecords()).toHaveLength(1); // the server DID apply it
    expect(await h.outbox.forEntity(m.id)).not.toBeNull(); // but we never heard back, so it stays queued

    h.api.config.lostResponseRate = 0;
    await h.engine.trigger();
    expect(h.api.serverRecords()).toHaveLength(1);
    expect(new Set(h.api.requestLog.map(r => r.opId)).size).toBe(1); // same opId sent again
    expect(await h.outbox.forEntity(m.id)).toBeNull();
  });

  it('is idempotent when the server receives the same request twice', async () => {
    await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    h.api.config.duplicateRequestRate = 1;
    await h.engine.trigger();
    expect(h.api.requestLog).toHaveLength(2);
    expect(h.api.serverRecords()).toHaveLength(1);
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
  it('loses nothing when the app is killed: a new process uploads what is still queued', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    // (the app dies here, before any sync ran; only SQLite survives)
    await h.makeEngine().trigger();
    expect(serverValue(m.id)).toBe(70);
  });

  it('runs one sync at a time even if triggered repeatedly', async () => {
    await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await Promise.all([h.engine.trigger(), h.engine.trigger(), h.engine.trigger()]);
    expect(h.api.requestLog).toHaveLength(1);
  });
});

describe('conflicts & ordering (last write wins)', () => {
  it('server wins when its copy is newer (another device edited later)', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    h.clock.t += 1000;
    await h.repo.update(m.id, {value: 71}); // local edit @ T0+1000
    h.api.seedRemote({...h.api.serverRecords()[0], value: 69.5, updatedAt: T0 + 5000}); // other device, later
    await h.engine.trigger();
    expect((await h.repo.get(m.id))?.value).toBe(69.5);
    expect(await h.outbox.forEntity(m.id)).toBeNull();
  });

  it('local wins and is uploaded when the local edit is newer', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    h.api.seedRemote({...h.api.serverRecords()[0], value: 69.5, updatedAt: T0 + 100});
    h.clock.t += 5000;
    await h.repo.update(m.id, {value: 71}); // newer than the remote edit
    await h.engine.trigger();
    expect(serverValue(m.id)).toBe(71);
    expect((await h.repo.get(m.id))?.syncStatus).toBe('synced');
  });

  it('pull never overwrites a record whose upload is still queued', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    await h.repo.update(m.id, {value: 71});
    h.api.seedRemote({...h.api.serverRecords()[0], value: 60, updatedAt: T0 + 9});
    h.api.injectFailures([new ApiError('rejected', 'bad', 422)]); // our upload is refused, but the pull still runs
    await h.engine.trigger();
    expect((await h.repo.get(m.id))?.value).toBe(71);
  });

  it('ignores stale or duplicate pulled copies', async () => {
    const m = await h.repo.create({metric: 'weight', value: 70, measuredAt: T0});
    await h.engine.trigger();
    const stale = {...h.api.serverRecords()[0], value: 1, updatedAt: T0 - 1};
    h.api.pull = async () => ({records: [stale], cursor: 99}); // an old copy arrives late
    await h.engine.trigger();
    expect((await h.repo.get(m.id))?.value).toBe(70);
  });

  it('pulls records created on another device', async () => {
    h.api.seedRemote({
      id: 'remote-1', metric: 'weight', value: 80, measuredAt: T0, source: 'manual',
      externalId: null, updatedAt: T0, deletedAt: null,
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
    expect(h.api.requestLog).toHaveLength(1); // the device sample is never uploaded; the two edits became one upload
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
