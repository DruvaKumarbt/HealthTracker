import {useQueryClient} from '@tanstack/react-query';
import React, {useReducer, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Switch, Text, View} from 'react-native';
import {useServices} from '../../app/ServicesContext';
import {importHealthData} from '../../integrations/health/importHealthData';
import {MockDialect, MockHealthProvider} from '../../integrations/health/mockProvider';
import {useHealthImport} from '../../state/queries';
import {useSyncStatus} from '../../state/useSyncStatus';
import {colors, spacing} from '../../ui/theme';

/**
 * Developer / demo panel. Every failure mode in the assignment can be triggered here,
 * which is how the loading/error/empty/partial/offline states are demonstrated.
 */
export function SettingsScreen() {
  const {api, engine, provider, flags, repo} = useServices();
  const qc = useQueryClient();
  const sync = useSyncStatus();
  const importer = useHealthImport();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [msg, setMsg] = useState<string | null>(null);
  const [dialect, setDialect] = useState<MockDialect>('B');

  const set = <T,>(fn: (v: T) => void) => (v: T) => { fn(v); rerender(); };

  const importNow = async (days: number, label: string) => {
    setMsg(`${label}…`);
    const r = await importer.mutateAsync({days});
    setMsg(
      r.status === 'unavailable' ? `Unavailable: ${r.message}`
        : r.status === 'failed' ? `Import failed: ${r.message}`
        : `${label}: ${r.imported} new, ${r.skipped} already present${r.status === 'partial' ? `, ${r.rejected} invalid skipped` : ''}`,
    );
  };

  return (
    <ScrollView contentContainerStyle={styles.content} testID="settings">
      <Section title="Sync">
        <Text style={styles.info}>
          State: {sync.phase} · pending {sync.pending} · failed {sync.failed}
          {sync.lastSyncedAt ? ` · last ${new Date(sync.lastSyncedAt).toLocaleTimeString()}` : ''}
        </Text>
        <Btn label="Sync now" onPress={() => void engine.trigger()} />
        {sync.failed > 0 ? <Btn label="Retry failed changes" onPress={() => void engine.retryFailed()} /> : null}
      </Section>

      <Section title="Simulated network (mock API)">
        <Toggle label="Device offline" value={flags.simulatedOffline} onChange={set<boolean>(v => { flags.simulatedOffline = v; void engine.trigger(); /* refreshes status banner either way */ })} />
        <Toggle label="30% server errors (503)" value={api.config.failureRate > 0} onChange={set<boolean>(v => { api.config.failureRate = v ? 0.3 : 0; })} />
        <Toggle label="Lose 30% of responses" value={api.config.lostResponseRate > 0} onChange={set<boolean>(v => { api.config.lostResponseRate = v ? 0.3 : 0; })} />
        <Toggle label="Duplicate requests" value={api.config.duplicateRequestRate > 0} onChange={set<boolean>(v => { api.config.duplicateRequestRate = v ? 1 : 0; })} />
        <Toggle label="Slow responses (4s)" value={api.config.latencyMs >= 4000} onChange={set<boolean>(v => { api.config.latencyMs = v ? 4000 : 400; })} />
      </Section>

      <Section title="Health data provider (mock)">
        <View style={styles.dialects}>
          {(['A', 'B', 'C'] as const).map(d => (
            <Pressable key={d} onPress={() => setDialect(d)} style={[styles.chip, dialect === d && styles.chipOn]}>
              <Text style={[styles.chipText, dialect === d && {color: '#fff'}]}>Vendor {d}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.hint}>A: weight_kg · B: weight (lb) · C: body_weight. All normalize to the same data.</Text>
        <Toggle label="Provider installed" value={provider.state.available} onChange={set<boolean>(v => { provider.state.available = v; if (!v) { provider.state.permissionGranted = false; } })} />
        <Toggle label="Provider failing" value={provider.state.failing} onChange={set<boolean>(v => { provider.state.failing = v; })} />
        <Toggle label="Include invalid samples" value={provider.state.includeBadSamples} onChange={set<boolean>(v => { provider.state.includeBadSamples = v; })} />
        <Btn label="Connect & import last 120 days" onPress={async () => {
          await provider.requestPermission();
          await importNow(120, 'Import');
        }} />
        <Btn label="Load 3 years of demo data" onPress={async () => {
          const big = new MockHealthProvider({dialect, historyDays: 1100});
          await big.requestPermission();
          const t0 = Date.now();
          const r = await importHealthData(big, repo, {from: Date.now() - 1100 * 86_400_000, to: Date.now()});
          setMsg(r.status === 'ok' || r.status === 'partial' ? `Loaded ${r.imported} samples in ${Date.now() - t0} ms` : 'Load failed');
          void qc.invalidateQueries({queryKey: ['m']});
        }} />
      </Section>

      {msg ? <Text style={styles.msg} testID="settings-msg">{msg}</Text> : null}
    </ScrollView>
  );
}

const Section = ({title, children}: {title: string; children: React.ReactNode}) => (
  <View style={styles.section}><Text style={styles.sectionTitle}>{title}</Text>{children}</View>
);
const Toggle = ({label, value, onChange}: {label: string; value: boolean; onChange: (v: boolean) => void}) => (
  <View style={styles.toggle}><Text style={styles.toggleLabel}>{label}</Text><Switch value={value} onValueChange={onChange} /></View>
);
const Btn = ({label, onPress}: {label: string; onPress: () => void}) => (
  <Pressable accessibilityRole="button" onPress={onPress} style={styles.btn}><Text style={styles.btnText}>{label}</Text></Pressable>
);

const styles = StyleSheet.create({
  content: {padding: spacing.lg, gap: spacing.lg},
  section: {backgroundColor: colors.card, borderRadius: 12, padding: spacing.md, gap: spacing.sm, borderWidth: 1, borderColor: colors.border},
  sectionTitle: {fontSize: 15, fontWeight: '700', color: colors.text},
  info: {fontSize: 13, color: colors.muted},
  hint: {fontSize: 12, color: colors.muted},
  toggle: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  toggleLabel: {fontSize: 14, color: colors.text},
  btn: {backgroundColor: colors.primary, padding: spacing.md, borderRadius: 8, alignItems: 'center'},
  btnText: {color: '#fff', fontWeight: '700'},
  dialects: {flexDirection: 'row', gap: spacing.sm},
  chip: {paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: colors.border},
  chipOn: {backgroundColor: colors.primary, borderColor: colors.primary},
  chipText: {fontSize: 13, fontWeight: '600', color: colors.text},
  msg: {fontSize: 13, color: colors.text, textAlign: 'center'},
});
