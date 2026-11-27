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

## Engineering conventions

- **Rust:** `clippy -D warnings`. `unwrap`, `expect` and `panic` are denied outside tests. Errors use `thiserror`.
- **TypeScript:** strict mode, ESLint (typescript-eslint strict) and Prettier. TypeScript is pinned to 6.0.x because typescript-eslint doesn't support the TS 7 native compiler yet.
- **Generated files**, never edited by hand:
  - `packages/protocol/schema/v1.json`: regenerate with `pnpm gen:protocol`.
  - `apps/desktop/src/ipc/bindings.ts`: written on debug app start, or with `cargo test -p qa-studio export_bindings`.
