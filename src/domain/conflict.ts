import {Measurement} from './measurement';

/**
 * Two simple rules decide what the user sees and what survives a sync.
 *
 * 1. WHICH ROW IS SHOWN for a metric on a day (pickDisplayed):
 *    - deleted rows never show
 *    - a manual entry beats a device reading (the user's intent is explicit)
 *    - otherwise the most recently updated row wins
 *    - an exact tie falls back to id, so the answer never depends on arrival order
 *
 * 2. WHICH COPY SURVIVES when the same record exists on the phone and on the
 *    server (isNewer): last write wins, by `updatedAt`.
 */
export function compareForDisplay(a: Measurement, b: Measurement): number {
  if (a.source !== b.source) {
    return a.source === 'manual' ? 1 : -1;
  }
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt - b.updatedAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Picks the row to display from competing candidates, or null if none are live. */
export function pickDisplayed(candidates: readonly Measurement[]): Measurement | null {
  let best: Measurement | null = null;
  for (const m of candidates) {
    if (m.deletedAt !== null) {
      continue;
    }
    if (best === null || compareForDisplay(m, best) > 0) {
      best = m;
    }
  }
  return best;
}

/** Last-write-wins between two copies of the SAME record. Equal timestamps are not "newer". */
export const isNewer = (a: {updatedAt: number}, b: {updatedAt: number}): boolean => a.updatedAt > b.updatedAt;
