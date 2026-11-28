# QA Studio — Progress

## Current status

- **Phase 5 (Data and execution): done**, except reusing a signed-in state between tests (see Known gaps). Built without a separate proposal. The decisions are listed below for review.
- **Next:** Phase 6.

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
- **Auto-start a manual run:** set `VITE_QASTUDIO_AUTO_MANUAL=<testId>` (together with `VITE_QASTUDIO_AUTO_FOCUS`).
- **Auto-run a project:** set `VITE_QASTUDIO_AUTO_RUN=demo` (or a project path) and the app opens it and runs every test once.
- **Overrides:** `QASTUDIO_NODE` (path to the Node binary) and `QASTUDIO_SIDECAR_ENTRY` (path to the sidecar entry file).

## Decisions made (Phase 1, approved 2026-11-27)

1. **Protocol source of truth:** TypeBox in `packages/protocol` → `schema/v1.json` → Rust types via `typify` (`import_types!`). A test checks the Rust method table against the schema.
2. **Frame path:** sidecar → Rust → UI over a Tauri `Channel` carrying raw bytes, with credit-based flow control. The UI never talks to the sidecar directly.
3. **Headless by default.** `OpenRequest.headed` exists, but there's no UI toggle yet.
4. **Monorepo:** pnpm workspaces plus a Cargo workspace (`qa-protocol`, `qa-core`, `qa-studio`).
5. **TypeScript is pinned to 6.0.x.** typescript-eslint doesn't support TS 7 (the native compiler) yet.
6. **UI ↔ Rust commands are typed with tauri-specta** (`2.0.0-rc.29`). The raw frame channel (`preview_subscribe`) sits outside specta and is hand-wired in `src/ipc/frames.ts`.

## Decisions made in Phase 5

1. **Variables are resolved in Rust, per step, just before it runs.** The sidecar never sees `{{…}}`, so the same resolution serves automated, debug and manual runs, and values captured by `setVariable` reach later steps.
2. **Layer order:** this machine → project → environment (+ secrets) → test → data row → captured. Global ("this machine") variables live in the app's config folder (`variables.json`), never in a project.
3. **Secrets go in the OS keychain** (`keyring` crate). Only their names are in `qastudio.yaml`. The UI can set or clear a value but never reads it back. Values are masked as `••••••` in labels, results and logs.
4. **Environments live in `qastudio.yaml`**, so the team shares them. An environment's `baseUrl` replaces the project's for runs.
5. **Data-driven tests run once per row, each row a separate result** titled `<title> [#N col=value]`. Sources: inline rows, CSV, XLSX (first sheet), JSON, and files must be inside the project.
6. **Sub-flows (`runTest`) are inlined when the run starts**, not called at run time. Step ids become `<caller>.<id>`, so results stay flat and the debugger works on them like any other step. There's a depth limit of 5, and cycles are rejected.
7. **Parallel runs and background runs are headless.** The preview shows a single page, so `workers > 1` or "background" uses `HeadlessProvider` (one browser per worker). Debug runs are always one worker in the preview.
8. **Retries create new attempt rows.** Earlier attempts stay visible in history, and run counts use each test's last attempt.
9. **The debugger is a run mode, not a separate engine.** Breakpoints are per session (not written to files). Pause-on-failure is on for debug runs, and "retry" can use the editor's unsaved version of the step.
10. **Firefox and WebKit use preview mode:** a screenshot-based screencast (~6 fps) and Playwright input instead of CDP. Network throttling is Chromium-only. Firefox ignores mobile emulation.
11. **Changing device or emulation reopens the preview**, because they are browser-context options.
12. **Spec export** inlines sub-flows and file data, turns rows into a `for` loop, and reads environment values and secrets from `process.env`.

## Done (Phase 5)

- **Protocol 1.4:**
  - Firefox and WebKit, `session.create.emulation` (device, locale, timezone, geolocation, colour scheme, throttling), `system.devices`.
  - Test model: `setVariable`, `runTest`, `options.variable`, test `variables` and `data`. Manifest: `variables` and `environments`.
- **Core:**
  - `vars` (layers, generators, `\{{` escape, masking), `data` (CSV / XLSX / JSON / inline), `flows` (sub-flow expansion), `secrets` (keychain).
  - `RunTest::prepare`; runner rewrite with a worker pool, retries, per-step variables, captured values, secret masking, and the debugger (pause, resume, step, skip, retry with an edited step, live breakpoint updates, start at a step).
  - `Project::save_manifest`.
- **Sidecar:** Firefox and WebKit launch; preview-mode screencast and input; emulation and throttling; `setVariable`.
- **Desktop app:**
  - **Top bar:** environment selector and a Variables button; all five browsers; a device selector (viewport presets plus Playwright's phones, tablets and desktops); an emulation popover; a run-options popover (workers, retries, background); working Pause and Step.
  - **Variables dialog:** project, this-machine and per-environment variables; environment base URL; secrets set or cleared in the keychain; the list of generators.
  - **Editor:** a breakpoint dot on each step, a Debug button, "Run from here" per step, test variables and data source (file with Browse, or inline rows), and form fields for `setVariable`, `runTest` and `evaluate` → variable.
  - **Run view:** a paused bar (Resume / Step / Skip / Retry step / Stop) that stays visible while editing the test, and an "attempt N" badge.
- **Codegen:** `{{vars}}` as template literals, generators, `setVariable`, `evaluate` → variable, one test per data row.
- **Sample project:** `TC-0010` is a data-driven, variable-using login test (2 rows).
- **Tests:**
  - Rust core: 32 unit tests, plus 4 runner e2e tests (whole sample with 3 workers; stop; variables, data rows and retries against a flaky page; debugger breakpoints, step and retry).
  - Sidecar: 48 tests, including Firefox and WebKit preview mode and emulation.
  - Codegen: 30 tests, including running the exported sample spec (now with the data-driven test) with Playwright Test.
  - UI: 33 tests.

## Verified manually (Phase 5)

- `pnpm dev` with the sample project: the top bar shows the environment selector, Variables button, browser and device selectors, and the emulation, run-options, Pause and Step buttons. The editor shows the Debug button and the "variables, data" details section.
- A run of the `auth` folder from the desktop UI ran TC-0010 once per data row, in the live preview, and both rows passed. That covers `{{variables}}`, the row columns, `setVariable` and an assertion using the captured value. Results were checked in the project database.
- **Caught and fixed by hand:** two store selectors returned a new `[]` on every call, which crashed the top bar with an update loop.
- **Not checked by hand** (I can't click in the app): the Variables dialog and keychain writes, the device and emulation popovers, breakpoints, the paused bar, and Firefox/WebKit in the preview. Their engine side is covered by the runner e2e debugger test and the sidecar browser and emulation tests.

## Decisions made in Phase 4

1. **Folder order lives in `_folder.yaml`** (`order: [names]`), so a reorder touches one small file. Folders and tests sort together within a folder; anything not listed follows by name.
2. **Archiving** is `archived: true` in the test file. Archived tests are hidden unless the filter asks for them, and runs skip them.
3. **Custom fields** are declared in `qastudio.yaml` (`text`, `number`, `boolean`, `select`) and stored per test under `custom:`. Whole numbers are written without `.0`, and keys are sorted.
4. **Requirement coverage** combines the ids that tests reference with an optional `requirements:` catalogue in the manifest, so uncovered requirements show up. Its status comes from runs in the current session (history-based coverage is part of Phase 8 reporting).
5. **Version history uses Git** when the project is in a repository (it follows renames); otherwise it's disabled.
6. **Manual runs reuse the run tables** (`kind = manual`, migration 0002). Verdicts are passed / failed / blocked / skipped. Unjudged steps count as skipped when the run finishes. A blocked test makes the run count as failed.
7. **Spreadsheet import matches existing ids** and updates metadata; steps are replaced only for manual tests. New rows become manual tests. Export uses one row per step.
8. **"Open demo project" works on a copy in the app's data folder** (decided after a test created in the app landed in the repo; see below).
9. **Protocol 1.3** (additive).

## Done (Phase 4)

- **Test tree:**
  - Folders, including empty ones, shown in `_folder.yaml` order.
  - Drag tests onto a folder to move them; drag within a folder to reorder; drop on empty space to move to `tests/`.
  - Menus on tests (run, run manually, clone, archive, history, move) and on folders (new test, new sub-folder, rename, delete if empty, export).
  - ⌘/Ctrl-click and Shift-click selection.
  - Filters: priority, type, last result, tags, owner, show archived. Search also matches requirements and owners.
- **Bulk edit** of a selection: priority, type, add/remove tags, owner, move, archive/unarchive, and export to Excel, CSV or Playwright.
- **Editor:** owner, archived, custom fields, a "Run manually" button, and Git history with a side-by-side Monaco diff between any two versions or the working copy.
- **Coverage tab:** requirements with no tests, not run, passing or failing, and the linked tests (click to open).
- **Manual and hybrid runner:**
  - Pass / Fail / Blocked / Skip per step, with actual result and notes.
  - "Run step" and "Run until next manual step" for automated steps.
  - Screenshot (captured from the preview, then annotated) or attach a file, per step or for the whole test.
  - Results appear in Runs history.
- **Screenshot annotation:** arrow, box, text and blur (pixelate), five colours, undo. Saved as a PNG into the project's artifacts. Also available from a camera button on the preview's status bar.
- **CSV and Excel:** import and export with tolerant headers.
- **Sample project** now includes a hybrid test (TC-0009), custom fields, a requirement catalogue (one requirement uncovered on purpose) and a folder order.
- **Tests:**
  - Rust: 39, including management, spreadsheets (CSV and XLSX round trips, other tools' headers), the manual session and Git history.
  - Sidecar: 42. Codegen: 23. UI: 32, including tree order and filters, coverage, and annotation geometry.

## Verified manually (Phase 4)

- In the app: the tree in folder order with hybrid/manual labels and the filter button.
- The Coverage tab: 3 of 4 requirements covered, with REQ-EXPORT-1 flagged as having no tests.
- A manual run of the hybrid test: the preview opened automatically, step cards showed automated vs manual steps, and the header showed progress and the Finish/Abandon controls.
- **Not checked by hand** (I can't click in the app): drag-and-drop, the menus, the filter popover, bulk edit, the annotator canvas, giving verdicts, the history diff, and the spreadsheet dialogs. The core logic is covered by Rust and UI unit tests.
- **Found during this check:** someone had created a test "Uuu" (`tests/auth/uuu.test.yaml`, TC-0008) in the app. It landed in the repo's sample project and clashed with the new hybrid test's id. I left the file in place, moved the hybrid test to TC-0009, made "Open demo project" use a copy in the app's data folder, and made the sample-based tests read only files tracked by Git.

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

## Known gaps (Phase 4)

- **PDF export of test cases** moves to the Phase 8 report engine.
- **Coverage only reflects the current session.** Coverage over run history comes with Phase 8 dashboards.
- **Tree filters on "last result" also only use the current session.**
- **"Move to…" takes a typed folder path.** A folder-picker dialog would be nicer.
- **No undo** for bulk edits or moves. Files are under Git, and these operations always rescan and refresh.

## Known gaps (Phase 5)

- **Signed-in state reuse is not done.** Saving a test's `storageState` and starting other tests from it (`SessionSpec.reuse` is plumbed through but unused) is carried into Phase 6.
- **No conditionals or loops** in tests beyond data rows.
- **Tabs, frames, dialogs, uploads and drag-and-drop** are still not modelled as step actions.
- **Saving variables or environments rewrites `qastudio.yaml` without its comments.**
- **Renaming an environment loses its secrets.** They're keyed by environment name, so they have to be set again; the app logs a warning.
- **Spec import doesn't turn template literals or row loops back into variables and data.**
- **`playwright` (raw code) steps** get `{{…}}` substituted at run time, but on export the raw code is copied as is.
- **Parallel runs don't show in the preview.** They show live in the Steps tab only.
