import {
  bucketForRange,
  dailyValues,
  dayStart,
  goalProgress,
  overriddenDeviceIds,
} from '../../src/domain/aggregate';
import {isNewer, pickDisplayed} from '../../src/domain/conflict';
import {Measurement} from '../../src/domain/measurement';
import {normalizeSample, normalizeSamples} from '../../src/domain/normalize';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 21, 10, 0); // 21 Sep 2026 10:00 UTC

const m = (over: Partial<Measurement>): Measurement => ({
  id: 'a',
  metric: 'weight',
  value: 72,
  measuredAt: T0,
  source: 'manual',
  externalId: null,
  updatedAt: T0,
  deletedAt: null,
  ...over,
});

describe('normalization', () => {
  it('maps three provider dialects of weight to one canonical shape', () => {
    const ts = '2026-09-21T10:00:00Z';
    const a = normalizeSample({provider: 'A', type: 'weight_kg', value: 72.5, timestamp: ts, id: '1'});
    const b = normalizeSample({provider: 'B', type: 'weight', value: 72.5, timestamp: ts, id: '1'});
    const c = normalizeSample({provider: 'C', type: 'body_weight', value: 72.5, timestamp: ts, id: '1'});
    for (const r of [a, b, c]) {
      expect(r.ok && r.sample.metric).toBe('weight');
      expect(r.ok && r.sample.value).toBe(72.5);
    }
  });

  it('converts units to canonical', () => {
    const r = normalizeSample({provider: 'B', type: 'weight', value: 160, unit: 'lb', timestamp: T0});
    expect(r.ok && r.sample.value).toBe(72.57);
    const s = normalizeSample({provider: 'B', type: 'sleep', value: 7.5, unit: 'hours', timestamp: T0});
    expect(s.ok && s.sample.value).toBe(450);
  });

  it('rejects bad samples without throwing and keeps the good ones', () => {
    const {samples, rejected} = normalizeSamples([
      {provider: 'A', type: 'weight_kg', value: 70, timestamp: T0},
      {provider: 'A', type: 'mystery', value: 1, timestamp: T0},
      {provider: 'A', type: 'weight_kg', value: NaN, timestamp: T0},
      {provider: 'A', type: 'weight_kg', value: 9000, timestamp: T0},
      {provider: 'A', type: 'weight_kg', value: 70, timestamp: 'garbage'},
    ]);
    expect(samples).toHaveLength(1);
    expect(rejected).toHaveLength(4);
  });

  it('derives a deterministic externalId so re-imports dedupe', () => {
    const raw = {provider: 'A', type: 'steps', value: 100, timestamp: T0};
    const x = normalizeSample(raw);
    const y = normalizeSample(raw);
    expect(x.ok && y.ok && x.sample.externalId).toBe(y.ok && y.sample.externalId);
  });
});

describe('conflict resolution', () => {
  it('10:01-10:04 scenario: manual edit beats a later device reading', () => {
    const manual = m({id: 'manual', value: 72.8, updatedAt: T0 + 60_000});
    const device = m({id: 'dev', value: 72.5, source: 'device', externalId: 'A:1', updatedAt: T0 + 120_000});
    const edited = {...manual, value: 72.6, updatedAt: T0 + 180_000};
    expect(pickDisplayed([manual, device, edited])?.value).toBe(72.6);
  });

  it('is independent of arrival order', () => {
    const rows = [
      m({id: 'x', value: 1, updatedAt: 1}),
      m({id: 'y', value: 2, updatedAt: 2}),
      m({id: 'z', value: 3, source: 'device', updatedAt: 99}),
    ];
    const fwd = pickDisplayed(rows);
    const rev = pickDisplayed([...rows].reverse());
    expect(fwd).toEqual(rev);
    expect(fwd?.value).toBe(2);
  });

  it('falls back to device data when the manual entry is deleted', () => {
    const manual = m({id: 'manual', deletedAt: T0});
    const device = m({id: 'dev', value: 72.5, source: 'device', externalId: 'A:1'});
    expect(pickDisplayed([manual, device])?.value).toBe(72.5);
  });

  it('last write wins between two copies of one record; a tie is not newer', () => {
    expect(isNewer(m({updatedAt: 200}), m({updatedAt: 100}))).toBe(true);
    expect(isNewer(m({updatedAt: 50}), m({updatedAt: 100}))).toBe(false);
    expect(isNewer(m({updatedAt: 100}), m({updatedAt: 100}))).toBe(false);
  });
});

describe('history list marking', () => {
  const dev = (id: string, ts: number) => m({id, source: 'device', externalId: id, measuredAt: ts});

  it('marks a device row that has a manual entry on the same day', () => {
    const rows = [m({id: 'man', measuredAt: T0 + 3_600_000}), dev('d1', T0), dev('d2', T0 - DAY)];
    expect([...overriddenDeviceIds(rows)]).toEqual(['d1']);
  });

  it('does not count a deleted manual entry', () => {
    const rows = [m({id: 'man', deletedAt: T0}), dev('d1', T0)];
    expect(overriddenDeviceIds(rows).size).toBe(0);
  });
});

describe('aggregation', () => {
  it('sums cumulative metrics per day; manual overrides device', () => {
    const rows = [
      m({id: '1', metric: 'steps', value: 3000, source: 'device', externalId: 'a'}),
      m({id: '2', metric: 'steps', value: 2000, source: 'device', externalId: 'b'}),
      m({id: '3', metric: 'water', value: 500, source: 'device', externalId: 'c'}),
      m({id: '4', metric: 'water', value: 800}),
    ];
    expect(dailyValues(rows, 'steps')[0].value).toBe(5000);
    expect(dailyValues(rows, 'water')[0].value).toBe(800);
  });

  it('ignores tombstoned rows', () => {
    expect(dailyValues([m({deletedAt: T0})], 'weight')).toEqual([]);
  });

  it('limits 7d/30d to daily points inside the window', () => {
    const daily = Array.from({length: 120}, (_, i) => ({
      t: dayStart(T0) - i * DAY,
      value: i,
    })).reverse();
    expect(bucketForRange(daily, '7d', T0)).toHaveLength(7);
    expect(bucketForRange(daily, '30d', T0)).toHaveLength(30);
  });

  it('downsamples 3m to weekly means, bounding chart size', () => {
    const daily = Array.from({length: 400}, (_, i) => ({
      t: dayStart(T0) - i * DAY,
      value: 10,
    })).reverse();
    const out = bucketForRange(daily, '3m', T0);
    expect(out.length).toBeLessThanOrEqual(14);
    expect(out.every(p => p.value === 10)).toBe(true);
  });
});

describe('goal progress', () => {
  it('steps: clamps at 100% and flags achieved', () => {
    expect(goalProgress({current: 5000, target: 10000, direction: 'up'}).fraction).toBe(0.5);
    expect(goalProgress({current: 15000, target: 10000, direction: 'up'})).toEqual({fraction: 1, achieved: true});
  });

  it('weight: progress toward target from start, either direction', () => {
    expect(goalProgress({current: 78, start: 80, target: 70, direction: 'toward'}).fraction).toBeCloseTo(0.2);
    expect(goalProgress({current: 52, start: 50, target: 60, direction: 'toward'}).fraction).toBeCloseTo(0.2);
    // moved the wrong way -> 0, never negative
    expect(goalProgress({current: 82, start: 80, target: 70, direction: 'toward'}).fraction).toBe(0);
  });
});
