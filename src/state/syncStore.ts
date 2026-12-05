import {create} from 'zustand';
import type {SyncStatus} from '../sync/syncEngine';

/** Tiny store holding only sync status (UI state). Data lives in SQLite + react-query. */
export const useSyncStore = create<SyncStatus>(() => ({
  phase: 'idle',
  pending: 0,
  failed: 0,
  lastSyncedAt: null,
  lastError: null,
}));
