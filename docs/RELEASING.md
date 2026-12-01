# Releasing QA Studio

All three installers can be built from a Mac. The version is set in `Cargo.toml`
(`[workspace.package]`), `apps/desktop/src-tauri/tauri.conf.json` and the `package.json` files.

| Platform          | Output                                                                                 | How                                                     |
| ----------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| macOS (universal) | `target/universal-apple-darwin/release/bundle/dmg/QA Studio_<v>_universal.dmg`         | see below                                               |
| Windows x64       | signed: GitHub Actions; unsigned: `target/x86_64-pc-windows-msvc/release/bundle/nsis/` | `windows-release.yml`; `pnpm -C apps/desktop build:win` |
| Linux x64         | `target/linux/{deb,rpm,appimage}/`                                                     | `scripts/build-linux.sh` (Docker)                       |

The bundles include their own Node runtime. Each build first stages it with the sidecar, the demo
project and the demo app in `apps/desktop/src-tauri/resources/`, so stage again before switching
platform.

## macOS (universal: Apple Silicon + Intel)

The bundled Node must be universal too. Merge the arm64 and x64 binaries of the same version from
<https://nodejs.org/dist/>:

```sh
lipo -create node-arm64 node-x64 -output node-universal && codesign -f -s - node-universal
QA_STUDIO_NODE_BIN=$PWD/node-universal node scripts/package-sidecar.ts
cd apps/desktop && pnpm tauri build --target universal-apple-darwin --config src-tauri/tauri.bundle.json
```

## Windows (cross-built with cargo-xwin)

Needs `cargo install cargo-xwin`, `brew install llvm nsis`, and a `node.exe` (win-x64 zip):

```sh
PATH="/opt/homebrew/opt/llvm/bin:$PATH" QA_STUDIO_NODE_BIN=/path/to/node.exe pnpm -C apps/desktop build:win
node scripts/package-sidecar.ts   # restage for macOS afterwards
```

## Linux (Docker)

`scripts/build-linux.sh` builds `.deb`, `.rpm` and `.AppImage` for x64 in an Ubuntu 22.04
container from the **current commit** (`git archive HEAD`), so commit first. On Apple Silicon it
runs under emulation and takes a while; Cargo caches persist in Docker volumes.

## Code signing

Unsigned builds work, but users see a warning on first launch. Signing needs certificates that
belong to the publisher:

### macOS: Developer ID + notarisation

Requires a paid Apple Developer Program membership. An "Apple Development" certificate is not
enough: it only runs on your own registered Macs and cannot be notarised.

1. In Xcode → Settings → Accounts → Manage Certificates, add a **Developer ID Application**
   certificate.
2. Create an app-specific password at <https://account.apple.com>.
3. Build with:

```sh
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID=you@example.com APPLE_PASSWORD=app-specific-password APPLE_TEAM_ID=TEAMID
```

Tauri signs with the hardened runtime and notarises and staples the app. The bundled `node` binary
must be signed with the same identity. Run
`codesign -f -s "$APPLE_SIGNING_IDENTITY" -o runtime --entitlements node.entitlements node-universal`
before staging, with `com.apple.security.cs.allow-jit`,
`com.apple.security.cs.allow-unsigned-executable-memory` and
`com.apple.security.cs.disable-library-validation` set to true.

Without signing, users open the app once, then click **Open Anyway** in System Settings → Privacy &
Security (right-click → Open no longer works on macOS 15 and later), or run
`xattr -cr "/Applications/QA Studio.app"`.

### Windows: Microsoft Store (free)

The Store signs MSIX packages itself. Build the package with `.github/workflows/msix.yml` and follow
[MICROSOFT_STORE.md](MICROSOFT_STORE.md).

### Windows: SignPath Foundation (free for open source)

Not approved yet: SignPath asks for more public adoption first. Reapply once the project has it.

QA Studio is MIT-licensed, so its Windows builds can be signed for free by
[SignPath Foundation](https://signpath.org/). The certificate is issued to SignPath Foundation, so
Windows shows it as the publisher. Signing only works for builds made by GitHub Actions from this
repository, so the signed installer comes from
[`.github/workflows/windows-release.yml`](../.github/workflows/windows-release.yml), not from the
local cross-build.

**One-time setup**

1. Apply at <https://signpath.org/apply> with the repository URL. The project must stay open source,
   and everyone with access needs multi-factor authentication on GitHub and SignPath.
2. Once approved, in SignPath:
   - install the SignPath GitHub app on the repository and add GitHub Actions as a trusted build
     system;
   - create two artifact configurations: **`app-exe`** (a zip holding `qa-studio.exe`, sign the PE
     file) and **`installer`** (a zip holding `QA-Studio-Windows-x64-setup.exe`, sign the PE file);
   - note the signing policy slug (usually `release-signing`). Each request on it is approved by
     hand in SignPath;
   - create a CI user and copy its API token.
3. In the GitHub repository settings → Secrets and variables → Actions:
   - secret `SIGNPATH_API_TOKEN`;
   - variables `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG`.

**Each release**

- Pushing a `v*` tag, or running the workflow by hand with `release_tag`, builds on Windows, signs
  `qa-studio.exe`, builds the installer around it, signs the installer, checks both signatures and
  attaches `QA-Studio-Windows-x64-setup.exe` to the release (replacing an unsigned one and updating
  `SHA256SUMS.txt`).
- Approve the two signing requests in SignPath while the workflow waits.
- Release notes of signed releases must include: _Free code signing provided by SignPath.io,
  certificate by SignPath Foundation._ The policy is in
  [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md).

Without the secret, the workflow still builds and keeps an unsigned installer as a workflow
artifact, which is a quick way to check the Windows build itself.

Without signing, SmartScreen shows "Windows protected your PC" → More info → Run anyway, and
Windows 11 Smart App Control blocks the app outright.

### Linux

Packages are not normally signed. The AppImage can be marked executable and run directly.
