# Architecture

Dependencies point inward: UI → state hooks → repositories / sync engine → domain. The domain layer has no React Native or storage imports.

```mermaid
flowchart TB
  subgraph UI["UI (src/features, src/ui)"]
    Dash[Dashboard]
    Weight[Weight list + form]
    Dev[Dev panel]
    Banner[SyncBanner]
  end

  subgraph State["State (src/state)"]
    RQ["TanStack Query<br/>(reads from SQLite, invalidated on write/sync)"]
    SS["useSyncStatus<br/>(reads the engine)"]
  end

  subgraph Core["Core"]
    Repo["MeasurementRepo<br/>create / update / remove / listPage / inRange"]
    Outbox["OutboxRepo<br/>one row per record to upload"]
    Engine["SyncEngine<br/>one sync at a time, backoff, idempotency, last-write-wins"]
    Life["lifecycle.ts<br/>AppState + NetInfo"]
  end

  subgraph Domain["Domain (pure TS)"]
    Norm[normalize]
    Conf[conflict]
    Agg[aggregate / goals]
  end

  SQLite[("SQLite<br/>op-sqlite")]
  API["ApiClient interface<br/>(mockApi: latency, 503, lost/duplicate responses)"]

  subgraph Health["Health integration (src/integrations/health)"]
    Prov["HealthDataProvider interface"]
    Mock["MockHealthProvider<br/>(3 vendor dialects)"]
    Imp[importHealthData]
  end

  Dash --> RQ
  Weight --> RQ
  Dev --> Engine
  Banner --> SS
  RQ --> Repo
  RQ --> Agg
  Repo -- "one transaction:<br/>row + outbox row" --> SQLite
  Repo --> Outbox
  Outbox --> SQLite
  Engine --> Outbox
  Engine --> Repo
  Engine --> Conf
  Engine -- "push (opId)" --> API
  API -- "pull (cursor)" --> Engine
  Engine --> SS
  Life -- "foreground / back online" --> Engine
  Prov --> Mock
  Mock -- "raw vendor samples" --> Imp
  Imp --> Norm
  Norm -- "canonical samples" --> Repo
```

## Write path (offline-safe)

```
User taps Save
   │
   ▼
MeasurementRepo.create/update/remove
   │  one SQLite transaction: measurements row + its outbox row
   ▼
UI re-reads from SQLite (optimistic; "Pending sync" tag)
   │
   ▼  (best effort, any time)
SyncEngine.trigger() ── offline? ──► stop, banner says "saved on this device"
   │ online
   ▼
push each outbox row (opId = idempotency key)
   ├─ ok         → delete the row, keep the server's copy, mark record synced
   ├─ 4xx        → row marked "failed", visible in banner, user can retry
   └─ network/5xx→ stop, exponential backoff + jitter, timer retries later
   ▼
pull since cursor → apply only if newer (updatedAt) AND no outbox row for that record
```

## Read path

Everything the UI shows comes from SQLite via TanStack Query. Aggregation (daily values, 7d/30d daily and 3m weekly buckets, goal progress) runs inside the query function, so components receive ≤ ~90 chart points and never touch raw history.
