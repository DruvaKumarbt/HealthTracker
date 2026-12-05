import {CANONICAL_UNITS, MetricType} from './measurement';

/** Whatever a provider hands us. Deliberately loose: providers disagree. */
export interface RawSample {
  provider: string;
  /** Provider-specific metric name: `weight_kg`, `weight`, `body_weight`... */
  type: string;
  value: number;
  /** Provider unit; when absent we assume the canonical unit. */
  unit?: string;
  /** ISO string or epoch ms. */
  timestamp: string | number;
  /** Provider sample id, if any. */
  id?: string;
}

export interface NormalizedSample {
  metric: MetricType;
  value: number;
  measuredAt: number;
  externalId: string;
}

export interface Rejected {
  raw: RawSample;
  reason: string;
}

export interface NormalizeResult {
  samples: NormalizedSample[];
  rejected: Rejected[];
}

/** Provider metric names -> canonical metric. Add a line per new dialect. */
const TYPE_ALIASES: Readonly<Record<string, MetricType>> = {
  weight_kg: 'weight',
  weight: 'weight',
  body_weight: 'weight',
  body_mass: 'weight',
  steps: 'steps',
  step_count: 'steps',
  stepcount: 'steps',
  sleep: 'sleep',
  sleep_duration: 'sleep',
  sleep_minutes: 'sleep',
  water: 'water',
  water_intake: 'water',
  dietary_water: 'water',
  calories: 'calories',
  active_energy: 'calories',
  energy_burned: 'calories',
};

/** unit (lowercase) -> multiplier into the canonical unit of the metric. */
const UNIT_FACTORS: Readonly<
  Record<MetricType, Readonly<Record<string, number>>>
> = {
  weight: {kg: 1, lb: 0.45359237, lbs: 0.45359237, g: 0.001},
  steps: {count: 1},
  sleep: {min: 1, minutes: 1, h: 60, hr: 60, hours: 60, s: 1 / 60},
  water: {ml: 1, l: 1000, 'fl_oz': 29.5735},
  calories: {kcal: 1, cal: 0.001, kj: 0.239006},
};

/** Plausibility bounds in canonical units; guards against corrupt samples. */
const BOUNDS: Readonly<Record<MetricType, readonly [number, number]>> = {
  weight: [20, 500],
  steps: [0, 200_000],
  sleep: [0, 24 * 60],
  water: [0, 20_000],
  calories: [0, 20_000],
};

export function normalizeSample(
  raw: RawSample,
): {ok: true; sample: NormalizedSample} | {ok: false; reason: string} {
  const metric = TYPE_ALIASES[raw.type.trim().toLowerCase()];
  if (!metric) {
    return {ok: false, reason: `unknown metric type "${raw.type}"`};
  }
  if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) {
    return {ok: false, reason: 'value is not a finite number'};
  }

  const unit = (raw.unit ?? CANONICAL_UNITS[metric]).trim().toLowerCase();
  const factor = UNIT_FACTORS[metric][unit];
  if (factor === undefined) {
    return {ok: false, reason: `unsupported unit "${raw.unit}" for ${metric}`};
  }

  const measuredAt =
    typeof raw.timestamp === 'number'
      ? raw.timestamp
      : Date.parse(raw.timestamp);
  if (!Number.isFinite(measuredAt)) {
    return {ok: false, reason: 'invalid timestamp'};
  }

  const value = round(raw.value * factor, 2);
  const [min, max] = BOUNDS[metric];
  if (value < min || value > max) {
    return {ok: false, reason: `${metric} value ${value} out of range`};
  }

  return {
    ok: true,
    sample: {
      metric,
      value,
      measuredAt,
      // Fall back to a deterministic id so re-importing the same sample is idempotent.
      externalId: `${raw.provider}:${raw.id ?? `${metric}:${measuredAt}`}`,
    },
  };
}

/** Normalizes a batch; bad samples are reported, never thrown (partial data is normal). */
export function normalizeSamples(raws: readonly RawSample[]): NormalizeResult {
  const samples: NormalizedSample[] = [];
  const rejected: Rejected[] = [];
  for (const raw of raws) {
    const result = normalizeSample(raw);
    if (result.ok) {
      samples.push(result.sample);
    } else {
      rejected.push({raw, reason: result.reason});
    }
  }
  return {samples, rejected};
}

function round(n: number, digits: number): number {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}
