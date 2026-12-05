import {RawSample} from '../../domain/normalize';

export type ProviderAvailability =
  | {status: 'available'}
  | {status: 'unavailable'; reason: 'not_installed' | 'permission_denied' | 'error'; message: string};

/**
 * The only thing the app knows about a health source. HealthKit, Health Connect and the
 * mock all implement this; dialect differences end at the normalizer (domain/normalize.ts).
 */
export interface HealthDataProvider {
  readonly id: string;
  availability(): Promise<ProviderAvailability>;
  requestPermission(): Promise<boolean>;
  /** Raw, provider-dialect samples with timestamp in [from, to). */
  fetchSamples(range: {from: number; to: number}): Promise<RawSample[]>;
}
