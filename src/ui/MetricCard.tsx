import React, {memo} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {MetricSummary} from '../state/queries';
import {METRICS} from '../features/metrics';
import {colors, spacing} from './theme';

export const MetricCard = memo(function MetricCard(props: {summary: MetricSummary; selected: boolean; onPress: (m: MetricSummary['metric']) => void}) {
  const {summary, selected, onPress} = props;
  const meta = METRICS[summary.metric];
  return (
    <Pressable
      accessibilityRole="button"
      testID={`card-${summary.metric}`}
      onPress={() => onPress(summary.metric)}
      style={[styles.card, selected && styles.selected]}>
      <Text style={styles.label}>{meta.label}</Text>
      {summary.latest === null ? (
        <Text style={styles.none}>No data</Text>
      ) : (
        <Text style={styles.value}>
          {meta.format(meta.display(summary.latest))} <Text style={styles.unit}>{meta.unit}</Text>
        </Text>
      )}
      {summary.goal && meta.goal ? (
        <View>
          <View style={styles.track}>
            <View style={[styles.fill, {width: `${Math.round(summary.goal.fraction * 100)}%`, backgroundColor: summary.goal.achieved ? colors.ok : colors.primary}]} />
          </View>
          <Text style={styles.goal}>{meta.goal.label} · {Math.round(summary.goal.fraction * 100)}%</Text>
        </View>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: {flexBasis: '48%', flexGrow: 1, backgroundColor: colors.card, borderRadius: 12, padding: spacing.md, gap: 4, borderWidth: 1, borderColor: colors.border},
  selected: {borderColor: colors.primary, borderWidth: 2},
  label: {fontSize: 13, color: colors.muted, fontWeight: '600'},
  value: {fontSize: 22, fontWeight: '700', color: colors.text},
  unit: {fontSize: 13, fontWeight: '500', color: colors.muted},
  none: {fontSize: 16, color: colors.muted},
  track: {height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: 'hidden', marginTop: 4},
  fill: {height: 6},
  goal: {fontSize: 11, color: colors.muted, marginTop: 2},
});
