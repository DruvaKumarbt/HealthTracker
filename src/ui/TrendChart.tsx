import React, {memo, useMemo, useState} from 'react';
import {LayoutChangeEvent, StyleSheet, Text, View} from 'react-native';
import Svg, {Line, Polyline, Rect} from 'react-native-svg';
import type {ChartPoint} from '../domain/aggregate';
import {colors} from './theme';

const H = 140;
const PAD = 8;

/**
 * Hand-rolled SVG chart (no heavy chart dependency). Input is already bucketed to <= ~90 points
 * by the domain layer, so render cost is bounded regardless of history length. Memoized so it
 * only re-renders when its data reference changes.
 */
export const TrendChart = memo(function TrendChart(props: {points: readonly ChartPoint[]; kind: 'line' | 'bars'; unitLabel: string}) {
  const {points, kind, unitLabel} = props;
  const [w, setW] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width);

  const geo = useMemo(() => {
    if (w === 0 || points.length === 0) {
      return null;
    }
    const vals = points.map(p => p.value);
    let min = kind === 'bars' ? 0 : Math.min(...vals);
    let max = Math.max(...vals);
    if (min === max) {
      min -= 1;
      max += 1;
    }
    const x = (i: number) => PAD + (points.length === 1 ? (w - 2 * PAD) / 2 : (i * (w - 2 * PAD)) / (points.length - 1));
    const y = (v: number) => PAD + (1 - (v - min) / (max - min)) * (H - 2 * PAD);
    return {min, max, x, y};
  }, [points, kind, w]);

  return (
    <View onLayout={onLayout} testID="trend-chart">
      <Svg width={w} height={H}>
        <Line x1={PAD} y1={H - PAD} x2={w - PAD} y2={H - PAD} stroke={colors.border} strokeWidth={1} />
        {geo && kind === 'line' ? (
          <Polyline
            points={points.map((p, i) => `${geo.x(i)},${geo.y(p.value)}`).join(' ')}
            fill="none" stroke={colors.chart} strokeWidth={2}
          />
        ) : null}
        {geo && kind === 'bars'
          ? points.map((p, i) => {
              const bw = Math.max(2, ((w - 2 * PAD) / points.length) * 0.7);
              const top = geo.y(p.value);
              return <Rect key={p.t} x={geo.x(i) - bw / 2} y={top} width={bw} height={H - PAD - top} fill={colors.chart} rx={1} />;
            })
          : null}
      </Svg>
      {geo ? (
        <View style={styles.axis}>
          <Text style={styles.axisText}>min {fmt(geo.min)} {unitLabel}</Text>
          <Text style={styles.axisText}>max {fmt(geo.max)} {unitLabel}</Text>
        </View>
      ) : null}
    </View>
  );
});

const fmt = (n: number) => (Math.abs(n) >= 100 ? String(Math.round(n)) : n.toFixed(1));
const styles = StyleSheet.create({
  axis: {flexDirection: 'row', justifyContent: 'space-between'},
  axisText: {fontSize: 11, color: colors.muted},
});
