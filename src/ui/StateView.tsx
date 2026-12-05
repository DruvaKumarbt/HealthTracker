import React from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {colors, spacing} from './theme';

export type StateKind = 'loading' | 'error' | 'empty';

/** One primitive for loading / error / empty so the user always knows what is happening. */
export function StateView(props: {
  kind: StateKind;
  title?: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}) {
  const {kind, title, message, actionLabel, onAction} = props;
  return (
    <View style={styles.wrap} testID={props.testID ?? `state-${kind}`}>
      {kind === 'loading' ? <ActivityIndicator color={colors.primary} /> : null}
      <Text style={[styles.title, kind === 'error' && {color: colors.danger}]}>
        {title ?? (kind === 'loading' ? 'Loading…' : kind === 'error' ? 'Something went wrong' : 'Nothing here yet')}
      </Text>
      {message ? <Text style={styles.msg}>{message}</Text> : null}
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" onPress={onAction} style={styles.btn}>
          <Text style={styles.btnText}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {padding: spacing.xl, alignItems: 'center', gap: spacing.sm},
  title: {fontSize: 16, fontWeight: '600', color: colors.text, textAlign: 'center'},
  msg: {fontSize: 14, color: colors.muted, textAlign: 'center'},
  btn: {marginTop: spacing.sm, backgroundColor: colors.primary, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: 8},
  btnText: {color: '#fff', fontWeight: '600'},
});
