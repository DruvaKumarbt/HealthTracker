# AI usage log

This file is the source for the "AI usage" section of the README. Facts below come from the work session. The **Author review** section at the end is deliberately left for the author to complete: it must describe what you personally read, changed, rejected and verified, and no one else can write that truthfully.

## Tool
Claude Code (Claude Sonnet 5.5) in the Claude desktop app, working in this repository with the author directing scope.

## What AI did
| Area | AI contribution |
|---|---|
| Planning | Read the assignment PDF and proposed the scope split (implement / partial / design-only), layering, and build order. The author approved the plan and chose op-sqlite and iOS-simulator-only verification. |
| Domain | Wrote `src/domain/*` (types, normalization, conflict rules, aggregation, goals) and its tests. |
| Data/sync | Wrote the SQLite schema, repositories, outbox, mock API, `SyncEngine`, lifecycle binding, and tests. Later rewrote the outbox, engine and mock server in a simpler form at the author's request (see below). |
| Health integration | Wrote the provider interface, three-dialect mock provider, importer, and tests. |
| UI | Wrote the tab shell, dashboard, weight screens, dev panel, chart, shared components, and UI tests. |
| Tooling | Installed dependencies, set up Jest (NetInfo mock, in-memory SQLite via better-sqlite3), debugged the iOS build (SPM, later switched to CocoaPods), ran the app in the simulator. |
| Docs | Drafted this README, the diagram and this log. |

## Significant AI suggestions (architectural)
- Outbox in the same transaction as the row write; one outbox row per record (latest snapshot).
- Idempotency key per upload and server-side dedupe, so a retry or crash can never apply a change twice.
- Conflict policy: manual beats device for display; last-write-wins on `updatedAt` between copies of one record.
- Device samples stay local (not synced) because each device can re-read its provider.
- Hand-rolled SVG chart instead of a charting library; JS-only tab switcher instead of React Navigation.

## Simplification pass (author-requested)
After the first working version the author found the design too complicated to explain and asked for a simpler one, keeping the assignment's requirements. The AI proposed three levels (docs only, moderate cut, aggressive cut); the author chose the moderate cut. Removed:
- Version numbers, `base_version`, `server_version` and the 409 conflict path with rebasing. Conflicts are now plain last-write-wins on `updatedAt`.
- Outbox merging rules (create+update, update+delete) and the per-entity ordering query. The outbox is one row per record that a newer edit replaces.
- The `sending` state and its startup recovery, plus per-op `attempts` / `next_attempt_at`. A kill mid-upload just leaves the row queued; the server's `opId` dedupe makes the resend safe. Backoff is now one counter in the engine.
- The pull "generation" guard (the `updatedAt` rule already makes stale pulls harmless), the zustand store (replaced by `useSyncExternalStore`), and the unused `date-fns` dependency.

Trade-off accepted: the server can no longer detect that two edits were made without seeing each other, and it never sees intermediate edits. Both are documented in the README. Source went from about 2,500 to about 2,190 lines; the larger gain is fewer concepts to explain. Tests were rewritten for the new model (52 became 51).

## Mistakes made by the AI during the session (found and corrected)
1. **Wrong build tool.** Ran `pod install` and "repaired" the Podfile, but this project uses React Native 0.88's Swift Package Manager setup where the Podfile is intentionally stripped. The change polluted `project.pbxproj`. Reverted from git and removed the generated Pods artifacts; the correct flow is `npx react-native spm scaffold` / `update`.
   *Update:* the project was later moved to plain CocoaPods deliberately (`spm deinit`, stock Podfile from a fresh 0.88.1 template, `pod install`), built and run in the simulator, so the Podfile is no longer stripped.
2. **Dependency that did not build.** `react-native-screens` failed to compile under SPM, so React Navigation was dropped.
3. **Placeholder code left in first drafts.** Two files contained nonsense stubs (`importerConnect`, `servicesRef`/`useServicesRepo`) written mid-edit. Caught on review of the code and rewritten before running.
4. **UX bug found only by running the app.** Toggling "Device offline" did not update the banner until something else triggered a sync. Fixed by triggering the engine on toggle.
5. **Test harness gaps.** Helper files were picked up as test suites, NetInfo needed a Jest mock, and the Testing Library version needed async `render`/`fireEvent`.

## What was verified by running things
- `npm test`: 51 tests (domain 14, sync/offline/conflict 20, health + lifecycle 6, UI 11), all passing, after the simplification pass.
- `npx tsc --noEmit`: clean.
- iOS simulator (iPhone 17), first version: import via mock provider; add weight while "offline" (banner + pending tag); validation error; kill and relaunch with a pending change, which synced on startup.
- iOS simulator, after the simplification pass (fresh install, since the schema changed): empty state, add 72.8 (Pending sync, then synced), edit to 72.6 (synced), delete (row disappeared, delete synced).

## Not verified (be honest in review)
The failure-injection toggles in the dev panel (offline, slow and duplicates were tapped through by hand later; 503 was changed from a random 30% to always-fail so it is visible; lost response has no toggle and is covered by an automated test only), the offline toggle after the rewrite, importing health data after the rewrite, the 3-year data load and scroll smoothness, Android, a real device. The "Device offline" switch did not respond to simulator taps during the session, so the online/offline switch-back was not exercised by hand.

## Author review (complete before submitting)
- [ ] Files/sections I read line by line:
- [ ] Things I changed, and why:
- [ ] AI suggestions I rejected, and why:
- [ ] Things I verified myself (and how):
- [ ] Design decisions I can defend in an interview (conflict policy, outbox, device data not synced, etc.):
