/**
 * Core domain types. Pure TypeScript: no React Native or storage imports,
 * so everything in `src/domain` is trivially unit-testable.
 */

export type MetricType = 'weight' | 'steps' | 'sleep' | 'water' | 'calories';

export type Source = 'manual' | 'device';

/** Canonical unit each metric is stored in. All providers normalize to these. */
export const CANONICAL_UNITS: Readonly<Record<MetricType, string>> = {
  weight: 'kg',
  steps: 'count',
  sleep: 'min',
  water: 'ml',
  calories: 'kcal',
};

/** Cumulative metrics are summed per day; point-in-time metrics are not. */
export const CUMULATIVE_METRICS: ReadonlySet<MetricType> = new Set([
  'steps',
  'sleep',
  'water',
  'calories',
]);

export interface Measurement {
  /** Client-generated UUID; stable across offline create -> sync. */
  id: string;
  metric: MetricType;
  /** Value in the canonical unit for `metric`. */
  value: number;
  /** When the measurement happened (epoch ms), not when it was recorded. */
  measuredAt: number;
  source: Source;
  /** Provider-assigned sample id; used to dedupe re-imports. Null for manual. */
  externalId: string | null;
  /** Last local/server modification time (epoch ms); drives last-writer-wins. */
  updatedAt: number;
  /** Incremented on every edit; used for optimistic concurrency. */
  version: number;
  /** Tombstone: deletes must sync, so rows are soft-deleted. */
  deletedAt: number | null;
}

export type RangeKey = '7d' | '30d' | '3m';

export const RANGE_DAYS: Readonly<Record<RangeKey, number>> = {
  '7d': 7,
  '30d': 30,
  '3m': 90,
};
