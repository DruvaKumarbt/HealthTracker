import {isNewer} from '../../domain/conflict';
import {Measurement} from '../../domain/measurement';
import {ApiClient, ApiError, PullResult, PushRequest} from './types';

export interface MockApiConfig {
  /** Simulates no connectivity: every call fails fast with a network error. */
  offline: boolean;
  latencyMs: number;
  jitterMs: number;
  /** Probability of a 503 before the request is applied. */
  failureRate: number;
  /** Probability the request IS applied but the response is lost (classic idempotency trap). */
  lostResponseRate: number;
  /** Probability the server receives the same request twice. */
  duplicateRequestRate: number;
}

export const DEFAULT_MOCK_CONFIG: MockApiConfig = {
  offline: false,
  latencyMs: 300,
  jitterMs: 200,
  failureRate: 0,
  lostResponseRate: 0,
  duplicateRequestRate: 0,
};

export interface MockApiDeps {
  config?: Partial<MockApiConfig>;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface MockApi extends ApiClient {
  config: MockApiConfig;
  /** Deterministic fault injection: consumed one per call, before processing. */
  injectFailures(errors: ApiError[]): void;
  /** Writes straight to "server" state, as if another device had synced. */
  seedRemote(record: Measurement): Measurement;
  /** Inspection for tests/dev panel. */
  serverRecords(): Measurement[];
  requestLog: PushRequest[];
}

export function createMockApi(deps: MockApiDeps = {}): MockApi {
  const config: MockApiConfig = {...DEFAULT_MOCK_CONFIG, ...deps.config};
  const random = deps.random ?? Math.random;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));

  const records = new Map<string, Measurement>();
  const seqOf = new Map<string, number>();
  const idempotency = new Map<string, Measurement>();
  let seq = 0;
  let injected: ApiError[] = [];
  const requestLog: PushRequest[] = [];

  const store = (m: Measurement) => {
    records.set(m.id, m);
    seqOf.set(m.id, ++seq);
    return m;
  };

  async function delay() {
    const ms = config.latencyMs + random() * config.jitterMs;
    if (ms > 0) {
      await sleep(ms);
    }
  }

  /** Latency first, then whichever failure is configured. Shared by push and pull. */
  async function failBeforeProcessing() {
    await delay();
    if (config.offline) {
      throw new ApiError('network', 'Network request failed');
    }
    const forced = injected.shift();
    if (forced) {
      throw forced;
    }
    if (random() < config.failureRate) {
      throw new ApiError('retryable', 'Service unavailable', 503);
    }
  }

  function applyPush(req: PushRequest): Measurement {
    const cached = idempotency.get(req.opId);
    if (cached) {
      return cached; // duplicate delivery: same answer, no second effect
    }
    const existing = records.get(req.record.id);
    // Last write wins: an older edit never overwrites a newer one. Either way the caller
    // gets back the copy the server now holds.
    const result = existing && isNewer(existing, req.record) ? existing : store(req.record);
    idempotency.set(req.opId, result);
    return result;
  }

  return {
    config,
    requestLog,
    injectFailures(errors) {
      injected = [...injected, ...errors];
    },
    seedRemote(record) {
      return store(record);
    },
    serverRecords: () => [...records.values()],

    async push(req) {
      await failBeforeProcessing();
      requestLog.push(req);
      let result = applyPush(req);
      if (random() < config.duplicateRequestRate) {
        requestLog.push(req);
        result = applyPush(req);
      }
      if (random() < config.lostResponseRate) {
        throw new ApiError('network', 'Connection lost before response');
      }
      return result;
    },

    async pull(since): Promise<PullResult> {
      await failBeforeProcessing();
      const changed = [...records.values()]
        .filter(r => (seqOf.get(r.id) ?? 0) > since)
        .sort((a, b) => seqOf.get(a.id)! - seqOf.get(b.id)!);
      return {records: changed, cursor: Math.max(since, seq)};
    },
  };
}
