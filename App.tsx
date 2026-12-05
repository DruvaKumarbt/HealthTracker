import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React, {useEffect, useMemo, useState} from 'react';
import {Pressable, StatusBar, StyleSheet, Text, View} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {createServices, Services} from './src/app/services';
import {ServicesProvider} from './src/app/ServicesContext';
import {DashboardScreen} from './src/features/dashboard/DashboardScreen';
import {SettingsScreen} from './src/features/settings/SettingsScreen';
import {WeightScreen} from './src/features/weight/WeightScreen';
import {StateView} from './src/ui/StateView';
import {SyncBanner} from './src/ui/SyncBanner';
import {colors, spacing} from './src/ui/theme';

type Tab = 'dashboard' | 'weight' | 'settings';
const TABS: Array<{key: Tab; label: string}> = [
  {key: 'dashboard', label: 'Dashboard'},
  {key: 'weight', label: 'Weight'},
  {key: 'settings', label: 'Dev panel'},
];

export default function App() {
  // Reads come from local SQLite, so they're cheap; refetch on invalidation, not on a timer.
  const queryClient = useMemo(
    () => new QueryClient({defaultOptions: {queries: {staleTime: Infinity, retry: 1}}}),
    [],
  );
  const [services, setServices] = useState<Services | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>('dashboard');

  useEffect(() => {
    let disposed = false;
    let created: Services | null = null;
    createServices(queryClient)
      .then(s => {
        created = s;
        if (disposed) {
          s.dispose();
        } else {
          setServices(s);
        }
      })
      .catch(e => !disposed && setError(e instanceof Error ? e : new Error(String(e))));
    return () => {
      disposed = true;
      created?.dispose();
    };
  }, [queryClient, attempt]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.root}>
        {error ? (
          <StateView kind="error" title="Couldn't open local storage" message={error.message} actionLabel="Try again" onAction={() => { setError(null); setAttempt(a => a + 1); }} />
        ) : !services ? (
          <StateView kind="loading" title="Starting…" />
        ) : (
          <QueryClientProvider client={queryClient}>
            <ServicesProvider services={services}>
              <SyncBanner />
              <View style={styles.body}>
                {tab === 'dashboard' ? <DashboardScreen /> : tab === 'weight' ? <WeightScreen /> : <SettingsScreen />}
              </View>
              <View style={styles.tabs}>
                {TABS.map(t => (
                  <Pressable key={t.key} accessibilityRole="tab" accessibilityState={{selected: tab === t.key}} onPress={() => setTab(t.key)} style={styles.tab} testID={`tab-${t.key}`}>
                    <Text style={[styles.tabText, tab === t.key && styles.tabActive]}>{t.label}</Text>
                  </Pressable>
                ))}
              </View>
            </ServicesProvider>
          </QueryClientProvider>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.bg},
  body: {flex: 1},
  tabs: {flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.card},
  tab: {flex: 1, alignItems: 'center', paddingVertical: spacing.md},
  tabText: {fontSize: 13, color: colors.muted, fontWeight: '600'},
  tabActive: {color: colors.primary},
});
