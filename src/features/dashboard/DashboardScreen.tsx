import React, {useCallback, useState} from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {useServices} from '../../app/ServicesContext';
import type {MetricType, RangeKey} from '../../domain/measurement';
import {MetricSummary, useDashboard, useHealthImport, useProviderAvailability} from '../../state/queries';
import {MetricCard} from '../../ui/MetricCard';
import {RangeSelector} from '../../ui/RangeSelector';
import {StateView} from '../../ui/StateView';
import {colors, spacing} from '../../ui/theme';
import {TrendChart} from '../../ui/TrendChart';
import {METRICS} from '../metrics';

export function DashboardScreen() {
  const [range, setRange] = useState<RangeKey>('30d');
  const [selected, setSelected] = useState<MetricType>('weight');
  const {provider} = useServices();
  const dash = useDashboard(range);
  const availability = useProviderAvailability();
  const importer = useHealthImport();
  const select = useCallback((m: MetricType) => setSelected(m), []);

  const connect = async () => {
    // Permission + import go through the provider interface; the screen doesn't know the vendor.
    await provider.requestPermission();
    await importer.mutateAsync({});
    void availability.refetch();
  };

  const summaries = dash.data;
  const hasAny = summaries?.some(s => s.latest !== null) ?? false;
  const current = summaries?.find((s: MetricSummary) => s.metric === selected);
  const meta = METRICS[selected];

  return (
    <ScrollView contentContainerStyle={styles.content} testID="dashboard">
      <RangeSelector value={range} onChange={setRange} />

      {availability.data && availability.data.status === 'unavailable' ? (
        <View style={styles.notice} testID="provider-unavailable">
          <Text style={styles.noticeTitle}>Health data source unavailable</Text>
          <Text style={styles.noticeText}>{availability.data.message}. Manual entries still work.</Text>
          {availability.data.reason === 'permission_denied' ? (
            <Text style={styles.link} onPress={() => void connect()}>Connect and import</Text>
          ) : null}
        </View>
      ) : null}

      {importer.data && importer.data.status === 'partial' ? (
        <Text style={styles.partial}>Some health samples were skipped ({importer.data.rejected} invalid).</Text>
      ) : null}
      {importer.data && importer.data.status === 'failed' ? (
        <Text style={styles.partial}>Import failed: {importer.data.message}</Text>
      ) : null}

      {dash.isPending ? (
        <StateView kind="loading" title="Loading your progress…" />
      ) : dash.isError ? (
        <StateView kind="error" title="Couldn't load your data" message={String(dash.error)} actionLabel="Try again" onAction={() => void dash.refetch()} />
      ) : !hasAny ? (
        <StateView kind="empty" title="No health data yet" message="Add a weight entry or connect a health data source to see progress here." actionLabel="Connect health data" onAction={() => void connect()} />
      ) : (
        <>
          <View style={styles.grid}>
            {summaries!.map(s => (
              <MetricCard key={s.metric} summary={s} selected={s.metric === selected} onPress={select} />
            ))}
          </View>
          <View style={styles.chartCard}>
            <Text style={styles.chartTitle}>{meta.label} · {range === '7d' ? 'last 7 days' : range === '30d' ? 'last 30 days' : 'last 3 months (weekly avg)'}</Text>
            {current && current.points.length > 0 ? (
              <TrendChart
                points={current.points.map(p => ({t: p.t, value: meta.display(p.value)}))}
                kind={meta.chart}
                unitLabel={meta.unit}
              />
            ) : (
              <StateView kind="empty" title="No history for this range" message={`No ${meta.label.toLowerCase()} data in the selected period.`} />
            )}
          </View>
        </>
      )}
    </ScrollView>
  );

}

const styles = StyleSheet.create({
  content: {padding: spacing.lg, gap: spacing.md},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md},
  chartCard: {backgroundColor: colors.card, borderRadius: 12, padding: spacing.md, borderWidth: 1, borderColor: colors.border, gap: spacing.sm},
  chartTitle: {fontSize: 14, fontWeight: '600', color: colors.text},
  notice: {backgroundColor: '#FFF6E5', borderRadius: 10, padding: spacing.md, gap: 4, borderWidth: 1, borderColor: '#F2D9A6'},
  noticeTitle: {fontWeight: '700', color: colors.text},
  noticeText: {color: colors.text, fontSize: 13},
  link: {color: colors.primary, fontWeight: '700', marginTop: 4},
  partial: {color: colors.warn, fontSize: 13},
});
