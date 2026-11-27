# QA Studio — Progress

## Current status

- **Phase:** 1 (Foundation): proposal written, **waiting for approval**. No code yet.
- Repo is not a git repository yet. `git init` is part of the Phase 1 plan.

## Environment (checked 2026-11-27)

- Node 24.15, pnpm 12.10, Rust 1.100, macOS. The Tauri CLI is not installed globally; it will come in as the `@tauri-apps/cli` dev dependency.

## Open decisions (need the user's answer)

1. Protocol source of truth: TypeBox (TS) → JSON Schema → Rust via `typify` (recommended), or Rust-first via `schemars`.
2. Screencast frame path: sidecar → Rust → UI over a Tauri `Channel` with raw bytes (recommended, matches the fixed architecture), or the UI connecting straight to the sidecar for frames.
3. Default browser mode for the live preview: headless Chromium plus screencast (recommended), or a headed window.
4. Test file format (YAML or JSON): not needed until Phase 2, flagged early.

## Done

- (nothing yet)

## Next

- Get approval on the Phase 1 proposal, then scaffold.
