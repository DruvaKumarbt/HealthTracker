# Health Progress Tracker

A React Native (0.88, React 19) app for tracking health and fitness progress, built for the Tech Lead assignment. The focus is engineering decisions: an offline-first data layer, a provider-agnostic health integration, and conflict-safe synchronization against a mock backend.

- Architecture diagram: [docs/architecture.md](docs/architecture.md) (Mermaid; overview also below)
- AI usage: [docs/ai-log.md](docs/ai-log.md) and the section near the end of this file

## How it works in one minute

1. **The phone is the source of truth.** Everything the user sees is read from SQLite on the device, so the app behaves the same online and offline.
2. **Every edit is saved twice in one step:** the record itself and a "please upload this" note in an *outbox* table. Both happen in one database transaction, so one can never exist without the other.
3. **A sync engine empties the outbox** whenever something wakes it (a save, the app coming to the foreground, the network coming back, a retry timer). It uploads each record with a unique id (`opId`), so the server can ignore repeats. If the network fails it waits (1s, 2s, 4s... with some randomness) and tries again. If the server refuses a record, the record is marked failed and the user sees a Retry button.
4. **If two copies of a record disagree, the later `updatedAt` wins.** A manual entry always beats a device reading for display.
5. **Health data comes in through one interface** (`HealthDataProvider`). Each vendor names and measures things differently, so a normalizer converts everything to one shape before the rest of the app sees it.

## Status at a glance

| Level | What |
|---|---|
| **Implemented** | Dashboard (weight, steps, sleep, water) with 7d / 30d / 3m ranges and charts; goal progress (weight, steps); manual weight add / edit / delete / history (paginated); SQLite persistence; transactional outbox (one queued upload per record); sync engine (retry with backoff + jitter, idempotency keys, survives app kill, one sync at a time, last-write-wins conflicts); mock API with fault injection; pluggable health provider with three vendor dialects and normalization; foreground/background/connectivity handling; loading / error / empty / partial / offline / provider-unavailable states; dev panel to trigger every failure mode; 53 automated tests |
| **Partially implemented** | Goals (two hard-coded goals, no editing UI); chart downsampling (daily, weekly for 3m, no zoom/pan); history pagination (list only; dashboard loads the whole chart window); background behavior (flush on background is best effort, no OS background task) |
| **Designed, not implemented** | Real HealthKit / Health Connect adapters; login and multi-device sync; BGTaskScheduler / WorkManager; SQL rollup tables for multi-year charts; server-assigned versions / hybrid logical clocks (I removed version numbers on purpose, see Trade-offs); encryption at rest; syncing device samples across devices |
| **Next** | See [What I would improve](#what-i-would-improve-with-more-time) |

## Setup

Requirements: Node ≥ 22.11, Xcode with an iOS simulator, CocoaPods. The iOS project uses standard **CocoaPods** (no extra setup steps).

```bash
npm install
cd ios && pod install && cd ..   # if CocoaPods complains about encoding: export LANG=en_US.UTF-8
npm start                        # Metro bundler (keep running)
npm run ios                      # or open ios/HealthTracker.xcworkspace in Xcode
```

```bash
npm test          # 53 tests, runs in Node (no simulator needed)
npx tsc --noEmit  # typecheck
npm run lint      # 0 errors; some style warnings (no-void, inline styles)
```

Notes:
- Open `ios/HealthTracker.xcworkspace` (not the `.xcodeproj`) when using Xcode directly.
- Only iOS (iPhone 17 simulator) was run. Android code paths exist (op-sqlite and NetInfo are cross-platform) but were not built or tested.
- **First run starts empty.** The SQLite database lives on the device and is created on first launch; no data ships with the repo and nothing is imported automatically. To see data, either add manual weight entries, or press **Connect and import** at the top of the Dashboard (or **Connect health data** on its empty state). The same import is in the **Dev panel** as **Connect & import last 120 days**. **Provider installed** must be on in the Dev panel (it is by default); otherwise you get "Health app is not available on this device". The mock device samples are generated in code from a fixed seed, so they are repeatable. **Load 3 years of demo data** exercises the large-history case.
- The **Dev panel** also simulates offline, 503 server errors (every request fails while on), duplicate requests, slow responses, provider failure and invalid samples. A lost response (the server applied the change but the client never heard back) is supported by the mock API and covered by a unit test, but has no panel toggle. The mock server is in memory and resets on every launch; local data is kept.

## Architecture overview

```
 UI (features/, ui/)  ──►  state hooks (TanStack Query)
                                    │
              ┌─────────────────────┼──────────────────────┐
              ▼                     ▼                      ▼
     MeasurementRepo ◄──────── SyncEngine ───────►  ApiClient (mock)
     OutboxRepo (SQLite)     (lifecycle.ts: AppState + NetInfo)
              ▲
              │ canonical samples
        importHealthData ── normalize ◄── HealthDataProvider (mock A/B/C → HealthKit/Health Connect)

 domain/ (pure TS): measurement types, normalize, conflict rules, aggregate + goals
```

| Layer | Path | Responsibility |
|---|---|---|
| Domain | `src/domain` | Types, unit/dialect normalization, conflict rules, daily/weekly aggregation, goal math. No RN or storage imports, so it is fast to test. |
| Data | `src/data/db`, `src/data/api` | SQLite schema + migrations, repositories, outbox; `ApiClient` interface and the mock server. |
| Sync | `src/sync` | `SyncEngine` and lifecycle binding. |
| Integration | `src/integrations/health` | `HealthDataProvider` interface, mock vendors, importer. The rest of the app never sees vendor field names. |
| State | `src/state` | TanStack Query hooks for reads; `useSyncStatus` reads sync status straight from the engine. |
| UI | `src/features`, `src/ui` | Screens and shared components. |
| Composition | `src/app/services.ts` | The only place concrete implementations are chosen. Swapping the mock API or provider is a one-line change there. |

## Key technical decisions

| Decision | Why | Trade-off |
|---|---|---|
| **SQLite (op-sqlite)** over MMKV/AsyncStorage | Indexed range queries, keyset pagination and transactions; scales to years of data without loading blobs into JS. A transaction gives "row + outbox op" atomicity. | Native module (needs a native rebuild); more code than a key-value store. |
| **Outbox pattern** (one row per record) | A mutation is durable the moment it is committed locally; the network is an optimization, not a dependency. One row per record means a newer edit just replaces the older snapshot, so there is no ordering or merging logic. | Intermediate edits are not uploaded one by one; only the latest snapshot is. Fine for last-write-wins. |
| **TanStack Query for reads** | The "server" for the UI is local SQLite; Query gives caching, invalidation and loading/error states for free. Sync status needs no library: React's `useSyncExternalStore` subscribes to the engine. | Query is used with `staleTime: Infinity` and manual invalidation, which is unusual and must be understood. |
| **Interfaces at the boundaries** (`ApiClient`, `HealthDataProvider`, `SqlDb`) | The mock and real implementations are interchangeable; tests run the production SQL in memory (better-sqlite3). | Slight indirection. |
| **Hand-rolled SVG chart** | Input is already bucketed to ≤ ~90 points, so a simple `Polyline`/`Rect` chart is enough and avoids a heavy dependency. | No axes labels, tooltips, pan/zoom. |
| **No React Navigation** | `react-native-screens` failed to compile in an earlier SPM-based setup (not retried on CocoaPods), and a 3-tab app doesn't need a navigation library for this assignment. | No deep links, back stack or transitions. Revisit if the app grows beyond three tabs. |
| **Client-generated UUIDs (v7-shaped)** | Offline creates need a stable identity before the server sees them; time-ordered ids are index-friendly. | Not a real crypto UUID; collision resistance relies on `Math.random`. |

## State-management approach

- **Source of truth:** SQLite. UI never holds a copy of domain data in a store.
- **Reads:** `useDashboard(range)` / `useMeasurementPages(metric)` query SQLite. Aggregation happens in the query function.
- **Writes:** mutations call the repository (local commit first), invalidate `['m']` queries, then ask the sync engine to run.
- **Sync status:** the engine owns it; the banner and dev panel read it with `useSyncStatus()` (`useSyncExternalStore`). Query invalidation happens when a sync round ends, so the screens reflect pulled changes.

## Local persistence approach

Tables (`src/data/db/migrations.ts`, versioned via `PRAGMA user_version`):

- `measurements(id, metric, value, measured_at, source, external_id, updated_at, deleted_at, sync_status)`
  - Soft delete (tombstone) so deletions can sync.
  - Index `(metric, measured_at DESC)` for charts and lists.
  - `UNIQUE(source, external_id)` for device samples, so re-importing is idempotent at the storage level.
- `outbox(entity_id PRIMARY KEY, op_id, payload, state, last_error)`: one row per record that still has to be uploaded, holding its latest snapshot. `state` is `pending` or `failed`.
- `sync_state(key, value)` holds the pull cursor ("give me what changed since here").

Values are stored in canonical units (kg, count, min, ml, kcal); conversion happens in the normalizer and at display time.

## Health / device integration approach

```
Provider (vendor dialect) → HealthDataProvider.fetchSamples → normalizeSamples → canonical samples → repo.upsertDeviceSamples
```

- `HealthDataProvider` exposes `availability()`, `requestPermission()`, `fetchSamples(range)`. A HealthKit or Health Connect adapter would implement the same interface.
- The mock emits three dialects: A `weight_kg` (kg), B `weight` (**lb**, sleep in hours, water in litres), C `body_weight` (kg, `sleep_minutes`, `dietary_water`).
- `normalize.ts` maps aliases to metrics, converts units, validates plausible ranges, and derives a deterministic `externalId` when the provider gives none. Invalid samples are **reported, not thrown** (`partial` result).
- Outcomes are explicit: `ok`, `partial`, `failed`, `unavailable` (not installed / permission denied), each surfaced in the UI.
- **Device data is not synced to the backend.** Each device can re-read its own provider, and syncing it would require cross-device dedupe. This is a deliberate scope decision.

## Offline / synchronization strategy

1. **Local write** (`MeasurementRepo`): one transaction saves the row and writes (or replaces) that record's outbox row with a fresh `opId`. The row shows a "Pending sync" tag.
2. **Push** (`SyncEngine`): send each outbox row to the server. On success the row leaves the outbox and the local record is replaced by the copy the server returned (normally identical).
3. **Errors:**
   - network / 429 / 5xx → stop, wait `min(cap, base·2ⁿ)` with jitter, then try again from a timer. The row stays queued, so nothing is lost.
   - other 4xx → that row is marked `failed`, the rest continue, and the banner shows the count with **Retry**.
4. **Pull** after push, using an ever-increasing cursor, so only changes made elsewhere come down.
5. **Triggers:** a local save, app foreground, connectivity regained, the retry timer, or the manual button. Only one sync runs at a time; a trigger that arrives meanwhile just asks for one more round.
6. **Edit during an upload:** if the user edits a record while its upload is in flight, the edit replaces the outbox row (new `opId`). When the old upload is confirmed the engine notices its row is gone and leaves the local record alone; the new upload goes out next, so the edit is never lost.

The mock API simulates latency, 503s, a **lost response** (server applied it, client never heard back), **duplicate requests**, offline, and injectable errors. The server remembers every `opId` it has applied and returns the same answer for a repeat.

## Conflict-resolution approach

Rules (`src/domain/conflict.ts`, all unit tested):

| Situation | Outcome |
|---|---|
| Same day/metric, manual vs device | **Manual wins**; if the manual entry is deleted, the device value shows. |
| Same record on phone and server | **Last write wins:** the copy with the later `updatedAt` survives. An equal timestamp is not "newer", so nothing is overwritten needlessly. |
| Server already has a newer copy when we upload | The server keeps its copy and returns it; we adopt it. |
| Pulled record vs local | Applied only if it is strictly newer **and** that record has no upload waiting in the outbox. Stale, duplicate or out-of-order pulls are ignored. |
| Duplicate request / response | The server returns the saved result for a repeated `opId`; the client ignores a confirmation for an upload that is already gone. |

Worked example from the assignment (covered by an end-to-end test):

```
10:01 user records 72.8 (manual, offline)     → row A, outbox: create
10:02 device reports 72.5                     → separate row B (device, local only)
10:03 user edits A to 72.6                    → replaces the queued snapshot of A
10:04 sync                                    → server receives one upload of A with 72.6
Displayed: A (manual beats device) = 72.6 kg
```

**Known weakness, and what I would do in production:** last-write-wins uses *client* clocks, so a device with a skewed clock can win incorrectly, and there is no way to detect that two edits were made without seeing each other. Production should use server-assigned version numbers (so the server can answer "your edit was based on an old copy") plus a hybrid logical clock, or field-level merges where users edit different fields. I first built version numbers and 409 conflict handling, then removed them because for a single health value with one editor per day, LWW is enough and far easier to reason about.

## Application lifecycle

| Scenario | Behavior |
|---|---|
| Background during sync | A flush is attempted on `background` but nothing relies on it finishing; the upload stays in the SQLite outbox until the server confirms it, and is retried (idempotent). *Implemented.* |
| Terminated with pending op | The outbox is durable and the app triggers a sync at startup, so whatever was still queued goes out; the server ignores it if it had already applied it. *Implemented and tested; also checked by hand on the simulator.* |
| Connectivity lost mid-request | Treated as retryable; backoff timer. When connectivity returns, sync runs immediately instead of waiting. *Implemented.* |
| Reopened after hours | Foreground triggers push + incremental pull from the cursor; UI shows cached local data first. *Implemented.* |
| Login from another device | *Designed, not implemented:* server cursor pull, tombstones, last-write-wins as above (plus server versions in production); device samples are re-read per device. |
| OS background execution | *Designed, not implemented:* BGTaskScheduler / WorkManager periodic drain. |

## Performance considerations

- **Charts:** aggregation is in the query layer; the chart receives at most ~90 points (daily for 7d/30d, weekly means for 3m) and is `memo`-ized.
- **Lists:** keyset pagination (30 rows/page, no `OFFSET`), `FlatList` with fixed `getItemLayout`, memoized rows, stable keys, `windowSize`/`initialNumToRender` tuned, `removeClippedSubviews`.
- **JS thread:** op-sqlite runs through JSI off the JS thread. Remaining JS work per dashboard load is bounded by the chart window (≤ 90 days × metrics).
- **Re-renders:** screens don't hold data in global state; `MetricCard` and rows are memoized; query keys are scoped (`['m','dashboard',range]`).
- **At years of data (design):** add daily rollup tables maintained in the write/import transaction so 3m/1y charts read pre-aggregated rows; consider `GROUP BY` day in SQL; archive/prune tombstones; chunk imports.
- **Not measured:** I did not benchmark the 3-year demo data load, list scroll smoothness, or memory. Claims above are design intent, not measurements. The importer does one existence query per sample inside a transaction, which I expect to be slow for very large imports and would batch.

## Loading, error and empty states

Handled by one `StateView` primitive plus the sync banner:

| State | Where |
|---|---|
| Initial loading | Startup, dashboard, weight list |
| API failure / sync failure | Sync banner (retry), dev panel status |
| No health data | Dashboard empty state with a connect action |
| No history in range | Chart card empty state |
| Partial data | Per-card "No data"; import reports skipped invalid samples |
| Provider unavailable | Dashboard notice (not installed / permission denied), manual entry still works |
| Offline | Banner shows how many changes are saved only on this device |

## Testing strategy

53 tests, all running in Node with the production SQL executed against in-memory SQLite:

- **Domain (14):** normalization across dialects and units, bad samples, deterministic external ids, which-row-is-shown rules, order independence, last-write-wins, aggregation and bucketing, goal progress.
- **Sync (20):** offline queue, one upload per record, tombstones, an edit made during an upload, backoff growth and cap (fake timers), lost response, duplicate requests, 4xx failure and retry, restart after a kill, one sync at a time, both conflict winners, pull vs a queued edit, stale pulls, remote creates, the 10:01–10:04 scenario, keyset pagination, idempotent device import.
- **Health + lifecycle (6):** dialects normalize to the same values, permission/unavailable handling, idempotent re-import, partial and failed imports, device data never enters the outbox, foreground / reconnect triggers.
- **UI (11):** weight input validation, form behavior, `StateView`.

Not covered by automated tests: screens wired to the real services, the op-sqlite adapter, native NetInfo/AppState, chart rendering.

## Trade-offs

- Correctness and testability of the data layer over UI polish and navigation features.
- Local-only device data (simple, no cross-device dedupe) over a complete multi-device story.
- LWW with client timestamps and no version numbers (simple, explainable) over server versions/HLC, which would detect concurrent edits instead of silently picking one.
- One outbox row per record (latest snapshot) over a full log of operations: simpler, but the server never sees intermediate edits.
- UTC days for bucketing (deterministic, testable) over local-time days; a user near midnight in a non-UTC zone may see a measurement on an adjacent day.
- Hand-rolled chart and no navigation library over richer UX, to stay within the time box and avoid extra native dependencies.

## Known limitations

- Mock server state is in memory: it resets on every app launch, so sync after a restart re-creates records on an empty server. The mock health provider's permission is also in memory (the dashboard shows "unavailable" after relaunch even though imported data persists).
- iOS simulator only; Android and real devices untested.
- Goals are hard-coded (weight 70 kg, steps 10,000/day); weight "latest" means the latest day in the selected window.
- Pull is not paginated; the date field is text (`YYYY-MM-DD`), not a picker.
- `better-sqlite3` is a dev dependency used only by tests.
- Several flows were not exercised by hand (see Status); `npm run lint` reports warnings (style rules such as `no-void`).

## What I would improve with more time

1. Persist the manifest patch; verify on Android; run a real HealthKit adapter behind the existing interface.
2. Measure: seed 3+ years, profile import, dashboard query and list scrolling; add rollup tables and batch the importer.
3. Server-assigned versions / HLC; pagination for pull; proper auth and multi-device flow.
4. OS background sync (BGTaskScheduler / WorkManager) and notifications for failed syncs.
5. Navigation library; chart interaction (tooltips, zoom); goal editing; accessibility pass.
6. Integration tests for screens with the real services, and an end-to-end test (Detox/Maestro) for the offline flow.

## Assumptions

- A single signed-in user; no authentication in scope.
- Weight is the manually entered metric; steps/sleep/water come from the provider.
- A backend exists that supports idempotency keys, keeps the copy with the latest `updatedAt`, and offers a change cursor (the mock implements exactly that).

## AI usage

Built with Claude Code (Claude Sonnet 5.5). Full detail in [docs/ai-log.md](docs/ai-log.md). Summary:

- **Used for:** planning, almost all source and test code, build/tooling debugging, and drafting this documentation, under the author's direction (the author approved the plan and chose op-sqlite and iOS-only verification).
- **Significant AI-originated design choices:** outbox with in-transaction writes, idempotency keys, conflict policy, device-data-stays-local, hand-rolled chart, dropping React Navigation.
- **AI mistakes found and corrected during the session:** ran `pod install` on what was then an SPM project (reverted; the project was later moved to CocoaPods deliberately, on its own branch), picked a dependency that didn't build (dropped), left placeholder code in two drafts (removed on review), shipped a banner bug that only running the app revealed (fixed).
- **Simplification pass:** after a first, more elaborate version (version numbers, 409 conflict handling, op-merging rules, an in-flight state, zustand), the author asked for something easier to explain. The sync design was cut down to the model above; see the log for what was removed.
- **Author-directed changes after the first version:** the author ran the app, questioned what they saw, and decided the outcomes: overridden device rows are now dimmed and labelled in the history list (manual-beats-device was only applied to the daily numbers), the iOS project was moved back to CocoaPods so setup is just `pod install` and `npm start`, the dev panel's network toggles were reduced (random "lose 30% of responses" removed; 503 now always fails and recovers when switched off), a first-run note was added.

- **Validation performed:** 53 passing tests, clean typecheck, lint with 0 errors, and manual simulator runs of import, offline add (pending tag), going back online, edit, delete, validation, kill/relaunch, and the offline, slow-response, duplicate-request and 503 toggles. Not hand-tested: lost responses (unit test only), a fresh clone, 3-year scroll smoothness, Android.
- **Author's own review, changes and rejections:** to be completed by the author in `docs/ai-log.md` before submission. This README does not claim any review that has not happened.
