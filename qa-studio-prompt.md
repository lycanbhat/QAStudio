# Build Prompt: QA Studio — All-in-One Visual Test Automation Desktop App

## Your role

You are a senior engineer building a production-grade desktop QA tool from scratch. Work in phases (defined below). Finish, test, and demo each phase before starting the next. At the start of every session, read `PROGRESS.md` and continue from where it left off. At the end of every session, update it with what was done, what's next, and any open decisions.

Before writing code for a phase, give me a short plan (files, modules, data model changes) and wait for my OK. Ask me whenever a decision is hard to reverse (database schema, IPC protocol, file formats).

## Product vision

A single desktop app where a QA engineer can do everything: write and manage test cases, record and build automated tests without code, run them while watching the browser live, debug failures, and report bugs. Think Cypress-style live runner + TestRail-style test management + Playwright's power, in one tool.

**Core layout**

- **Left panel:** project tree (suites → folders → test cases), search, filters, tags.
- **Center/right panel:** live browser preview of the page under test, with an overlay that highlights the element being acted on.
- **Bottom panel (tabs):** step log, console, network, errors, test data/variables.
- **Top bar:** environment selector, browser/device selector, Run / Pause / Step / Stop, Record.

## Architecture (fixed — do not change without asking)

```
┌──────────── Tauri 2 app (Rust core + React UI) ────────────┐
│  Left: tests & management  │  Right: live screencast view  │
└───────────────┬────────────────────────────────────────────┘
                │ local WebSocket, JSON-RPC (commands ↑, frames + events ↓)
        ┌───────▼────────┐
        │ Node sidecar   │──► Playwright ──► Chromium / Firefox / WebKit
        └────────────────┘
```

- **Desktop shell:** Tauri 2, Rust backend.
- **UI:** React + TypeScript + Vite, Tailwind, a component library (shadcn/ui), Zustand for state, Monaco editor for code views.
- **Rust core owns:** project/file storage, SQLite database (via `sqlx`), run orchestration, scheduling, reports, settings, sidecar lifecycle (spawn, health-check, restart).
- **Node sidecar owns:** everything Playwright — launching browsers, executing steps, recording, locator generation, screencast, traces, network capture.
- **IPC:** typed JSON-RPC over a local WebSocket between Rust and the sidecar. Define the protocol in one shared schema file (JSON Schema or TypeScript types + generated Rust types). Version the protocol.
- **Live preview:**
  - Chromium: CDP `Page.startScreencast` → JPEG frames → rendered on a `<canvas>` in the UI. Forward mouse/keyboard input from the canvas back to the page (`Input.dispatchMouseEvent` / Playwright mouse/keyboard) so the user can interact with it during record/debug.
  - Firefox/WebKit: fall back to fast periodic screenshots (target ≥ 5 fps), clearly labelled "preview mode".
  - Overlay: draw a highlight box and action label ("click", "fill") on the element being acted on, using the element's bounding box sent with each step event.
- **Storage:** tests are saved as human-readable files (YAML or JSON) in a project folder so they can go into Git. SQLite stores run history, results, and indexes. Attachments (screenshots, videos, traces) go in a `/artifacts` folder per run.
- **Packaging:** bundle the Node runtime + sidecar + Playwright browsers with the installer for Windows, macOS, and Linux. Offer an option to download browsers on first run to keep the installer small.

## Test model

A **test case** has: ID, title, description, preconditions, priority, tags, type (manual / automated / hybrid), linked requirement IDs, and an ordered list of **steps**.

Each **step** has: action, target (locator), value, expected result, optional assertion, timeout, a screenshot-on-step flag, and an enabled/disabled toggle.

**Actions to support:** navigate, click, double-click, right-click, hover, fill, type, press key, select option, check/uncheck, upload file, drag & drop, scroll, wait (for element / URL / network idle / time), switch tab/frame, handle dialog, execute JS, set variable, call API, run another test (reusable sub-flow), conditional (if/else), loop.

**Assertions:** visible/hidden, text equals/contains/matches regex, attribute, value, count, URL, title, enabled/disabled, checked, screenshot match (visual), API response status/body/JSON path.

Every automated test must be exportable to a clean Playwright `.spec.ts` file. Importing existing `.spec.ts` files should be supported where possible (best effort, with an unsupported-code fallback step).

## Full QA feature set

**1. Test management**

- Projects, suites, folders, test cases; drag-to-reorder; bulk edit; clone; archive.
- Tags, priorities, owners, custom fields.
- Requirement traceability: link tests to requirement/story IDs; coverage view.
- Import/export test cases from Excel/CSV; export to PDF/Excel.
- Version history per test case (diff between versions, thanks to Git-friendly files).

**2. Manual testing**

- Execute manual tests step by step: Pass / Fail / Blocked / Skipped per step, with actual result, notes, and attached screenshots.
- Screenshot capture + annotation (arrow, box, text, blur) from the live preview.
- Hybrid tests: some steps automated, some manual.

**3. Test authoring (no-code + code)**

- **Recorder:** user interacts with the live preview; actions become steps automatically, using Playwright's codegen and locator logic.
- **Element picker:** click any element in the preview to get ranked locator suggestions (role, text, test-id, CSS, XPath), validated live with a match count.
- **Visual step editor:** add/edit/reorder steps in a form UI.
- **Code view:** see/edit the generated Playwright code (Monaco), kept in sync with steps where possible.
- **Reusable components:** shared step groups (e.g., "Login") callable from any test.
- **Self-healing locators:** store multiple fallback locators per element; if the primary fails, try the fallbacks and flag the test for review.

**4. Test data & environments**

- Environments (Dev, QA, Staging, Prod) with base URL and variables; secrets stored in the OS keychain, never in plain-text files.
- Variables at global/project/test scope; `{{variable}}` syntax in any field.
- Data-driven tests: run one test against rows from CSV/Excel/JSON.
- Fake data generators (names, emails, phones, dates, UUIDs).
- Auth state reuse: log in once, save Playwright `storageState`, reuse it across tests.

**5. Execution**

- Run a single test, a selection, a folder, a suite, or a saved **test plan**.
- Cross-browser: Chromium, Chrome, Edge, Firefox, WebKit.
- Device emulation: mobile/tablet presets, custom viewport, geolocation, locale, timezone, dark mode, network throttling.
- Parallel runs (configurable workers), retries, timeouts.
- Debugging: breakpoints on steps, pause, step-over, resume, "run from this step", edit a failed step and re-run it without restarting the test.
- Headless mode for background/batch runs.
- Scheduler: run plans on a schedule (cron-like) while the app is open.
- CLI: `qastudio run <plan> --env qa --browser chromium` for CI, producing JUnit XML + HTML reports.

**6. Debugging & evidence**

- Per-step screenshots, full video recording, Playwright trace files (open in the built-in trace viewer).
- Console log capture, JS error capture.
- Network panel: requests, status, timing, headers, payloads; HAR export.
- Network mocking/stubbing: intercept routes and return mock responses.
- DOM snapshot at failure.

**7. Specialized testing**

- **API testing:** request builder (method, URL, headers, body, auth), assertions, chaining responses into variables; API steps usable inside UI tests.
- **Visual regression:** baseline screenshots, pixel/perceptual diff with threshold, ignore regions, approve/reject new baselines.
- **Accessibility:** axe-core scans per page/step; violations grouped by severity with element highlighting.
- **Performance:** page load timings, Core Web Vitals (LCP, CLS, INP); optional Lighthouse run.
- **Responsive check:** capture the same page across multiple viewports side by side.

**8. Bug reporting**

- One-click "Report bug" from a failed step: auto-fills title, steps to reproduce, expected vs actual, environment, browser, screenshots, video, and console/network logs.
- Integrations: Jira, Azure DevOps, GitHub Issues, Linear (pluggable integration layer). Start with Jira.
- Link bugs back to test cases and runs.

**9. Reporting & analytics**

- Run results view: pass/fail/skip per test, duration, failure reason, artifacts.
- Dashboard: pass-rate trends, flaky test detection (pass/fail across retries/runs), slowest tests, coverage by requirement and by tag.
- Exportable HTML/PDF run reports; JUnit XML for CI.
- Notifications on plan completion (desktop notification; Slack/Teams webhook).

**10. App-level**

- Settings, keyboard shortcuts, light/dark theme.
- Crash-safe autosave.
- Logs for the app itself, plus a "copy diagnostics" button.
- Designed so team features (shared server, users/roles, comments, review/approval of tests) can be added later; do not build them now, but keep data models user-aware (createdBy/updatedBy fields).

## Build phases

1. **Foundation:** Tauri + React scaffold, three-panel layout, Node sidecar spawn/health/restart, JSON-RPC protocol, launch Chromium and show a live screencast of a URL in the right panel, with input forwarding.
2. **Run engine:** test file format, step executor for core actions and assertions, live step log, element highlight overlay, pass/fail results stored in SQLite.
3. **Authoring:** recorder, element picker with locator suggestions, visual step editor, code view, export to `.spec.ts`.
4. **Test management + manual testing:** suites/folders/tags/search, manual execution flow, screenshot annotation, CSV/Excel import/export.
5. **Data & execution:** environments, variables, secrets, data-driven runs, cross-browser, device emulation, parallel runs, retries, debugger (breakpoints, step, run-from-here).
6. **Evidence & debugging:** video, traces + trace viewer, console, network panel, mocking, HAR.
7. **Specialized testing:** API testing, visual regression, accessibility, performance.
8. **Reporting & integrations:** dashboards, flaky detection, HTML/PDF/JUnit reports, Jira bug reporting, notifications, scheduler, CLI.
9. **Packaging & polish:** installers for all 3 OSes, browser download on first run, onboarding sample project, performance tuning.

## Engineering standards

- Rust: `clippy` clean, `thiserror`/`anyhow` for errors, no `unwrap()` in non-test code.
- TypeScript: strict mode, ESLint + Prettier.
- Tests: Rust unit tests for the core; sidecar unit tests; Playwright end-to-end tests against a bundled local demo web app (create a small demo site in `/demo-app` with login, forms, tables, and modals to test against).
- Keep the UI responsive: screencast and heavy work never block the UI thread.
- Document the architecture in `docs/ARCHITECTURE.md` and the IPC protocol in `docs/PROTOCOL.md`. Keep them updated.
- Small, focused commits with clear messages.

## Start now

Begin with **Phase 1**. First propose the repository structure, the JSON-RPC message list for Phase 1, and the screencast/input-forwarding approach. Then wait for my approval before writing code.
