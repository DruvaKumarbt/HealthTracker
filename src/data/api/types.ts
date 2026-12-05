import {Measurement} from '../../domain/measurement';

export interface PushRequest {
  /** Idempotency key: sending the same opId twice must never apply twice. */
  opId: string;
  /** Full snapshot of the record (a delete is a snapshot with `deletedAt` set). */
  record: Measurement;
}

export type ApiErrorKind =
  | 'network' // no connectivity / timeout / lost response: retry later
  | 'retryable' // 429 / 5xx: retry later with backoff
  | 'rejected'; // other 4xx: retrying cannot help

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface PullResult {
  records: Measurement[];
  /** Opaque, ever-increasing position; pass it back as `since` to get only newer changes. */
  cursor: number;
}

/** Everything the app needs from a backend. The mock implements this; so would a REST client. */
export interface ApiClient {
  /** Returns the copy the server now holds (ours, or a newer one if the server already had it). */
  push(req: PushRequest): Promise<Measurement>;
  pull(since: number): Promise<PullResult>;
}
