# QA Studio architecture

```
┌──────────── Tauri 2 app (Rust core + React UI) ────────────┐
│  Left: tests & management  │  Right: live screencast view  │
└───────────────┬────────────────────────────────────────────┘
                │ local WebSocket, JSON-RPC (commands ↑, frames + events ↓)
        ┌───────▼────────┐
        │ Node sidecar   │──► Playwright ──► Chromium / Firefox / WebKit
        └────────────────┘
```

## Repository layout

| Path                     | What it is                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/protocol`      | **Protocol source of truth** (TypeBox). Emits `schema/v1.json`; also exports the frame codec and JSON-RPC envelope types to TS.                    |
| `crates/qa-protocol`     | Rust types generated from `schema/v1.json` at compile time (`typify`), typed `Request`/`Notification` traits, frame codec, JSON-RPC envelopes.     |
| `crates/qa-core`         | Rust core without Tauri: sidecar supervisor, RPC client, frame flow control. Later: storage, SQLite, run orchestration. The Phase 8 CLI reuses it. |
| `apps/desktop/src-tauri` | Thin Tauri shell: commands, typed UI events (tauri-specta), preview controller.                                                                    |
| `apps/desktop/src`       | React UI (Vite, Tailwind v4, shadcn/ui, Zustand).                                                                                                  |
| `sidecar`                | Node process that owns Playwright: browsers, sessions, screencast, input.                                                                          |
| `demo-app`               | Local static site used by tests and demos.                                                                                                         |

## Process model

The Rust core spawns the sidecar with `node sidecar/src/index.ts` (Node runs the TypeScript directly; Phase 9 bundles Node and a compiled sidecar). Startup works like this:

1. Rust generates a random 256-bit token and passes it in `QASTUDIO_TOKEN`.
2. The sidecar listens on `127.0.0.1:<ephemeral>` and prints one line to stdout: `{"ready":true,"port":N}`. All of its logging goes to stderr.
3. Rust connects with the `x-qastudio-token` header. The sidecar accepts only one connection.
4. Rust calls `system.hello`. A different MAJOR protocol version fails the handshake.

**Orphan safety:** Rust holds the sidecar's stdin open, and the sidecar exits when stdin closes, so it can't outlive the app even after a crash. `kill_on_drop` covers the opposite direction.

### Supervisor states

```
Starting ─► Ready ◄─► Degraded
   ▲          │  (missed pings)
   │          ▼
Restarting ◄─ process exit / socket closed / 3 missed pings / manual restart
   │
   └─► Failed (5 restarts within 60 s; a manual restart recovers) ─► Stopped on shutdown
```

- **Health:** `system.ping` every 2 s with a 2 s timeout.
- **Backoff:** 250 ms, doubling, capped at 8 s.
- **Testing:** the health tracker and restart policy are pure, unit-tested types in `qa-core/src/health.rs`.
- **On restart:** the preview session is gone. The shell emits `PreviewClosedEvent`, and the UI shows the reason.

## Live preview data path

```
Chrome ──CDP screencastFrame──► sidecar ──WS binary──► qa-core ──watch (latest wins)──► pump ──Tauri Channel (raw bytes)──► UI main thread ──transfer──► Worker: decode + paint on OffscreenCanvas
   ▲         ack after send            backpressure                                     credit ◄── preview_frame_ack ◄────────────────────────────── "done"
```

**Wire format.** One binary message per frame: `[u32 BE header len][JSON FrameHeader][JPEG]`. Rust parses only the header and forwards the message unchanged. The header carries the viewport's CSS size, scroll offsets, sequence number and capture time.

**Backpressure works at three levels:**

1. **Sidecar.** Chrome sends the next frame only after an ack. The sidecar sends the newest frame only while the socket has under 2 MB queued, and acks only after sending. The last frame of a static page is never dropped.
2. **Core.** A `watch` channel keeps only the latest frame.
3. **UI.** A credit-based pump allows at most 2 frames in flight. The worker reports `done` for every frame, painted or dropped, and the UI then calls `preview_frame_ack`.

**Rendering never blocks the UI thread.** JPEG decode (`createImageBitmap`) and drawing happen in a Web Worker on an `OffscreenCanvas`. Because React StrictMode mounts effects twice, the canvas element is created imperatively, which avoids a second `transferControlToOffscreen` call.

**Geometry.** The page is letterboxed into the panel: scaled to fit, never above 100%. `preview/geometry.ts` maps panel ↔ page coordinates, and the overlay layer uses the same mapping (click ripples now, step highlights in Phase 2). The UI asks Chrome for frames at the drawn size in device pixels (`preview_set_stream_size`, debounced).

## Input forwarding

| Input      | How it's captured                                                                                                                                                                    | How it's forwarded                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mouse      | Pointer events on the surface, with pointer capture while a button is held. Moves and wheel deltas are coalesced per animation frame. The UI counts double and triple clicks itself. | Coordinates are mapped to page CSS px. Sent as `input.mouse` notifications and dispatched with CDP `Input.dispatchMouseEvent`.                                                                       |
| Keyboard   | A hidden, focused textarea. This also makes IME composition and paste work in WKWebView.                                                                                             | `key`, `code` and modifiers go to Playwright `keyboard.down/up`, which handles key codes, text and editing commands such as ⌘A. Characters outside Playwright's US layout fall back to `insertText`. |
| Paste      | The clipboard `paste` event.                                                                                                                                                         | `insertText`.                                                                                                                                                                                        |
| Focus loss | Blur on the textarea.                                                                                                                                                                | Releases any held keys, so the page never sees a stuck modifier.                                                                                                                                     |

- **Reserved shortcuts:** ⌘/Ctrl + Q, W, `,` and Shift+I stay with the app and aren't forwarded.
- **Ordering:** the sidecar serialises input per page and collapses runs of mouse moves into the newest one, without reordering them around clicks or keys (`InputQueue`).

## Projects, runs and storage (Phase 2)

- **Projects** are folders: `qastudio.yaml` plus `tests/**/*.test.yaml` (see [TEST_FORMAT.md](TEST_FORMAT.md)).
  - `qa-core::project` scans and validates them.
  - Broken files stay in the tree, marked with their error, instead of hiding.
- **Run history** lives in `<project>/.qastudio/qastudio.db`:
  - SQLite via `sqlx`, with migrations in `crates/qa-core/migrations/`.
  - Runs left `running` by a crash are marked `interrupted` the next time the store opens.
  - Artifacts go next to it under `.qastudio/artifacts/<run-id>/`.
  - The directory contains a `.gitignore` of `*`, so it never reaches Git.
- **Orchestration lives in Rust** (`qa-core::runner`):
  - The core sends the sidecar one `step.execute` per step and records each result as it arrives.
  - This keeps stop (and later pause, breakpoints, run-from-step and retries) in Rust. Each round trip costs about a millisecond.
  - Stop takes effect mid-step: the core abandons the in-flight step, records it as `stopped`, and marks the rest `skipped` or `stopped`.
- **Sessions come from a `SessionProvider`:**
  - **Desktop:** the preview controller opens a fresh browser context per test and shows it live. The last test's page stays on screen after the run.
  - **CLI (Phase 8):** will open headless sessions instead.
- **Live UI path:**

  ```
  runner ──RunEvent──► shell ──RunProgressEvent──► UI reducer (run/runModel.ts) ─► Steps tab + tree status
  sidecar ──step.highlight──► shell (if it's the previewed session) ──StepHighlightEvent──► overlay box on the preview
  ```

  History uses the same view model: a stored `RunDetail` is converted with `fromDetail()`.

- **Pacing:** UI runs pause 250 ms after highlighting each target so people can follow along. Headless runs use 0.
- **Input:** user input to the preview is paused while a run is active.

## Authoring (Phase 3)

- **Page script** (`sidecar/src/injected/pageScript.ts`):
  - Installed with `addInitScript` on every session before the first page exists. It's a single self-contained function, serialised with `toString()`.
  - Provides `window.__qas`: the element under a point, element info, and **locator candidates** ranked testId > role+name > label > placeholder > alt > text > title > css (id, attributes, classes, path) > xpath.
  - Ambiguous candidates get an `nth`. Exact variants are added only when the loose one is ambiguous.
- **Picker validation:** `locator.suggest` marks the element, then re-checks every candidate with real Playwright locators (the same engine that runs tests). Candidates the in-page approximation got wrong are dropped.
- **Recorder:** capture-phase listeners in the page report _trusted_ user events to an exposed binding:
  - Clicks with `detail === 0` are ignored. These come from implicit form submission and keyboard activation; the key press is recorded instead.
  - Typing becomes a single `fill`, kept up to date via `replaceCount`.
  - A double-click replaces its two clicks.
  - Checkboxes, radios and selects are recorded from `change` events.
  - Navigation the user starts from the app (URL bar, back/forward/reload) is recorded by the sidecar.
  - Recorded steps get a primary locator plus up to two fallbacks of other kinds.
- **Code:** `@qastudio/codegen` turns the model into Playwright Test code. It's used by the UI (live code view) and by the sidecar (`spec.export`).
  - **Tests:** a test runs the exported demo project with real Playwright Test and expects the same outcome as QA Studio.
  - **Labels:** Rust and TypeScript step labels share a fixture so they can't drift.
- **Import:** `spec.import` parses with the TypeScript compiler API and maps recognised calls (locators, actions, web-first assertions) to steps. Anything else becomes a raw `playwright` step plus a warning. Exporting and then importing the demo project reproduces it exactly.
- **UI** (`apps/desktop/src/editor/`):
  - A zustand draft store holds the working copy; `draftModel.ts` has the pure, tested helpers.
  - Form editor with drag-to-reorder.
  - Structured locator field with a live match count and "show matches" boxes.
  - Picker layer over the preview: hover box, ranked suggestions, quick actions.
  - Monaco code view: editable YAML or read-only Playwright. Monaco and its workers are bundled locally because the CSP blocks CDNs.

## Test management and manual testing (Phase 4)

- **Management operations** live in `qa-core::manage`:
  - folders: create, rename, delete-if-empty
  - `_folder.yaml` ordering
  - move, clone, archive, bulk update
  - Git history: `git log --follow` / `git show`, run as a subprocess
- **Spreadsheets** (`qa-core::sheets`): `csv`, `calamine` (read) and `rust_xlsxwriter` (write).
- **Manual and hybrid runs** (`qa-core::manual::ManualSession`):
  - The UI drives step by step. Manual steps get a verdict (passed / failed / blocked / skipped) plus an actual result and notes.
  - Automated steps of hybrid tests run through `step.execute` in the previewed page.
  - Results use the same `runs` / `test_results` / `step_results` tables, with `runs.kind = 'manual'`.
  - Migration `0002` added `step_results.manual`, `actual_result` and `notes`, plus an `attachments` table.
  - A blocked test makes the run count as failed.
- **Screenshots and annotation:**
  - `page.screenshot` writes a PNG into the project's artifacts.
  - The annotator loads it as base64 through `artifact_read`, which only serves files inside `.qastudio/`. That keeps the canvas exportable.
  - The annotated PNG goes back as raw bytes through `attachment_upload`, a raw-body IPC command. With a manual run in progress it's attached to the current step.
- **Demo project:** "Open demo project" opens a copy in the app's data folder (`demo-project/`), so experimenting never edits the repo. An existing copy is reused.

## Data and execution (Phase 5)

- **Run engine** (`qa-core::runner`):
  - `RunTest::prepare` loads the selected tests, drops archived ones, expands `runTest` sub-flows (`qa-core::flows`) and turns each data row (`qa-core::data`: inline, CSV, XLSX, JSON) into its own `RunTest`.
  - A queue feeds `workers` (1–8) tasks. Each worker asks the `SessionProvider` for a session per test (`SessionSpec`: browser, viewport, emulation).
  - The preview provider runs in the live preview; `HeadlessProvider` launches its own headless browser per worker. Background runs and runs with more than one worker always use `HeadlessProvider`.
  - **Retries:** a failed test runs again up to `retries` times. Each attempt is a new `test_results` row with `attempt` N; the run's counts use only each test's last attempt. The UI gets `testRetrying`.
- **Variables** (`qa-core::vars::Vars`): layered maps (machine → project → environment + secrets → test → row → captured), resolved per step just before it executes, so `setVariable` values flow to later steps. The sidecar only sees resolved steps; records and labels are masked with `••••••` for secret values.
- **Secrets** (`qa-core::secrets`): the `SecretStore` trait with `KeychainStore` (the `keyring` crate: macOS Keychain, Windows Credential Manager, Secret Service) and `MemoryStore` for tests. Keys are `<hash of the project path>:<environment>:<name>`, so moving a project means setting its secrets again. The UI can set or clear a value but never reads one back.
- **Debugger:** single-test runs in the preview. `DebugOptions` holds breakpoints (step ids), pause-on-failure and `startAt` (earlier steps are recorded as skipped). The runner checks a `DebugCommand` channel before each step: `pause`, `resume`, `step`, `skip`, `retry{stepJson?}` (a failed step re-runs, optionally with the editor's edited version) and `setBreakpoints`. Pauses are announced with `paused{reason}` (`breakpoint`, `requested`, `stepping`, `failed`) and `resumed`.
- **Cross-browser:** Firefox and WebKit run in preview mode (screenshot screencast, Playwright input, no CDP). Emulation is per session (`session.create.emulation`); changing it in the top bar reopens the preview.

## Evidence and debugging (Phase 6)

- **Live capture (`sidecar/src/evidence.ts`):** every session records `console`, `pageerror`, and `request`/`response`/`requestfailed` events (textual response bodies capped at 256 KB, request payloads at 64 KB) and streams them via `page.console`, `page.error`, and `network.event`. At test end, `session.collectEvidence` flushes pending body reads so the runner persists complete records (with secrets masked) into SQLite (`0003_evidence.sql`) and writes `network.har` (`qa-core::har`).
- **Route mocking (`sidecar/src/mocks.ts`):** `context.route('**/*', …)` matches enabled `MockRule` entries (project, session, or test-level) by method and URL glob/regex/substring, supporting status, headers, body, delay and abort.
- **Traces, video, DOM snapshots:** `session.traceStart`/`traceStop` capture `.zip` traces without closing the preview; `qa-core::trace` parses `trace.zip` (`trace.trace`, `trace.network`, screencast JPEGs, and `frame-snapshot` DOM trees) for the built-in `TraceViewer`. `recordVideo` writes `.webm` on `session.close` (including closing the preview's run session when a video is kept). Failed steps capture `page.content()` into `dom-<NNN>-<step>.html`.
- **Signed-in state reuse:** `session.storageState` saves cookies/localStorage to `.qastudio/auth/<name>.json`, loaded by `session.create.storageStatePath` for tests (`useAuth`/`saveAuth`) or the live preview.

## Specialized testing (Phase 7)

- **API testing (`sidecar/src/api.ts` + `ApiView`):** `callApi` steps and ad-hoc `api.request` RPCs use `page.request` (when a preview or test session exists) or an isolated Playwright `APIRequestContext`, supporting Bearer/Basic/API-key auth, `apiStatus` / `apiBodyContains` / `apiJsonPath` assertions, and `extract` JSON-path variable chaining in `qa-core::runner`.
- **Visual regression (`crates/qa-core/src/visual.rs` + `VisualDiffDialog`):** `screenshotMatch` captures PNGs into artifacts and compares them in Rust against `<project>/baselines/<name>.png` with per-channel AA tolerance (`> 8`), ignore regions, configurable `%` threshold, and magenta/dimmed diff PNG output (`0004_visual.sql`). The UI supports side-by-side / Diff / Baseline / Actual views and one-click baseline approval (`visual_approve`).
- **Accessibility (`sidecar/src/a11y.ts` + `A11yView`):** runs `axe-core` inside the page, returning violations grouped by severity along with element bounding boxes for preview overlay highlighting, and supports `a11yScan` automated steps with impact thresholds.
- **Performance (`sidecar/src/perf.ts` + `PerfView`):** measures Navigation Timing + Web Vitals (`TTFB`, `FCP`, `LCP`, `CLS`, `INP`, resource transfer size) via `perf.measure` and `perfCheck` budget steps, plus optional `lighthouse` CLI invocation (`perf.lighthouse`).
- **Responsive check (`sidecar/src/responsive.ts` + `ResponsiveDialog`):** `responsive.capture` resizes across selected preset/custom viewports, captures PNG screenshots, and restores the preview viewport cleanly.

## Reporting, integrations, scheduler & CLI (Phase 8)

- **Analytics & coverage (`qa-core::store::Store::analytics` + `DashboardView`):** computes pass-rate trends over recent runs, flaky test detection (tests flipping pass/fail across runs or passing only after retries), slowest tests by average duration, tag coverage, and requirement traceability across persisted SQLite runs (`0005_phase8.sql`).
- **Reports (`qa-core::reports`):** pure-Rust generators export any run to JUnit XML (`to_junit_xml`), standalone printable HTML with embedded screenshots (`to_html_report`), and multi-page PDF 1.4 (`to_pdf_report`) from both the `Runs` tab and the CLI.
- **Bug reporting (`qa-core::bugs` + `BugReportDialog`):** pluggable `BugTracker` trait with **Jira** (v3 REST + multipart attachments), **GitHub Issues**, **Azure DevOps**, and **Linear** backends. "Report bug" on any failed step prefills repro steps, expected/actual, environment/browser, console/network logs, and screenshots; created tickets are recorded in SQLite (`linked_bugs`) and tokens live in `KeychainStore`.
- **Plans, cron scheduler & notifications (`qa-core::schedule`, `qa-core::notify`, `PlansDialog`):** saved `TestPlan` definitions group tests by id, suite/folder, or tag; a background scheduler evaluates 5-field cron expressions while the desktop app is open; completed runs emit desktop notifications (`PlanNotificationEvent`) and post Slack/Microsoft Teams webhooks.
- **CLI (`crates/qa-cli`, binary `qastudio`):** `qastudio run <plan-or-test|all> --env ... --browser ... --workers ... --retries ... --junit ... --html ... --pdf ...` drives headless runs via `HeadlessProvider` in CI.

## Packaging & app polish (Phase 9)

- **Installers & staging (`.github/workflows/release.yml`, `scripts/package-sidecar.ts`):** cross-OS GitHub Actions matrix builds installers for macOS (`dmg`/`app`), Windows (`msi`/`nsis`), and Linux (`AppImage`/`deb`) plus the `qastudio` CLI binary, staging clean `sidecar/` and `examples/demo-project/` resources. `lib.rs::sidecar_config` and `workspace.rs::demo_project_source` resolve bundled resources cleanly with dev fallback.
- **On-demand browser setup (`browsers_check`, `browsers_install`):** checks the user Playwright browser cache on startup and streams `playwright-core install <browser>` progress (`BrowserInstallEvent`) to the UI.
- **App-level polish:** light/dark/system theme (`stores/settings.ts`), `SettingsDialog` (General, Browsers, Shortcuts, Diagnostics), one-click **Copy diagnostics**, crash-safe `localStorage` draft recovery + debounced autosave, first-run onboarding welcome card, and Vite manual chunking + React `lazy`/`Suspense` splitting for Monaco and heavy modals.

## Engineering conventions

- **Rust:** `clippy -D warnings`. `unwrap`, `expect` and `panic` are denied outside tests. Errors use `thiserror`.
- **TypeScript:** strict mode, ESLint (typescript-eslint strict) and Prettier. TypeScript is pinned to 6.0.x because typescript-eslint doesn't support the TS 7 native compiler yet.
- **Generated files**, never edited by hand:
  - `packages/protocol/schema/v1.json`: regenerate with `pnpm gen:protocol`.
  - `apps/desktop/src/ipc/bindings.ts`: written on debug app start, or with `cargo test -p qa-studio export_bindings`.
