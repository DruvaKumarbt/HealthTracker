import {Measurement} from './measurement';

/**
 * Display precedence for several rows describing the same metric on the same day.
 *
 * Rules (documented in README):
 *  1. Tombstoned rows never display.
 *  2. A manual entry beats a device sample (the user's intent is explicit).
 *  3. Within the same source, the most recently updated row wins.
 *  4. Ties break on higher version, then on id, so the result is deterministic
 *     regardless of arrival order (the property that makes sync order-independent).
 */
export function compareForDisplay(a: Measurement, b: Measurement): number {
  if (a.source !== b.source) {
    return a.source === 'manual' ? 1 : -1;
  }
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt - b.updatedAt;
  }
  if (a.version !== b.version) {
    return a.version - b.version;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Picks the row to display from competing candidates, or null if none are live. */
export function pickDisplayed(
  candidates: readonly Measurement[],
): Measurement | null {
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

export type ConflictWinner = 'local' | 'server';

/**
 * Resolves an optimistic-concurrency conflict (server answered 409 with its
 * current copy). Last-writer-wins on `updatedAt`; an exact tie goes to the
 * local copy so a user's edit is not silently discarded.
 */
export function resolveVersionConflict(
  local: Measurement,
  server: Measurement,
): {winner: ConflictWinner; resolved: Measurement} {
  if (local.updatedAt >= server.updatedAt) {
    // Rebase the local edit on top of the server version so the retry succeeds.
    return {
      winner: 'local',
      resolved: {...local, version: server.version + 1},
    };
  }
  return {winner: 'server', resolved: server};
}

/** Keeps the first sample per (source, externalId); makes imports idempotent. */
export function dedupeByExternalId<
  T extends {externalId: string | null; source?: string},
>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (item.externalId === null) {
      out.push(item);
      continue;
    }
    const key = `${item.source ?? ''}|${item.externalId}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}
