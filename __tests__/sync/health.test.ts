import {normalizeSamples} from '../../src/domain/normalize';
import {importHealthData} from '../../src/integrations/health/importHealthData';
import {MockHealthProvider} from '../../src/integrations/health/mockProvider';
import {bindLifecycle} from '../../src/sync/lifecycle';
import {createHarness, Harness, T0} from '../helpers/harness';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
const range = {from: T0 - 10 * 86_400_000, to: T0};
const mk = (dialect: 'A' | 'B' | 'C') => new MockHealthProvider({dialect, now: () => T0, historyDays: 30});

describe('health provider integration', () => {
  it('all three dialects normalize to the same canonical values', async () => {
    const results = await Promise.all(
      (['A', 'B', 'C'] as const).map(async d => {
        const {samples, rejected} = normalizeSamples(await mk(d).fetchSamples(range));
        expect(rejected).toHaveLength(0);
        const byKey = new Map(samples.map(s => [`${s.metric}@${s.measuredAt}`, s.value]));
        return byKey;
      }),
    );
    for (const [key, valueA] of results[0]) {
      // unit round-trips (lb/hours/litres) are rounded to 1dp at the source, so allow tolerance
      const tol = key.startsWith('weight') ? 0.1 : key.startsWith('sleep') ? 6 : key.startsWith('water') ? 50 : 0;
      for (const other of results.slice(1)) {
        expect(Math.abs((other.get(key) ?? NaN) - valueA)).toBeLessThanOrEqual(tol);
      }
    }
  });

  it('reports unavailable until permission is granted, without throwing', async () => {
    const p = mk('A');
    const r = await importHealthData(p, h.repo, range);
    expect(r).toMatchObject({status: 'unavailable', reason: 'permission_denied'});
    await p.requestPermission();
    expect(await importHealthData(p, h.repo, range)).toMatchObject({status: 'ok'});
  });

  it('is idempotent: re-importing the same window adds nothing', async () => {
    const p = mk('B');
    await p.requestPermission();
    const first = await importHealthData(p, h.repo, range);
    const second = await importHealthData(p, h.repo, range);
    expect(first.status === 'ok' && first.imported).toBeGreaterThan(0);
    expect(second.status === 'ok' && second.imported).toBe(0);
  });

  it('surfaces partial data (bad samples) and provider failure', async () => {
    const p = mk('C');
    await p.requestPermission();
    p.state.includeBadSamples = true;
    expect(await importHealthData(p, h.repo, range)).toMatchObject({status: 'partial', rejected: 2});
    p.state.failing = true;
    expect(await importHealthData(p, h.repo, range)).toMatchObject({status: 'failed'});
  });

  it('device data never enters the sync outbox', async () => {
    const p = mk('A');
    await p.requestPermission();
    await importHealthData(p, h.repo, range);
    expect(await h.outbox.counts()).toEqual({pending: 0, failed: 0});
  });
});

describe('lifecycle binding', () => {
  it('syncs on foreground and when connectivity is regained', async () => {
    let appCb: (s: any) => void = () => {};
    let netCb: (o: boolean) => void = () => {};
    const trigger = jest.fn().mockResolvedValue(undefined);
    const b = bindLifecycle({trigger} as any, {
      appState: {addEventListener: (_t, fn) => { appCb = fn; return {remove() {}}; }},
      network: {subscribe: fn => { netCb = fn; return () => {}; }},
    });
    appCb('active');
    expect(trigger).toHaveBeenCalledTimes(1);
    netCb(false);
    expect(b.isOnline()).toBe(false);
    netCb(true);
    expect(trigger).toHaveBeenCalledTimes(2);
    netCb(true); // no transition -> no extra sync
    expect(trigger).toHaveBeenCalledTimes(2);
  });
});
