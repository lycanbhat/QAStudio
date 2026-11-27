# QA Studio — Progress

## Current status

- **Phase 1 (Foundation): done.** Ready for the user's review and demo.
- **Next:** Phase 2 (Run engine). Its plan needs approval first (see "Next" below).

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
- **Overrides:** `QASTUDIO_NODE` (path to the Node binary) and `QASTUDIO_SIDECAR_ENTRY` (path to the sidecar entry file).

## Decisions made (Phase 1, approved 2026-11-27)

1. **Protocol source of truth:** TypeBox in `packages/protocol` → `schema/v1.json` → Rust types via `typify` (`import_types!`). A test checks the Rust method table against the schema.
2. **Frame path:** sidecar → Rust → UI over a Tauri `Channel` carrying raw bytes, with credit-based flow control. The UI never talks to the sidecar directly.
3. **Headless by default.** `OpenRequest.headed` exists, but there's no UI toggle yet.
4. **Monorepo:** pnpm workspaces plus a Cargo workspace (`qa-protocol`, `qa-core`, `qa-studio`).
5. **TypeScript is pinned to 6.0.x.** typescript-eslint doesn't support TS 7 (the native compiler) yet.
6. **UI ↔ Rust commands are typed with tauri-specta** (`2.0.0-rc.29`). The raw frame channel (`preview_subscribe`) sits outside specta and is hand-wired in `src/ipc/frames.ts`.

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

## Next: Phase 2 (Run engine)

Before writing code, propose:

- The test file format: YAML vs JSON (I lean YAML), its schema and its versioning.
- Step executor design in the sidecar: `run.*` protocol methods and step events with bounding boxes for the overlay.
- SQLite schema for runs and results (`sqlx` with migrations; user-aware `createdBy`/`updatedBy`).
- Live step log UI and the highlight overlay.
- Growing the demo app with login, forms, tables and modals.
