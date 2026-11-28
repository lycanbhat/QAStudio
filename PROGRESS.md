# QA Studio — Progress

## Current status

- **Phase 9 (Packaging & polish: cross-OS installers, first-run browser download, onboarding sample project, app settings & performance tuning): done.** All 9 build phases are implemented and verified.

- **Release 1.0.0:** Settings → About and a credit line under the test tree link to akshaybhat.online. The macOS (universal), Windows x64 and Linux x64 (.deb/.rpm/.AppImage) installers are built from a Mac (see `docs/RELEASING.md`). They are unsigned: signing needs an Apple Developer ID and a Windows code-signing certificate.

- **Open source (MIT) and Windows signing:** `LICENSE`, `CODE_SIGNING_POLICY.md`, and `.github/workflows/windows-release.yml`, which builds on a Windows runner and signs the app and installer through SignPath Foundation once the project is approved and its secrets are set (see `docs/RELEASING.md`).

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

## Decisions made in Phase 9

1. **Bundled resource resolution with dev fallback (`lib.rs`, `workspace.rs`):** `sidecar_config` and `node_binary` check `QASTUDIO_NODE` / `QASTUDIO_SIDECAR_ENTRY` overrides first, then bundled Tauri `resource_dir()` (`runtime/node`, `sidecar/src/index.ts` or `sidecar/index.mjs`), then dev repo paths. `demo_project_source` checks `resource_dir()/examples/demo-project` before falling back to `examples/demo-project`, copying into user data without touching repo files.
2. **First-run Playwright browser download (`browsers_check`, `browsers_install`):** inspects the user Playwright cache directory instantaneously and runs `playwright-core/cli.js install <browser>` on demand, streaming live progress lines via `BrowserInstallEvent`.
3. **App settings, theme, crash recovery & diagnostics (`stores/settings.ts`, `editor/store.ts`):** persists light/dark/system theme and autosave preferences in `localStorage`, mirrors dirty test drafts to `localStorage` (`qas-recovery:<testId>`) for crash recovery alongside 2.5s debounced autosave on valid edits, and provides one-click **Copy diagnostics** JSON in both the Engine Log tab and Settings modal.
4. **Performance tuning (`vite.config.ts`, `App.tsx`, `BottomPanel.tsx`):** code-splits `monaco-editor`, `lucide-react`, and vendor dependencies and lazy-loads `CodeView`, `DashboardView`, `Annotator`, `TraceViewer`, `VideoPlayerDialog`, and `SettingsDialog`, cutting the main entry JS bundle from ~5.04 MB (`1.32 MB` gzip) to `261.40 kB` (`68.42 kB` gzip).

## Done (Phase 9)

- **Installers & CI (`.github/workflows/release.yml`, `scripts/package-sidecar.ts`):** cross-platform release workflow building `qastudio` CLI binaries and Tauri installers across macOS, Windows, and Linux with clean staged `sidecar/` and `examples/demo-project/` resources.
- **Browser setup & onboarding (`PreviewPanel`, `SettingsDialog`):** first-run Chromium detection banner + live downloader, browser management panel (`chromium`, `firefox`, `webkit`), and Welcome onboarding screen with one-click "Open sample project" and folder picker.
- **App-level UX:** Light/Dark/System theme toggle, Keyboard Shortcuts reference (`⌘/Ctrl+,` opens Settings), crash-safe autosave + Restore/Discard recovery banner in `TestEditor`, and **Copy diagnostics** button in `LogView` and `SettingsDialog`.
- **Docs updated:** `docs/ARCHITECTURE.md`, `PROGRESS.md`.
- **Tests:**
  - Rust workspace: 60 passed (`qa-cli`: 1 unit + 1 `cli_e2e`; `qa-core`: 39 lib unit + 6 `runner_e2e` + 2 `sidecar_supervisor`; `qa-protocol`: 10; `qa-studio`: 1 `export_bindings`).
  - TypeScript packages: `@qastudio/protocol`: 3 (1 file); `@qastudio/codegen`: 37 (2 files); `@qastudio/desktop`: 36 (11 files, including `stores/settings.test.ts`); `@qastudio/sidecar`: 51 (8 files).
  - Verified `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, and `pnpm --filter @qastudio/desktop build:web`.

## Known gaps (Phase 9)

- **Live Tauri bundler (`tauri build`) across macOS/Windows/Linux targets** was not executed locally on all three OS runners; the cross-OS matrix is configured in `.github/workflows/release.yml` using `tauri-apps/tauri-action` and `scripts/package-sidecar.ts`.
- **Not clicked through interactively in the Tauri window:** visual verification of light/dark toggle, live Playwright Chromium download streaming, and onboarding welcome transitions (covered by Rust IPC bindings, `vite build`, and unit tests).

## Decisions made in Phase 8

1. **Test plans, notifications & tracker config live in `qastudio.yaml`** (`TestPlan`, `NotifyConfig`, `IssueTrackerConfig`, `TrackerKind`), while issue tracker API tokens live strictly in the OS keychain (`KeychainStore`, key `<project-hash>:_integrations:<secretName>`, or `QASTUDIO_SECRET_<NAME>` env override in CI) and never touch plain-text project files.
2. **Pure-Rust report exporters (`qa-core::reports`):** JUnit XML (`to_junit_xml`), standalone printable HTML with inline screenshot thumbnails (`to_html_report`), and multi-page PDF 1.4 (`to_pdf_report`) run cleanly in Rust with no Chromium or external binary dependency, powering both desktop Run History exports and CLI artifacts.
3. **Pluggable bug reporting (`qa-core::bugs`):** `BugTracker` async trait implements **Jira** (`/rest/api/3/issue` + multipart attachments), **GitHub Issues**, **Azure DevOps**, and **Linear**; failed steps auto-build a `BugDraft` with repro steps, expected vs actual, environment, browser, console logs, failed network requests, and artifact paths. Created issues persist in SQLite (`0005_phase8.sql` `linked_bugs` table).
4. **Zero-dependency cron scheduler (`qa-core::schedule`) & webhooks (`qa-core::notify`):** 5-field cron matching evaluates local wall-clock time every 30s while the desktop app is open to run enabled plans headless; completion triggers desktop notifications (`PlanNotificationEvent` + Web Notification API) and Slack / Microsoft Teams webhooks.
5. **Standalone CI binary (`crates/qa-cli`, `qastudio`):** runs saved plans, test IDs, or `all` against `HeadlessProvider`, emits JUnit XML / HTML / PDF reports, dispatches webhooks, and exits non-zero on failures.

## Done (Phase 8)

- **Protocol / Manifest (`packages/protocol`, `qa-protocol`):** added `TestPlan`, `NotifyConfig`, `TrackerKind`, and `IssueTrackerConfig` to `ProjectManifest` (147 schema definitions).
- **Core (`qa-core`):**
  - Migration `0005_phase8.sql` (`linked_bugs` table and analytics indexes).
  - `Store::analytics` (pass-rate trends, flaky test detection across flips/retries, slowest tests, tag coverage, requirement coverage) and `record_linked_bug` / `list_linked_bugs`.
  - `qa-core::reports` (`to_junit_xml`, `to_html_report`, `to_pdf_report`).
  - `qa-core::bugs` (`BugTracker`, `JiraTracker`, `GitHubTracker`, `AzureDevOpsTracker`, `LinearTracker`, `build_bug_draft`).
  - `qa-core::notify` (Slack + Teams webhook dispatch with `on_failure_only` filtering).
  - `qa-core::schedule` (5-field cron parser and matcher).
- **CLI (`crates/qa-cli`, binary `qastudio`):** `qastudio run <plan|test-id|all>` and `qastudio report <run-id>` supporting `--project`, `--env`, `--browser`, `--workers`, `--retries`, `--junit`, `--html`, and `--pdf`.
- **Desktop backend & UI:**
  - Specta commands `analytics_get`, `report_export`, `integrations_get`, `plans_save`, `notifications_save`, `tracker_save`, `plan_run`, `bug_draft_build`, `bug_report_submit`, `bugs_list`, plus 30s scheduler loop and `PlanNotificationEvent`.
  - **Dashboard tab (`DashboardView`):** pass-rate trends chart, flaky tests table, slowest tests, tag/requirement coverage, and linked bugs.
  - **Plans & Scheduler modal (`PlansDialog`):** create/edit/delete saved test plans, configure cron schedules, run plans on demand, and set Slack/Teams/desktop notifications.
  - **Bug reporting & Integrations (`BugReportDialog`, `StepsView`, `TopBar`):** one-click "Report bug" from failed steps, editable repro draft, Jira/GitHub/Azure DevOps/Linear configuration with Keychain tokens, and linked bug tracking.
  - **Run reports (`RunsView`):** export any historical run to HTML, PDF, or JUnit XML.
- **Docs updated:** `docs/TEST_FORMAT.md`, `docs/ARCHITECTURE.md`.
- **Tests:**
  - Rust workspace: 60 passed (`qa-cli`: 1 unit + 1 real-Chromium `cli_e2e`; `qa-core`: 39 lib unit including reports/bugs/notify/schedule/analytics + 6 `runner_e2e` + 2 `sidecar_supervisor`; `qa-protocol`: 10; `qa-studio`: 1 `export_bindings`).
  - TypeScript packages: `@qastudio/protocol`: 3; `@qastudio/codegen`: 37; `@qastudio/desktop`: 35; `@qastudio/sidecar`: 51.
  - Verified `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, and `pnpm --filter @qastudio/desktop build:web`.

## Known gaps (Phase 8)

- **Not checked by hand in the running desktop window or against live external SaaS instances:** Dashboard charts, Plans/Bug Report modals, OS desktop notification banners, and real Jira/GitHub/Slack/Teams cloud endpoints. Report exporters, Jira/GitHub HTTP request formatting, Slack/Teams webhooks, analytics SQL queries, cron matching, and `qastudio` CLI execution with real Chromium are covered by automated Rust and sidecar tests against local HTTP servers.
- **Scheduler runs only while QA Studio is open.** Unattended CI schedules should invoke `qastudio run <plan>` from cron/GitHub Actions/CI.
- **Azure DevOps and Linear adapters** are implemented on `BugTracker` matching their API contracts, while end-to-end local mock HTTP tests cover Jira (with attachments) and GitHub Issues.

## Decisions made in Phase 7

1. **Protocol 1.6** (additive): new requests `api.request`, `a11y.scan`, `perf.measure`, `perf.lighthouse`, `responsive.capture`; step actions `callApi`, `a11yScan`, `perfCheck`; assertions `screenshotMatch` (with `baseline`, `threshold`, `ignoreRegions`, `fullPage`), `apiStatus`, `apiBodyContains`, `apiJsonPath`; `StepContext.baselineDir`; `StepResult.visualBaselinePath` / `visualActualPath` / `visualDiffPath` / `visualDiffPercent`.
2. **Visual regression in Rust (`qa-core::visual`)**: `sidecar` captures element or page PNGs to `.qastudio/artifacts/...` (`visualActualPath`), and `qa-core::runner` runs `compare_png` against `<project>/baselines/<stem>.png` using the `png` crate with ignore regions, per-channel AA tolerance (`> 8`), threshold comparison, and dimmed-grayscale + magenta diff output (`0004_visual.sql`). When a baseline is missing or mismatched, `StepRecord` still stores `visualBaselinePath` and `visualActualPath` so one click in `VisualDiffDialog` copies actual -> baseline via `visual_approve` (validated inside `.qastudio/` -> `baselines/`).
3. **API chaining via `qa-core::runner`:** `callApi` uses Playwright's `page.context().request` inside test sessions (sharing session cookies) or an isolated `APIRequestContext` for ad-hoc `api.request` calls, supporting Bearer/Basic/API-key auth. `options.api.extract` parses JSON-path values (`$.a.b[0]`) from the response body into `Vars` so subsequent `callApi` URLs/headers/bodies/tokens substitute `{{var}}` automatically (plus `options.variable` captures the response body). Note that Playwright's `page.route()` mocks do not intercept `APIRequestContext` fetches.
4. **Accessibility (`axe-core`):** bundled `@qastudio/sidecar` dependency `axe-core` (`axe.min.js`) injected via `page.evaluate`, capturing bounding `Box` coordinates per violating node so clicking Highlight in `A11yView` draws the target overlay directly on the live preview.
5. **Performance & Lighthouse:** `perf.measure` captures `PerformanceNavigationTiming`, resource transfer totals, and `PerformanceObserver` Web Vitals (`LCP`, `CLS`, `INP`); `perf.lighthouse` optionally invokes a `lighthouse` binary on `PATH` and degrades gracefully (`available: false`) when absent instead of bundling Lighthouse.
6. **Responsive check (`responsive.capture`):** temporarily steps the preview session through selected presets/custom viewports, captures PNG data URLs, and restores the original viewport and CDP/preview screencast state.

## Done (Phase 7)

- **Protocol 1.6 & Core (`qa-core`, `qa-protocol`):** schema updates (`model.ts`, `schema.ts`, `v1.json`), migration `0004_visual.sql`, `qa-core::visual::compare_png`, `Project::baselines_dir()`, `runner` API JSON-path extraction + visual comparison, and shared Rust/TS labels.
- **Sidecar (`@qastudio/sidecar`):** `api.ts`, `a11y.ts` (using `axe-core`), `perf.ts`, `responsive.ts`, assertions (`apiStatus`, `apiBodyContains`, `apiJsonPath`, `screenshotMatch` capture), and executor handlers (`callApi`, `a11yScan`, `perfCheck`).
- **Codegen (`@qastudio/codegen`):** Playwright Spec export + label descriptions for `callApi` (with `extract` & `api*` assertions), `screenshotMatch` (`toHaveScreenshot`), `a11yScan`, and `perfCheck`.
- **Desktop backend & UI:**
  - Specta-typed IPC commands (`api_send`, `a11y_scan`, `perf_measure`, `perf_lighthouse`, `responsive_capture`, `visual_approve`) and `.qastudio/` + `baselines/` read scope in `artifact_read`.
  - **API tab (`ApiView`):** method/URL/auth/headers/body builder, cookie toggle, formatted JSON/headers response inspector, and **Add as step**.
  - **Accessibility tab (`A11yView`):** `axe-core` scan grouped by severity with pass/incomplete badges, preview bounding-box **Highlight**, and **Add scan step**.
  - **Performance tab (`PerfView`):** Web Vitals metric grid (`TTFB`, `FCP`, `LCP`, `CLS`, `INP`, transfer, resources) with good/poor coloring, optional Lighthouse CLI audit, and **Add budget step**.
  - **Visual Diff Modal (`VisualDiffDialog`):** Side-by-side / Diff / Baseline / Actual views launched from `StepsView` + **Approve as baseline** action.
  - **Responsive Check Dialog (`ResponsiveDialog`):** multi-viewport preset + custom capture modal launched from the top bar.
  - **Test Editor (`StepForm` + `actionList` + `yamlText`):** full structured editing for `callApi`, `a11yScan`, `perfCheck`, `screenshotMatch`, and `api*` assertions.
- **Docs updated:** `docs/PROTOCOL.md` (v1.6), `docs/TEST_FORMAT.md`, `docs/ARCHITECTURE.md`.
- **Tests:**
  - Rust workspace: 53 passed (`qa-core`: 34 lib unit + 6 `runner_e2e` including `api_chaining_and_visual_regression_e2e` + 2 `sidecar_supervisor`; `qa-protocol`: 10; `qa-studio`: 1 `export_bindings`).
  - Sidecar: 51 passed across 8 test files (including `test/specialized.test.ts` testing API, `axe-core` a11y, Web Vitals, Lighthouse availability check, visual screenshot capture, and responsive capture against real Chromium).
  - Codegen: 37 passed (`codegen.test.ts`: 36, `run-exported.test.ts`: 1). Protocol: 3 passed. Desktop UI: 35 passed.
  - Verified `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, and `pnpm --filter @qastudio/desktop build:web`.

## Known gaps (Phase 7)

- **Not checked by hand in the running desktop window:** interactive clicking through API / Accessibility / Performance tabs, Visual Diff modal, and Responsive Check modal; backend IPC, Specta bindings, React build, and Chromium engine paths are covered by automated Rust and sidecar tests.
- **`lighthouse` audit is optional:** requires `lighthouse` CLI on `PATH` and spawns headless Chrome separately; skipped gracefully with `available: false` when not installed (`perf.measure` Core Web Vitals works built-in without extra binaries).
- **`page.route()` mocks and `callApi`:** Playwright's `page.route()` intercepts browser page fetches but does not intercept `page.context().request.fetch()` used by `callApi`.

## Decisions made in Phase 6

1. **Protocol 1.5** (additive): `session.create` accepts `recordVideoDir`, `storageStatePath`, `mocks`; `session.close` returns `videoPath?`; new requests `session.traceStart`, `session.traceStop`, `session.storageState`, `session.videoPath`, `session.setMocks`, `session.domSnapshot`, `session.collectEvidence`; new notifications `page.console`, `page.error`, `network.event`.
2. **Dual capture path for evidence:** `EvidenceCollector` in the sidecar streams live `page.console`, `page.error`, and `network.event` notifications to the preview UI, and buffers capped records (2000 console, 500 errors, 1000 network requests; payloads <= 64 KB, textual response bodies <= 256 KB) so `session.collectEvidence` flushes pending body reads and stores complete per-test evidence in SQLite (migration `0003_evidence.sql`, secrets masked) for both preview and headless/parallel runs.
3. **HAR 1.2 export (`qa-core::har`)** is generated from captured network records rather than relying solely on Playwright's `recordHar`, so HAR export works for both live preview traffic and historical test runs without closing the preview context.
4. **Built-in Trace Viewer (`qa-core::trace` + `TraceViewer.tsx`):** parses Playwright `.zip` traces directly in Rust using `zip` (reconstructing HTML from `frame-snapshot` AST arrays, reading `screencast/*.jpeg`, actions, console, errors, and `trace.network`) instead of bundling an external trace viewer web app.
5. **Video finalization in `PreviewProvider`:** Playwright only finalizes `.webm` video when `context.close()` runs. When a test keeps its video (`video: always` or `onFailure` on a failing test), `PreviewProvider::release_session` closes the run session and emits `PreviewClosedEvent`; otherwise it keeps the final page visible in the preview.
6. **Route mocking (`MockRule`):** rules can live in `qastudio.yaml` (`mocks:`), per test (`mocks:`), or in the UI's session mocks drawer (including one-click "Mock" from any captured request), matched by optional HTTP method and URL glob (`**/api/*`), `/regex/flags`, or substring, with status, headers, contentType, body, delayMs, or `abort`.
7. **Signed-in state reuse (`useAuth` / `saveAuth`):** named Playwright `storageState` profiles live in `<project>/.qastudio/auth/<name>.json` (already git-ignored under `.qastudio/`). Passing tests with `saveAuth` write the profile; tests with `useAuth` (or the live preview Auth popover) load it on context creation.

## Done (Phase 6)

- **Protocol 1.5 & Test model:** `MockRule`, `useAuth`, `saveAuth`, `mocks` on `TestCase` and `ProjectManifest`, `domSnapshotOnFailure` on `StepContext`, `domSnapshotPath` on `StepResult`.
- **Sidecar:** `EvidenceCollector` (console, pageerror, request/response/failed), `MockRouter` (`context.route`), tracing start/stop, video recording, `storageState` save/load, and DOM snapshot capture on step failure.
- **Core (`qa-core`):** migration `0003_evidence.sql`, `Store::set_test_artifacts` / `record_test_evidence` / `test_evidence`, `har::to_har_json`, `trace::parse_trace_zip`, `Project` auth profile helpers, and `runner` integration for video/trace/HAR/DOM/evidence/mocks/auth reuse.
- **Desktop backend & UI:**
  - **Console tab:** level filter, search, source location, live streaming & historical test inspection.
  - **Errors tab:** uncaught `pageerror` exceptions with stack traces and red error badge on the tab.
  - **Network tab:** request table with status/mock badges and timing bar, detail tabs (Headers, Payload, Response with JSON formatting, Timing), filters, **Export HAR**, and **Mocks** drawer (Session + Project scopes, plus "Mock" from any request).
  - **Evidence viewers:** built-in **Trace Viewer** (filmstrip, action timeline, before/after sandboxed DOM snapshot & frame screenshot, action/console/network/errors), **Video** player modal (`.webm` via asset protocol), and **DOM snapshot** modal on failed steps (sandboxed HTML + raw source).
  - **Run options & Auth:** Video (`never`/`onFailure`/`always`), Trace (`never`/`onFailure`/`always`), and DOM snapshot toggles in Run options; **Auth** popover in the top bar to save/load/delete signed-in states; `useAuth`/`saveAuth` fields in the test editor.
- **Codegen:** emits `await page.route(...)` for `mocks` and comments for `useAuth`.
- **Docs updated:** `docs/PROTOCOL.md` (v1.5), `docs/TEST_FORMAT.md`, `docs/ARCHITECTURE.md`.
- **Tests:**
  - Rust workspace: 51 passed (`qa-core`: 33 unit + 5 runner e2e including `evidence_mocks_and_auth_reuse` + 2 supervisor; `qa-protocol`: 10; `qa-studio`: 1 `export_bindings`).
  - Sidecar: 49 passed (including `test/evidence.test.ts` on real Chromium for console, errors, network, mocks, trace, video, DOM snapshot, and `storageState`).
  - Codegen: 31 passed. Protocol: 3 passed. Desktop UI: 35 passed (including `evidence/store.test.ts`).
  - Verified `cargo clippy --workspace --all-targets -- -D warnings`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, and `pnpm --filter @qastudio/desktop build:web`.

## Known gaps (Phase 6)

- **Not checked by hand in the running desktop window:** clicking through Console/Network/Errors tabs, opening the Trace Viewer/Video/DOM snapshot modals, and capturing auth profiles from the top bar popover. The backend, IPC bindings, production web bundle, and Playwright engine paths are covered by automated Rust and sidecar e2e tests.
- **HAR export** builds entries from captured in-memory `NetworkRecord`s (textual response bodies capped at 256 KB; binary response bodies are omitted).
- **Trace Viewer DOM snapshots** reconstruct main-frame HTML from `frame-snapshot` ASTs without fetching external subresources from `resources/` (inline styles and structure render; external CSS/images may not appear in the snapshot HTML view, while the screenshot filmstrip shows full rendered pixels).
- **Auth profiles** live locally in `.qastudio/auth/` (git-ignored) and are not shared via Git; if a test uses `useAuth` without first running a test/preview that saves that profile, it fails with a clear error.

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

- **Signed-in state reuse:** completed in Phase 6 (`useAuth` / `saveAuth` and preview Auth popover).
- **No conditionals or loops** in tests beyond data rows.
- **Tabs, frames, dialogs, uploads and drag-and-drop** are still not modelled as step actions.
- **Saving variables or environments rewrites `qastudio.yaml` without its comments.**
- **Renaming an environment loses its secrets.** They're keyed by environment name, so they have to be set again; the app logs a warning.
- **Spec import doesn't turn template literals or row loops back into variables and data.**
- **`playwright` (raw code) steps** get `{{…}}` substituted at run time, but on export the raw code is copied as is.
- **Parallel runs don't show in the preview.** They show live in the Steps tab only.
