import {pickDisplayed} from './conflict';
import {
  CUMULATIVE_METRICS,
  Measurement,
  MetricType,
  RANGE_DAYS,
  RangeKey,
} from './measurement';

const DAY_MS = 86_400_000;

export interface ChartPoint {
  /** Start of the bucket (epoch ms, UTC midnight). */
  t: number;
  value: number;
}

/** UTC day key. Days are UTC-based for determinism; see README trade-offs. */
export function dayStart(ts: number): number {
  return Math.floor(ts / DAY_MS) * DAY_MS;
}

export function rangeWindow(range: RangeKey, now: number) {
  const end = dayStart(now) + DAY_MS; // exclusive
  return {start: end - RANGE_DAYS[range] * DAY_MS, end};
}

/**
 * Collapses raw rows into one value per day:
 *  - point-in-time metrics (weight): the displayed row of the day (conflict rules apply)
 *  - cumulative metrics: sum of the displayed rows (manual overrides device per entry)
 */
export function dailyValues(
  rows: readonly Measurement[],
  metric: MetricType,
): ChartPoint[] {
  const byDay = new Map<number, Measurement[]>();
  for (const r of rows) {
    if (r.metric !== metric || r.deletedAt !== null) {
      continue;
    }
    const k = dayStart(r.measuredAt);
    const list = byDay.get(k);
    if (list) {
      list.push(r);
    } else {
      byDay.set(k, [r]);
    }
  }

  const points: ChartPoint[] = [];
  for (const [t, list] of byDay) {
    if (CUMULATIVE_METRICS.has(metric)) {
      // Manual entries are explicit totals and replace device data for the day.
      const manual = list.filter(r => r.source === 'manual');
      const source = manual.length > 0 ? manual : list;
      points.push({t, value: source.reduce((s, r) => s + r.value, 0)});
    } else {
      const shown = pickDisplayed(list);
      if (shown) {
        points.push({t, value: shown.value});
      }
    }
  }
  return points.sort((a, b) => a.t - b.t);
}

/**
 * Downsamples daily points for charting: daily for 7d/30d, weekly means for 3m.
 * Bounds chart size (<= ~90 points) no matter how much history exists.
 */
export function bucketForRange(
  daily: readonly ChartPoint[],
  range: RangeKey,
  now: number,
): ChartPoint[] {
  const {start, end} = rangeWindow(range, now);
  const inRange = daily.filter(p => p.t >= start && p.t < end);
  if (range !== '3m') {
    return inRange;
  }
  const WEEK = 7 * DAY_MS;
  const weeks = new Map<number, number[]>();
  for (const p of inRange) {
    const k = start + Math.floor((p.t - start) / WEEK) * WEEK;
    const list = weeks.get(k);
    if (list) {
      list.push(p.value);
    } else {
      weeks.set(k, [p.value]);
    }
  }
  return [...weeks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, vals]) => ({
      t,
      value: vals.reduce((s, v) => s + v, 0) / vals.length,
    }));
}

export interface GoalProgress {
  /** 0..1, clamped. */
  fraction: number;
  achieved: boolean;
}

/**
 * Goal progress. `direction` 'up' = reach or exceed target (steps);
 * 'down' / 'toward' = move from `start` toward `target` (weight loss/gain).
 */
export function goalProgress(args: {
  current: number;
  target: number;
  start?: number;
  direction: 'up' | 'toward';
}): GoalProgress {
  const {current, target, start, direction} = args;
  let fraction: number;
  if (direction === 'up') {
    fraction = target <= 0 ? 1 : current / target;
  } else {
    const from = start ?? current;
    const total = target - from;
    fraction = total === 0 ? 1 : (current - from) / total;
  }
  const clamped = Math.min(1, Math.max(0, fraction));
  return {fraction: clamped, achieved: clamped >= 1};
}

/**
 * Ids of device rows that lose to a manual entry on the same UTC day. The history list
 * still shows them (nothing is hidden) but marks them, matching what the dashboard uses.
 */
export function overriddenDeviceIds(rows: readonly Measurement[]): Set<string> {
  const manualDays = new Set<number>();
  for (const r of rows) {
    if (r.source === 'manual' && r.deletedAt === null) {
      manualDays.add(dayStart(r.measuredAt));
    }
  }
  const out = new Set<string>();
  for (const r of rows) {
    if (r.source === 'device' && r.deletedAt === null && manualDays.has(dayStart(r.measuredAt))) {
      out.add(r.id);
    }
  }
  return out;
}
