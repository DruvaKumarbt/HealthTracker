# AI usage log

This file is the source for the "AI usage" section of the README. Facts below come from the work session. The **Author review** section at the end is deliberately left for the author to complete: it must describe what you personally read, changed, rejected and verified, and no one else can write that truthfully.

## Tool
Claude Code (Claude Sonnet 5.5) in the Claude desktop app, working in this repository with the author directing scope.

## What AI did
| Area | AI contribution |
|---|---|
| Planning | Read the assignment PDF and proposed the scope split (implement / partial / design-only), layering, and build order. The author approved the plan and chose op-sqlite and iOS-simulator-only verification. |
| Domain | Wrote `src/domain/*` (types, normalization, conflict rules, aggregation, goals) and its tests. |
| Data/sync | Wrote the SQLite schema, repositories, outbox, mock API, `SyncEngine`, lifecycle binding, and tests. |
| Health integration | Wrote the provider interface, three-dialect mock provider, importer, and tests. |
| UI | Wrote the tab shell, dashboard, weight screens, dev panel, chart, shared components, and UI tests. |
| Tooling | Installed dependencies, set up Jest (NetInfo mock, in-memory SQLite via better-sqlite3), debugged the iOS SPM build, ran the app in the simulator. |
| Docs | Drafted this README, the diagram and this log. |

## Significant AI suggestions (architectural)
- Outbox in the same transaction as the row write; coalescing of pending ops; per-entity FIFO.
- Idempotency key per op, server-side dedupe, `sending → pending` crash recovery.
- Conflict policy: manual beats device; LWW on `updatedAt`; ties favour the local edit.
- Device samples stay local (not synced) because each device can re-read its provider.
- Hand-rolled SVG chart instead of a charting library; JS-only tab switcher instead of React Navigation.

## Mistakes made by the AI during the session (found and corrected)
1. **Wrong build tool.** Ran `pod install` and "repaired" the Podfile, but this project uses React Native 0.88's Swift Package Manager setup where the Podfile is intentionally stripped. The change polluted `project.pbxproj`. Reverted from git and removed the generated Pods artifacts; the correct flow is `npx react-native spm scaffold` / `update`.
2. **Dependency that did not build.** `react-native-screens` failed to compile under SPM, so React Navigation was dropped.
3. **Placeholder code left in first drafts.** Two files contained nonsense stubs (`importerConnect`, `servicesRef`/`useServicesRepo`) written mid-edit. Caught on review of the code and rewritten before running.
4. **UX bug found only by running the app.** Toggling "Device offline" did not update the banner until something else triggered a sync. Fixed by triggering the engine on toggle.
5. **Test harness gaps.** Helper files were picked up as test suites, NetInfo needed a Jest mock, and the Testing Library version needed async `render`/`fireEvent`.

## What was verified by running things
- `npm test`: 52 tests (domain 15, sync/offline/conflict 20, health + lifecycle 6, UI 11), all passing.
- `npx tsc --noEmit`: clean.
- iOS simulator (iPhone 17): import via mock provider; add weight while "offline" (banner + pending tag); validation error; kill and relaunch with a pending change, which synced on startup.

## Not verified (be honest in review)
Edit/delete through the UI, the failure-injection toggles (503, lost response, duplicates), the 3-year data load and scroll smoothness, Android, a real device. The "Device offline" switch did not respond to simulator taps during the session, so the online/offline switch-back was not exercised by hand.

## Author review (complete before submitting)
- [ ] Files/sections I read line by line:
- [ ] Things I changed, and why:
- [ ] AI suggestions I rejected, and why:
- [ ] Things I verified myself (and how):
- [ ] Design decisions I can defend in an interview (conflict policy, outbox, device data not synced, etc.):
