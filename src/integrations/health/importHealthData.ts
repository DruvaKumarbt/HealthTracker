import {MeasurementRepo} from '../../data/db/measurementRepo';
import {normalizeSamples} from '../../domain/normalize';
import {HealthDataProvider} from './types';

export type ImportResult =
  | {status: 'unavailable'; reason: string; message: string}
  | {status: 'failed'; message: string}
  | {status: 'ok' | 'partial'; imported: number; skipped: number; rejected: number; rejectedReasons: string[]};

/**
 * Provider -> normalize -> store. The app layer calls only this; it never sees dialects.
 * Partial data is a first-class outcome: bad samples are counted and reported, not fatal.
 */
export async function importHealthData(
  provider: HealthDataProvider,
  repo: MeasurementRepo,
  range: {from: number; to: number},
): Promise<ImportResult> {
  const availability = await provider.availability();
  if (availability.status === 'unavailable') {
    return {status: 'unavailable', reason: availability.reason, message: availability.message};
  }
  let raws;
  try {
    raws = await provider.fetchSamples(range);
  } catch (e) {
    return {status: 'failed', message: e instanceof Error ? e.message : String(e)};
  }
  const {samples, rejected} = normalizeSamples(raws);
  const imported = await repo.upsertDeviceSamples(samples);
  return {
    status: rejected.length > 0 ? 'partial' : 'ok',
    imported,
    skipped: samples.length - imported,
    rejected: rejected.length,
    rejectedReasons: [...new Set(rejected.map(r => r.reason))],
  };
}
