import {Measurement} from '../../domain/measurement';

export type OpKind = 'create' | 'update' | 'delete';

export interface PushRequest {
  /** Idempotency key: retrying the same opId must never apply twice. */
  opId: string;
  op: OpKind;
  record: Measurement;
  /** Server version the client based this change on (optimistic concurrency). */
  baseVersion: number;
}

export type ApiErrorKind =
  | 'network' // no connectivity / timeout / lost response: retry
  | 'retryable' // 429 / 5xx: retry with backoff
  | 'conflict' // 409: version mismatch, carries server copy
  | 'rejected'; // other 4xx: retrying cannot help

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status?: number,
    readonly current?: Measurement,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface PullResult {
  records: Measurement[];
  /** Opaque monotonically increasing cursor; pass back as `since`. */
  cursor: number;
}

/** Everything the app needs from a backend. The mock implements this; so would REST. */
export interface ApiClient {
  push(req: PushRequest): Promise<Measurement>;
  pull(since: number): Promise<PullResult>;
}
