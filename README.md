# QA Studio

All-in-one visual test automation desktop app: test management, a no-code recorder, a live browser preview and Playwright-powered runs.

Requirements: Node ≥ 24, pnpm, and Rust (stable). On macOS you also need the Xcode command-line tools.

```sh
pnpm install
pnpm --filter @qastudio/sidecar install-browsers
pnpm dev
```

`pnpm dev` starts the demo site and the desktop app; click **Open demo app** in the preview.

- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Protocol: [docs/PROTOCOL.md](docs/PROTOCOL.md)
- Progress: [PROGRESS.md](PROGRESS.md)
