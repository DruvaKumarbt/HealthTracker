import React, {useState} from 'react';
import {KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {colors, spacing} from '../../ui/theme';
import {formatDate} from '../metrics';

export interface WeightDraft {
  value: number;
  measuredAt: number;
}

/** Pure validation so it can be unit tested and reused. Returns an error message or the parsed draft. */
export function parseWeightInput(valueText: string, dateText: string): {error: string} | {draft: WeightDraft} {
  const value = Number(valueText.replace(',', '.'));
  if (!valueText.trim() || !Number.isFinite(value)) {
    return {error: 'Enter your weight as a number, e.g. 72.5'};
  }
  if (value < 20 || value > 500) {
    return {error: 'Weight must be between 20 and 500 kg'};
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText.trim());
  if (!m) {
    return {error: 'Enter the date as YYYY-MM-DD'};
  }
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ts = Date.UTC(y, mo - 1, d, 12);
  const check = new Date(ts);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return {error: 'That date does not exist'};
  }
  if (ts > Date.now() + 86_400_000) {
    return {error: 'Date cannot be in the future'};
  }
  return {draft: {value: Math.round(value * 10) / 10, measuredAt: ts}};
}

export function WeightForm(props: {
  visible: boolean;
  initial?: {value: number; measuredAt: number};
  onCancel: () => void;
  onSubmit: (d: WeightDraft) => void;
  onDelete?: () => void;
}) {
  const {visible, initial, onCancel, onSubmit, onDelete} = props;
  const [valueText, setValueText] = useState(initial ? String(initial.value) : '');
  const [dateText, setDateText] = useState(formatDate(initial?.measuredAt ?? Date.now()));
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const r = parseWeightInput(valueText, dateText);
    if ('error' in r) {
      setError(r.error);
      return;
    }
    setError(null);
    onSubmit(r.draft);
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onCancel}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={styles.sheet} testID="weight-form">
          <Text style={styles.title}>{initial ? 'Edit weight' : 'Add weight'}</Text>
          <Text style={styles.label}>Weight (kg)</Text>
          <TextInput testID="weight-input" style={styles.input} value={valueText} onChangeText={setValueText} keyboardType="decimal-pad" placeholder="72.5" />
          <Text style={styles.label}>Date (YYYY-MM-DD)</Text>
          <TextInput testID="date-input" style={styles.input} value={dateText} onChangeText={setDateText} autoCapitalize="none" placeholder="2026-09-21" />
          {error ? <Text style={styles.error} testID="form-error">{error}</Text> : null}
          <View style={styles.row}>
            {onDelete ? (
              <Pressable accessibilityRole="button" onPress={onDelete} style={[styles.btn, {backgroundColor: colors.danger}]} testID="delete-btn">
                <Text style={styles.btnText}>Delete</Text>
              </Pressable>
            ) : null}
            <View style={{flex: 1}} />
            <Pressable accessibilityRole="button" onPress={onCancel} style={[styles.btn, styles.ghost]}>
              <Text style={[styles.btnText, {color: colors.text}]}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={submit} style={styles.btn} testID="save-btn">
              <Text style={styles.btnText}>Save</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)'},
  sheet: {backgroundColor: colors.card, padding: spacing.lg, borderTopLeftRadius: 16, borderTopRightRadius: 16, gap: spacing.sm},
  title: {fontSize: 18, fontWeight: '700', color: colors.text},
  label: {fontSize: 13, color: colors.muted, marginTop: spacing.sm},
  input: {borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: spacing.md, fontSize: 16, color: colors.text},
  error: {color: colors.danger, fontSize: 13},
  row: {flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md},
  btn: {backgroundColor: colors.primary, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, borderRadius: 8},
  ghost: {backgroundColor: colors.bg},
  btnText: {color: '#fff', fontWeight: '700'},
});
