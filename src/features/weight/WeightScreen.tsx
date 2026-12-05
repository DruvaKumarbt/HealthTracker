import React, {memo, useCallback, useMemo, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import {overriddenDeviceIds} from '../../domain/aggregate';
import type {StoredMeasurement} from '../../data/db/measurementRepo';
import {useMeasurementMutations, useMeasurementPages} from '../../state/queries';
import {StateView} from '../../ui/StateView';
import {colors, spacing} from '../../ui/theme';
import {formatDate} from '../metrics';
import {WeightForm} from './WeightForm';

const ROW_H = 64;

const Row = memo(function Row({item, overridden, onPress}: {item: StoredMeasurement; overridden: boolean; onPress: (m: StoredMeasurement) => void}) {
  const editable = item.source === 'manual';
  return (
    <Pressable disabled={!editable} onPress={() => onPress(item)} style={[styles.row, overridden && styles.dim]} testID={`row-${item.id}`}>
      <View>
        <Text style={styles.value}>{item.value.toFixed(1)} kg</Text>
        <Text style={styles.date}>
          {formatDate(item.measuredAt)} · {item.source === 'manual' ? 'Entered by you' : 'From health data'}
          {overridden ? ' · Overridden by your entry' : ''}
        </Text>
      </View>
      {item.syncStatus === 'pending' ? <Text style={styles.pending}>Pending sync</Text> : null}
    </Pressable>
  );
});

export function WeightScreen() {
  const q = useMeasurementPages('weight');
  const {create, update, remove} = useMeasurementMutations();
  const [editing, setEditing] = useState<StoredMeasurement | 'new' | null>(null);

  const items = useMemo(() => q.data?.pages.flat() ?? [], [q.data]);
  const overridden = useMemo(() => overriddenDeviceIds(items), [items]);
  const onRow = useCallback((m: StoredMeasurement) => setEditing(m), []);
  const close = () => setEditing(null);

  return (
    <View style={styles.flex}>
      <View style={styles.header}>
        <Text style={styles.h1}>Weight history</Text>
        <Pressable accessibilityRole="button" onPress={() => setEditing('new')} style={styles.add} testID="add-weight">
          <Text style={styles.addText}>+ Add</Text>
        </Pressable>
      </View>

      {q.isPending ? (
        <StateView kind="loading" />
      ) : q.isError ? (
        <StateView kind="error" message={String(q.error)} actionLabel="Try again" onAction={() => void q.refetch()} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={m => m.id}
          renderItem={({item}) => <Row item={item} overridden={overridden.has(item.id)} onPress={onRow} />}
          extraData={overridden}
          getItemLayout={(_, i) => ({length: ROW_H, offset: ROW_H * i, index: i})}
          initialNumToRender={15}
          windowSize={7}
          removeClippedSubviews
          onEndReachedThreshold={0.5}
          onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && void q.fetchNextPage()}
          ListEmptyComponent={<StateView kind="empty" title="No weight entries" message="Tap “+ Add” to record your first measurement. It works offline." />}
          ListFooterComponent={q.isFetchingNextPage ? <StateView kind="loading" title="Loading more…" /> : undefined}
        />
      )}

      {editing !== null ? (
        <WeightForm
          key={editing === 'new' ? 'new' : editing.id}
          visible
          initial={editing === 'new' ? undefined : {value: editing.value, measuredAt: editing.measuredAt}}
          onCancel={close}
          onSubmit={d => {
            if (editing === 'new') {
              create.mutate(d);
            } else {
              update.mutate({id: editing.id, ...d});
            }
            close();
          }}
          onDelete={editing === 'new' ? undefined : () => { remove.mutate(editing.id); close(); }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {flex: 1},
  header: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: spacing.lg},
  h1: {fontSize: 20, fontWeight: '700', color: colors.text},
  add: {backgroundColor: colors.primary, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: 8},
  addText: {color: '#fff', fontWeight: '700'},
  row: {height: ROW_H, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: spacing.lg, backgroundColor: colors.card, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border},
  dim: {opacity: 0.5},
  value: {fontSize: 17, fontWeight: '600', color: colors.text},
  date: {fontSize: 12, color: colors.muted, marginTop: 2},
  pending: {fontSize: 12, color: colors.warn, fontWeight: '600'},
});
