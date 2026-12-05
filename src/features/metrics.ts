import type {MetricType} from '../domain/measurement';

export interface MetricMeta {
  label: string;
  unit: string;
  chart: 'line' | 'bars';
  /** Canonical value -> display value. */
  display: (v: number) => number;
  format: (v: number) => string;
  goal?: {target: number; direction: 'up' | 'toward'; label: string};
}

export const METRICS: Readonly<Record<MetricType, MetricMeta>> = {
  weight: {
    label: 'Weight', unit: 'kg', chart: 'line', display: v => v, format: v => v.toFixed(1),
    goal: {target: 70, direction: 'toward', label: 'Goal 70 kg'},
  },
  steps: {
    label: 'Steps', unit: 'steps', chart: 'bars', display: v => v, format: v => Math.round(v).toLocaleString('en-US'),
    goal: {target: 10_000, direction: 'up', label: 'Goal 10,000/day'},
  },
  sleep: {label: 'Sleep', unit: 'h', chart: 'bars', display: v => v / 60, format: v => v.toFixed(1)},
  water: {label: 'Water', unit: 'L', chart: 'bars', display: v => v / 1000, format: v => v.toFixed(1)},
  calories: {label: 'Calories', unit: 'kcal', chart: 'bars', display: v => v, format: v => String(Math.round(v))},
};

export const DASHBOARD_METRICS: readonly MetricType[] = ['weight', 'steps', 'sleep', 'water'];

export const formatDate = (ts: number) => new Date(ts).toISOString().slice(0, 10);
