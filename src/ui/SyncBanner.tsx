import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {useServices} from '../app/ServicesContext';
import {useSyncStatus} from '../state/useSyncStatus';
import {colors, spacing} from './theme';

/** Always-visible sync state: offline, syncing, pending count, failures with retry. */
export function SyncBanner() {
  const {engine} = useServices();
  const {phase, pending, failed, lastError} = useSyncStatus();

  let text: string | null = null;
  let color = colors.muted;
  if (phase === 'offline') {
    text = pending > 0 ? `Offline — ${pending} change${pending === 1 ? '' : 's'} saved on this device` : 'Offline — showing saved data';
    color = colors.warn;
  } else if (failed > 0) {
    text = `${failed} change${failed === 1 ? '' : 's'} couldn't be synced`;
    color = colors.danger;
  } else if (phase === 'error') {
    text = `Sync problem: ${lastError ?? 'unknown error'} — will retry`;
    color = colors.warn;
  } else if (phase === 'syncing') {
    text = pending > 0 ? `Syncing ${pending} change${pending === 1 ? '' : 's'}…` : 'Syncing…';
  } else if (pending > 0) {
    text = `${pending} change${pending === 1 ? '' : 's'} waiting to sync`;
  }
  if (!text) {
    return null;
  }
  return (
    <View style={[styles.bar, {borderLeftColor: color}]} testID="sync-banner">
      <Text style={styles.text}>{text}</Text>
      {failed > 0 ? (
        <Pressable onPress={() => void engine.retryFailed()} accessibilityRole="button">
          <Text style={[styles.text, {color: colors.primary, fontWeight: '700'}]}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {flexDirection: 'row', justifyContent: 'space-between', backgroundColor: colors.card, borderLeftWidth: 4, paddingHorizontal: spacing.md, paddingVertical: spacing.sm},
  text: {fontSize: 13, color: colors.text},
});
