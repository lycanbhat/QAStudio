# QA Studio — Progress

## Current status

- **Phase 3 (Authoring): done.** Built without a separate proposal, at the user's request. The decisions are listed below for review.
- **Next:** Phase 4 (Test management and manual testing).

## How to run

```sh
pnpm install
pnpm --filter @qastudio/sidecar install-browsers   # first time: Playwright Chromium
pnpm dev                 # demo site on :4400 + desktop app
pnpm test                # TS unit + sidecar e2e (real Chromium)
pnpm test:rust           # Rust unit + supervisor integration (real sidecar)
pnpm clippy && pnpm lint && pnpm typecheck
```

- **Auto-open a URL:** set `VITE_QASTUDIO_AUTO_OPEN=<url>` and the app opens it as soon as the engine is ready. Used for smoke tests.
- **Auto-focus a test:** set `VITE_QASTUDIO_AUTO_FOCUS=<testId>[:<stepIndex>][:code]` to open a test in the editor, optionally with a step expanded or on the Code tab.
- **Auto-run a project:** set `VITE_QASTUDIO_AUTO_RUN=demo` (or a project path) and the app opens it and runs every test once.
- **Overrides:** `QASTUDIO_NODE` (path to the Node binary) and `QASTUDIO_SIDECAR_ENTRY` (path to the sidecar entry file).

## Decisions made (Phase 1, approved 2026-11-27)

1. **Protocol source of truth:** TypeBox in `packages/protocol` → `schema/v1.json` → Rust types via `typify` (`import_types!`). A test checks the Rust method table against the schema.
2. **Frame path:** sidecar → Rust → UI over a Tauri `Channel` carrying raw bytes, with credit-based flow control. The UI never talks to the sidecar directly.
3. **Headless by default.** `OpenRequest.headed` exists, but there's no UI toggle yet.
4. **Monorepo:** pnpm workspaces plus a Cargo workspace (`qa-protocol`, `qa-core`, `qa-studio`).
5. **TypeScript is pinned to 6.0.x.** typescript-eslint doesn't support TS 7 (the native compiler) yet.
6. **UI ↔ Rust commands are typed with tauri-specta** (`2.0.0-rc.29`). The raw frame channel (`preview_subscribe`) sits outside specta and is hand-wired in `src/ipc/frames.ts`.

## Decisions made in Phase 3

1. **Locator suggestions come from an in-page generator and are verified with Playwright.** The verified ones are marked with a "1 match" badge. Order: testId > role+name > label > placeholder > alt > text > title > css > xpath.
2. **The recorder works from DOM events in the page**, not from our input forwarding. That means it also captures keyboard-driven changes, and it filters out non-user clicks.
3. **New `playwright` step action** runs raw Playwright code. It's the import fallback for code that can't be mapped to steps.
4. **Saving re-serialises YAML in a fixed key order and drops comments.** Saves are refused if the file changed on disk (revision hash) and are written atomically. `updatedBy`/`updatedAt` are stamped.
5. **Switching tests auto-saves a valid draft** (files are under Git); an invalid draft blocks the switch. **Run also saves first,** so it always runs what is on screen.
6. **New test ids** are the next free `TC-NNNN`, with file names slugged from the title.
7. **Protocol 1.2** (additive).

## Done (Phase 3)

- **Recorder:**
  - Records clicks, double- and right-clicks, typing (coalesced into one fill), selects, checkboxes, radios and special keys.
  - Records navigation started from the app.
  - Recorded steps get fallback locators.
  - Starting a recording opens the preview and adds a starting navigate step to an empty test; if no test is focused, it creates a new one.
- **Element picker:**
  - Hover highlight with the best locator, then click for ranked, validated suggestions.
  - "Pick" on a target, assertion or fallback field, and "Add from page" with quick actions (click, fill, check, assert visible/text/value, hover…).
- **Visual step editor:**
  - Add, edit, duplicate, delete, enable/disable and drag-reorder steps.
  - Action-aware fields, an assertion section, options, and test metadata.
  - Structured locator editor with a live match count and match boxes in the preview.
  - Save (⌘S) and Revert, with validation.
- **Code tab (Monaco):** editable YAML that stays in sync with the form, plus a read-only generated Playwright view.
- **Export and import:**
  - Export `.spec.ts` for the focused test or the selection.
  - Import a `.spec.ts` into new test files (tagged `imported`), with warnings in the log.
  - New tests can be created from the tree.
- **Tests:**
  - Sidecar: 41 tests, including the picker on real pages, recording and replaying a login in a fresh session, and the import round trip.
  - Codegen: 23 tests, including running the exported demo project under real Playwright Test.
  - Rust: 28 tests.
  - UI: 28 tests.

## Verified manually (Phase 3)

- In the app: the tree's new New/Import/Export buttons and the enabled Record button.
- The editor with title, id, path, Save/Revert/.spec.ts, steps and the add-step bar.
- The step form with a structured target.
- The Code tab with Monaco highlighting YAML in reading order.
- **Found and fixed during this check:** Monaco worker imports that only resolved in production builds.
- **Not checked by hand** (I can't click in the app): picking in the preview, recording through the UI, drag-reorder, saving through the UI, and the export/import dialogs. The underlying engine and helpers are covered by end-to-end and unit tests.

## Decisions made in Phase 2 (reversible, but they shape later phases)

1. **Test files are YAML,** one test per `*.test.yaml` under `tests/`. Folders are suites, then folders. Unknown keys are rejected.
2. **Locators are structured** (`{ by: role, role, name }`, etc.) and mirror Playwright's `getBy*` calls, so the Phase 3 `.spec.ts` export can generate clean code. Self-healing `fallbacks` sit on the step.
3. **Steps have a flat shape** (`action`, `target`, `value`, `assert`, `options`, …) so they map one-to-one onto the Phase 3 visual editor form.
4. **Rust orchestrates step by step** (`step.execute` per step), not "send the whole test to the sidecar". This is what makes stop, breakpoints, run-from-step and retries possible later.
5. **Run history lives per project** in `.qastudio/qastudio.db` (SQLite) and is git-ignored. Tables: `runs`, `test_results`, `step_results`. Timestamps are milliseconds since the epoch. `created_by` comes from the OS user.
6. **Each test gets a fresh browser context.** The last test's page stays in the preview after a run.
7. **A failing step is a successful RPC call** with `status: failed`. RPC errors mean infrastructure problems, and the test is then marked `error`, not `failed`.
8. **Assertions use our own retry loop** (100 ms polling) rather than `@playwright/test` `expect`, to get structured `expected`/`actual` values for the step log and future bug reports.
9. **Protocol bumped to 1.1** (additive).

## Done (Phase 2)

- **Test model** in TypeBox, with Rust types generated from it: TestCase, Step, Locator (a tagged union), Assertion, StepOptions, ProjectManifest, StepResult. Documented in `docs/TEST_FORMAT.md`.
- **Sidecar executor:**
  - 21 actions and 20 retrying assertions.
  - Self-healing fallback locators (reported as `healedWith`).
  - Errors classified as `notFound`, `ambiguous`, `timeout`, `assertion`, `navigation`, `script` or `invalidStep`.
  - Target highlighted before acting.
  - Screenshots on failure, always, or per step.
- **Bug fix:** Chrome stops sending screencast frames after a viewport change, so the screencast is now restarted after `setViewport`. Phase 1 only passed this by luck.
- **qa-core:**
  - Project loader: broken and duplicate-id files are shown with an error, and `.qastudio/` is git-ignored automatically.
  - SQLite store with migrations; runs left `running` by a crash become `interrupted`.
  - Runner with live events, stop, per-test artifacts, and readable step labels (passwords masked).
- **Desktop app:**
  - Project tree: suites and folders, search, multi-select, per-test status from the latest run.
  - Open-project dialog, "Open demo project", and the last project restored on start.
  - Run and Stop buttons, and ⌘/Ctrl+Enter to run.
  - Live Steps tab: status, duration, failure details with expected/actual, screenshot thumbnail and viewer, "healed" badge.
  - Runs history tab.
  - Overlay highlight box with an action label (blue while active, then green or red).
  - Input paused during runs.
- **Demo app:** login, dashboard, form, table, and a modal with slow content. **Sample project** `examples/demo-project`: 7 tests, one of which fails on purpose and one of which is manual.
- **Tests:**
  - Sidecar: 32 tests, including 12 executor end-to-end tests.
  - Rust: 26 tests, including running the whole sample project end to end and stopping a run.
  - UI: 20 tests.

## Verified manually (Phase 2)

- `VITE_QASTUDIO_AUTO_RUN=demo pnpm dev`: the app opened the sample project and ran all 7 tests live in the preview: 5 passed, 1 failed (on purpose), 1 skipped (manual), in 14.7 s.
- During the run: tree statuses updated, the Steps tab streamed results, the highlight box and action chip were drawn on the preview, a screenshot thumbnail appeared, and the "input paused" badge showed.
- **Not checked by hand** (I can't click in the app): the Runs tab, opening a past run, the screenshot viewer dialog, the folder picker, and the Stop button. Their logic is covered by unit and end-to-end tests.

## Done (Phase 1)

- **Protocol v1.0:**
  - Requests: system hello/ping/shutdown, browser launch/close, session create/close, page navigate/reload/back/forward/setViewport, screencast start/stop.
  - Input notifications: mouse, key, insertText.
  - Events: navigated, loadState, crashed, closed, browser disconnected, log.
  - Binary frame format and error codes. Documented in `docs/PROTOCOL.md`.
- **Sidecar** (Node 24 running TypeScript directly, Playwright 1.65):
  - Token-authenticated, single-client WebSocket JSON-RPC server.
  - TypeBox validation of all incoming params.
  - CDP screencast with backpressure.
  - Input: CDP mouse and Playwright keyboard, coalesced and in order.
  - Exits when stdin closes.
- **qa-core:**
  - Supervisor: spawn, ready handshake, hello, ping health checks, backoff restart, give-up window, manual restart, graceful shutdown.
  - Typed RPC client.
  - Latest-wins frame channel and credit-based pump.
- **Desktop app:**
  - Three-panel resizable layout. The top bar has environment (placeholder), browser, viewport presets, the disabled Run/Pause/Step/Stop/Record buttons, and engine status with restart.
  - The URL bar has back, forward and reload.
  - Live preview: worker plus OffscreenCanvas rendering, letterboxing, and resolution matched to the panel.
  - Input forwarding: mouse, multi-click, right-click, drag, wheel, keyboard, IME, paste, and releasing held keys on blur.
  - Click-ripple overlay (exercises the page → panel mapping).
  - Engine log tab and placeholder tabs.
  - Light/dark theme follows the OS.
- **Demo app:** an input playground and a second page (`demo-app/`).
- **Tests:**
  - Rust: 19 tests, including real-sidecar crash recovery after `kill -9`.
  - Sidecar: 20 tests, including e2e clicks, keys, Unicode, select-all, wheel, history and viewport against real Chromium.
  - UI: 14 tests (geometry, input mapping, URL normalisation).
- **Docs:** `docs/ARCHITECTURE.md`, `docs/PROTOCOL.md`.

## Verified manually

- `pnpm dev` launches the app; the engine goes Ready in about 1 s.
- Auto-opening the demo app renders the live page in the preview at full 1280×720 frame resolution. The title and URL update from navigation events, and sidecar log lines show in the Engine log tab.
- Quitting the app leaves no orphaned sidecar or Chromium processes.
- **Not verified end to end:** clicking and typing _through the desktop UI_. macOS denied synthetic input to the automation (no accessibility permission). The sidecar half of the path is covered by e2e tests and the UI mapping by unit tests. A screenshot showed the demo counter at 1 after a click I didn't send, which is consistent with forwarding working.

## Known gaps / follow-ups

- **No automated UI-level e2e test.** Tauri WebDriver isn't supported on macOS. Revisit with Linux/Windows CI, or a test-only IPC hook.
- **Popups and new tabs** are logged but not previewed. Tab switching comes in Phase 5.
- **Sidecar paths are dev-only:** the app uses `node` from PATH and the repo's sidecar path. Phase 9 bundles both.
- **The sidecar's stderr goes only to the app's stdout log at debug level.** The UI gets its `log` notifications instead. Startup failures appear in the engine status message (last 5 stderr lines).
- **"fps" counts painted frames,** so it reads 0 on a static page. Chrome only sends frames on change. Could relabel this as "frames/s" or "idle".
- **No app log file or "copy diagnostics" yet.** That's in the App-level backlog.

## Known gaps (Phase 2)

- **Not implemented yet:** upload, drag & drop, tab/frame switching, dialogs, API calls, sub-flows, conditionals and loops (Phases 3, 5 and 7). Variables (`{{var}}`) come in Phase 5.
- **Highlights are main-frame only.** No iframe support yet.
- **Stopping mid-step lets the sidecar finish that step in the background.** That's harmless, because the next test closes the session.
- **No retention policy for artifacts or run history yet.**
- **`fps` counts painted frames,** so it reads 0 on a static page.

## Known gaps (Phase 3)

- **Native `<select>` popups aren't drawn in the headless screencast.** Selects can be changed with the keyboard, or by setting the step value. A custom overlay picker is a follow-up.
- **Reusable step groups ("components") aren't built yet.** They'll come with the "run another test" sub-flow action in Phase 5.
- **The code view is read-only for Playwright.** Editing Playwright code and converting it back works through Import.
- **The bundle includes the full Monaco** (several MB of workers). It's fine for a desktop app; trimming it is part of Phase 9.

## Next: Phase 4 (Test management and manual testing)

Suites, folders and tags management (drag to reorder, bulk edit, clone, archive), custom fields, the manual execution flow (pass/fail/blocked per step with notes and screenshots), screenshot annotation, and CSV/Excel import/export.
