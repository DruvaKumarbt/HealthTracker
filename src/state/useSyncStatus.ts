import {useSyncExternalStore} from 'react';
import {useServices} from '../app/ServicesContext';
import type {SyncStatus} from '../sync/syncEngine';

/** Live sync status straight from the engine (no extra state library needed). */
export function useSyncStatus(): SyncStatus {
  const {engine} = useServices();
  return useSyncExternalStore(engine.subscribe, engine.getStatus);
}
