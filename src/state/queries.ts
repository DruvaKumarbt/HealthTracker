import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useServices} from '../app/ServicesContext';
import {bucketForRange, ChartPoint, dailyValues, goalProgress, GoalProgress, rangeWindow} from '../domain/aggregate';
import {MetricType, RangeKey} from '../domain/measurement';
import {DASHBOARD_METRICS, METRICS} from '../features/metrics';
import {importHealthData} from '../integrations/health/importHealthData';

export interface MetricSummary {
  metric: MetricType;
  points: ChartPoint[];
  /** Most recent daily value in the window (canonical units), null when no data. */
  latest: number | null;
  goal: GoalProgress | null;
}

/** All aggregation happens inside the query function, never in render. */
export function useDashboard(range: RangeKey) {
  const {repo} = useServices();
  return useQuery({
    queryKey: ['m', 'dashboard', range],
    queryFn: async (): Promise<MetricSummary[]> => {
      const now = Date.now();
      const win = rangeWindow(range, now);
      return Promise.all(
        DASHBOARD_METRICS.map(async metric => {
          const rows = await repo.inRange(metric, win.start, win.end);
          const daily = dailyValues(rows, metric);
          const latest = daily.length ? daily[daily.length - 1].value : null;
          const g = METRICS[metric].goal;
          const goal =
            g && latest !== null
              ? goalProgress({current: latest, target: g.target, start: daily[0].value, direction: g.direction})
              : null;
          return {metric, points: bucketForRange(daily, range, now), latest, goal};
        }),
      );
    },
  });
}

const PAGE = 30;

export function useMeasurementPages(metric: MetricType) {
  const {repo} = useServices();
  return useInfiniteQuery({
    queryKey: ['m', 'list', metric],
    initialPageParam: undefined as {measuredAt: number; id: string} | undefined,
    queryFn: ({pageParam}) => repo.listPage({metric, limit: PAGE, after: pageParam}),
    getNextPageParam: last =>
      last.length < PAGE ? undefined : {measuredAt: last[last.length - 1].measuredAt, id: last[last.length - 1].id},
  });
}

export function useProviderAvailability() {
  const {provider} = useServices();
  return useQuery({queryKey: ['m', 'provider'], queryFn: () => provider.availability()});
}

export function useMeasurementMutations() {
  const {repo, engine} = useServices();
  const qc = useQueryClient();
  const done = () => {
    void qc.invalidateQueries({queryKey: ['m']});
    void engine.trigger(); // offline-first: local write already committed; sync is best-effort
  };
  return {
    create: useMutation({mutationFn: (v: {value: number; measuredAt: number}) => repo.create({metric: 'weight', ...v}), onSuccess: done}),
    update: useMutation({mutationFn: (v: {id: string; value: number; measuredAt: number}) => repo.update(v.id, v), onSuccess: done}),
    remove: useMutation({mutationFn: (id: string) => repo.remove(id), onSuccess: done}),
  };
}

export function useHealthImport() {
  const {provider, repo} = useServices();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (opts: {days?: number} = {}) => {
      const now = Date.now();
      return importHealthData(provider, repo, {from: now - (opts.days ?? 120) * 86_400_000, to: now});
    },
    onSettled: () => {
      void qc.invalidateQueries({queryKey: ['m']});
    },
  });
}
