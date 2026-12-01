# QA Studio

All-in-one visual test automation desktop app: test management, a no-code recorder, a live browser preview and Playwright-powered runs.

**Website: <https://lycanbhat.github.io/QAStudio/>** · **Windows: [Microsoft Store](https://apps.microsoft.com/detail/9NDQKZ0K5Q7R)** · **All platforms: [latest release](https://github.com/lycanbhat/QAStudio/releases/latest)** (macOS universal, Windows x64, Linux x64)

![Recording a test in QA Studio: each click and keystroke becomes a step](docs/media/record-a-test.gif)

- **Record without code:** use your app in a live browser and every action becomes a readable step.
- **Watch it run:** Chromium, Chrome, Edge, Firefox and WebKit, with phone, tablet and network emulation.
- **See why it failed:** expected vs. received, screenshots, video, traces, network and console.
- **Manual and automated together:** Pass/Fail/Blocked results, notes and annotated screenshots.
- **Beyond clicks:** API, accessibility, performance and visual regression checks.
- **Your tests stay yours:** plain YAML in your Git repo, export to Playwright, run in CI with the `qastudio` CLI.
- **Private:** runs entirely on your computer. No account, no cloud, no telemetry.

Questions and ideas: [Discussions](https://github.com/lycanbhat/QAStudio/discussions) · Step-by-step guide: [docs](https://lycanbhat.github.io/QAStudio/docs/)

### First launch

- **Windows:** get QA Studio from the [Microsoft Store](https://apps.microsoft.com/detail/9NDQKZ0K5Q7R). It installs and updates like any other Store app, with no warnings.

  <a href="https://apps.microsoft.com/detail/9NDQKZ0K5Q7R?mode=direct"><img src="https://get.microsoft.com/images/en-us%20dark.svg" width="200" alt="Get it from Microsoft" /></a>

  (Prefer a standalone installer? `QA-Studio-Windows-x64-setup.exe` is on the [releases page](https://github.com/lycanbhat/QAStudio/releases/latest). It isn't code-signed, so SmartScreen may ask you to click **More info → Run anyway**.)

- **macOS:** the app isn't notarised yet. Open it once, then go to **System Settings → Privacy & Security → Open Anyway**, or run `xattr -cr "/Applications/QA Studio.app"`.
- **Linux:** `chmod +x QA-Studio-Linux-x64.AppImage` and run it, or install the `.deb` / `.rpm`.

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
