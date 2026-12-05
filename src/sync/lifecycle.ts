import NetInfo from '@react-native-community/netinfo';
import {AppState, AppStateStatus} from 'react-native';
import {SyncEngine} from './syncEngine';

export interface AppStateSource {
  addEventListener(type: 'change', fn: (s: AppStateStatus) => void): {remove(): void};
}
export interface NetworkSource {
  subscribe(fn: (online: boolean) => void): () => void;
}

export const netInfoSource: NetworkSource = {
  subscribe: fn =>
    NetInfo.addEventListener(s => fn(s.isConnected !== false && s.isInternetReachable !== false)),
};

/**
 * Wires platform signals to the sync engine:
 *  - foreground        -> sync + (caller refetches); covers "reopened after hours"
 *  - background        -> best-effort flush; we never rely on it finishing, because the OS may
 *                         suspend us mid-request. Durability comes from the outbox, not from this.
 *  - connectivity back -> sync immediately instead of waiting for the backoff timer
 * Returns the online flag getter and a cleanup function.
 */
export function bindLifecycle(
  engine: SyncEngine,
  sources: {appState?: AppStateSource; network?: NetworkSource} = {},
): {isOnline: () => boolean; dispose: () => void} {
  const appState = sources.appState ?? AppState;
  const network = sources.network ?? netInfoSource;
  let online = true;

  const stopNet = network.subscribe(next => {
    const regained = !online && next;
    online = next;
    if (regained) {
      void engine.trigger();
    }
  });
  const sub = appState.addEventListener('change', state => {
    if (state === 'active' || state === 'background') {
      void engine.trigger();
    }
  });
  return {
    isOnline: () => online,
    dispose: () => {
      stopNet();
      sub.remove();
    },
  };
}
