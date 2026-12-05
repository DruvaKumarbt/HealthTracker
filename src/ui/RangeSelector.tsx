import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {RangeKey} from '../domain/measurement';
import {colors, spacing} from './theme';

const OPTIONS: Array<{key: RangeKey; label: string}> = [
  {key: '7d', label: '7 days'},
  {key: '30d', label: '30 days'},
  {key: '3m', label: '3 months'},
];

export function RangeSelector({value, onChange}: {value: RangeKey; onChange: (r: RangeKey) => void}) {
  return (
    <View style={styles.row}>
      {OPTIONS.map(o => (
        <Pressable
          key={o.key}
          accessibilityRole="button"
          accessibilityState={{selected: o.key === value}}
          onPress={() => onChange(o.key)}
          style={[styles.chip, o.key === value && styles.active]}>
          <Text style={[styles.label, o.key === value && {color: '#fff'}]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {flexDirection: 'row', gap: spacing.sm},
  chip: {paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card},
  active: {backgroundColor: colors.primary, borderColor: colors.primary},
  label: {fontSize: 13, color: colors.text, fontWeight: '600'},
});
