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
    ZS["zustand<br/>(sync status only)"]
  end

  subgraph Core["Core"]
    Repo["MeasurementRepo<br/>create / update / remove / listPage / inRange"]
    Outbox["OutboxRepo<br/>durable pending ops"]
    Engine["SyncEngine<br/>single-flight, backoff, idempotency, conflicts"]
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
  Banner --> ZS
  RQ --> Repo
  RQ --> Agg
  Repo -- "one transaction:<br/>row + outbox op" --> SQLite
  Repo --> Outbox
  Outbox --> SQLite
  Engine --> Outbox
  Engine --> Repo
  Engine --> Conf
  Engine -- "push (opId)" --> API
  API -- "pull (cursor)" --> Engine
  Engine --> ZS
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
   │  one SQLite transaction: measurements row + outbox op
   ▼
UI re-reads from SQLite (optimistic; "Pending sync" tag)
   │
   ▼  (best effort, any time)
SyncEngine.trigger() ── offline? ──► stop, banner says "saved on this device"
   │ online
   ▼
push head op per entity (opId = idempotency key)
   ├─ ok         → delete op, rebase later ops, mark row synced
   ├─ 409        → resolveVersionConflict (newer updatedAt wins; tie → local)
   ├─ 4xx        → op "failed", visible in banner, user can retry
   └─ network/5xx→ exponential backoff + jitter, timer re-arms
   ▼
pull since cursor → apply only if newer AND no unsynced local edit
```

## Read path

Everything the UI shows comes from SQLite via TanStack Query. Aggregation (daily values, 7d/30d daily and 3m weekly buckets, goal progress) runs inside the query function, so components receive ≤ ~90 chart points and never touch raw history.
