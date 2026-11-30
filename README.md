# QA Studio

All-in-one visual test automation desktop app: test management, a no-code recorder, a live browser preview and Playwright-powered runs.

**Website: <https://lycanbhat.github.io/QAStudio/>** · **Windows: [Microsoft Store](https://apps.microsoft.com/detail/9NDQKZ0K5Q7R)** · **All platforms: [latest release](https://github.com/lycanbhat/QAStudio/releases/latest)** (macOS universal, Windows x64, Linux x64)

## Build from source

Requirements: Node ≥ 24, pnpm, and Rust (stable). On macOS you also need the Xcode command-line tools.

```sh
pnpm install
pnpm --filter @qastudio/sidecar install-browsers
pnpm dev
```

`pnpm dev` starts the demo site and the desktop app; click **Open demo app** in the preview.

- **User guide: [docs/USER_GUIDE.md](docs/USER_GUIDE.md)**
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Protocol: [docs/PROTOCOL.md](docs/PROTOCOL.md)
- Progress: [PROGRESS.md](PROGRESS.md)
- Releasing: [docs/RELEASING.md](docs/RELEASING.md)

Developed by [Akshay Bhat](https://akshaybhat.online).

## License

[MIT](LICENSE). Windows builds are signed under the [code signing policy](CODE_SIGNING_POLICY.md).
