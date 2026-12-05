import {RawSample} from '../../domain/normalize';
import {HealthDataProvider, ProviderAvailability} from './types';

const DAY = 86_400_000;

/**
 * Three fake "vendors" that describe the same metrics differently, to exercise normalization:
 *  A: weight_kg / step_count (kg, count)
 *  B: weight (lb) / steps / sleep in hours / water in litres
 *  C: body_weight (kg) / stepCount / sleep_minutes / dietary_water (ml)
 */
export type MockDialect = 'A' | 'B' | 'C';

export interface MockProviderOptions {
  dialect?: MockDialect;
  /** Deterministic PRNG so demo data and tests are reproducible. */
  seed?: number;
  /** How many days of history to synthesize (supports multi-year performance demos). */
  historyDays?: number;
  now?: () => number;
}

export class MockHealthProvider implements HealthDataProvider {
  readonly id: string;
  /** Dev-panel controls. */
  state: {available: boolean; permissionGranted: boolean; failing: boolean; includeBadSamples: boolean};
  private readonly opts: Required<MockProviderOptions>;

  constructor(opts: MockProviderOptions = {}) {
    this.opts = {dialect: 'A', seed: 42, historyDays: 120, now: Date.now, ...opts};
    this.id = `mock-${this.opts.dialect}`;
    this.state = {available: true, permissionGranted: false, failing: false, includeBadSamples: false};
  }

  async availability(): Promise<ProviderAvailability> {
    if (!this.state.available) {
      return {status: 'unavailable', reason: 'not_installed', message: 'Health app is not available on this device'};
    }
    if (!this.state.permissionGranted) {
      return {status: 'unavailable', reason: 'permission_denied', message: 'Health access has not been granted'};
    }
    return {status: 'available'};
  }

  async requestPermission(): Promise<boolean> {
    this.state.permissionGranted = this.state.available;
    return this.state.permissionGranted;
  }

  async fetchSamples({from, to}: {from: number; to: number}): Promise<RawSample[]> {
    if (this.state.failing) {
      throw new Error('Health data source failed to respond');
    }
    const rnd = mulberry32(this.opts.seed);
    const earliest = this.opts.now() - this.opts.historyDays * DAY;
    const out: RawSample[] = [];
    const startDay = Math.floor(Math.max(from, earliest) / DAY);
    const endDay = Math.floor(to / DAY);
    for (let d = startDay; d < endDay; d++) {
      const ts = d * DAY + 8 * 3_600_000;
      const day = d - startDay;
      // Burn the same PRNG draws per day so any sub-range yields identical values.
      const steps = Math.round(4000 + rnd() * 9000);
      const weight = 74 - day * 0.01 + (rnd() - 0.5) * 0.8;
      const sleep = 330 + rnd() * 180;
      const water = 800 + rnd() * 1800;
      out.push(...this.encode(d, ts, {steps, weight, sleep, water}));
    }
    if (this.state.includeBadSamples) {
      out.push({provider: this.id, type: 'mystery_metric', value: 1, timestamp: from});
      out.push({provider: this.id, type: this.encodeType('steps'), value: Number.NaN, timestamp: from});
    }
    return out;
  }

  private encodeType(m: 'steps' | 'weight' | 'sleep' | 'water'): string {
    const map = {
      A: {steps: 'step_count', weight: 'weight_kg', sleep: 'sleep', water: 'water'},
      B: {steps: 'steps', weight: 'weight', sleep: 'sleep', water: 'water_intake'},
      C: {steps: 'stepCount', weight: 'body_weight', sleep: 'sleep_minutes', water: 'dietary_water'},
    } as const;
    return map[this.opts.dialect][m];
  }

  private encode(d: number, ts: number, v: {steps: number; weight: number; sleep: number; water: number}): RawSample[] {
    const p = this.id;
    const dialect = this.opts.dialect;
    const r1 = (n: number) => Math.round(n * 10) / 10;
    const iso = new Date(ts).toISOString();
    const s = (type: 'steps' | 'weight' | 'sleep' | 'water', value: number, unit?: string): RawSample => ({
      provider: p, type: this.encodeType(type), value, unit, timestamp: dialect === 'B' ? ts : iso, id: `${type}-${d}`,
    });
    if (dialect === 'B') {
      return [
        s('steps', v.steps),
        s('weight', r1(v.weight / 0.45359237), 'lb'),
        s('sleep', r1(v.sleep / 60), 'hours'),
        s('water', r1(v.water / 1000), 'l'),
      ];
    }
    return [s('steps', v.steps), s('weight', r1(v.weight), 'kg'), s('sleep', Math.round(v.sleep)), s('water', Math.round(v.water))];
  }
}

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
