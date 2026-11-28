# Releasing QA Studio

All three installers can be built from a Mac. The version is set in `Cargo.toml`
(`[workspace.package]`), `apps/desktop/src-tauri/tauri.conf.json` and the `package.json` files.

| Platform          | Output                                                                          | How                               |
| ----------------- | ------------------------------------------------------------------------------- | --------------------------------- |
| macOS (universal) | `target/universal-apple-darwin/release/bundle/dmg/QA Studio_<v>_universal.dmg`  | see below                         |
| Windows x64       | `target/x86_64-pc-windows-msvc/release/bundle/nsis/QA Studio_<v>_x64-setup.exe` | `pnpm -C apps/desktop build:win`  |
| Linux x64         | `target/linux/{deb,rpm,appimage}/`                                              | `scripts/build-linux.sh` (Docker) |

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

Without signing, users open it with right-click → Open, or run
`xattr -cr "/Applications/QA Studio.app"`.

### Windows: Authenticode

Requires a code-signing certificate from a CA (an OV/EV certificate on a hardware token or a cloud
HSM, or Azure Trusted Signing). Set `bundle.windows.signCommand` in `tauri.conf.json` to a
command that signs `%1`, for example `osslsigncode` or `relic` when cross-building from macOS.
Without signing, SmartScreen shows "Windows protected your PC" → More info → Run anyway.

### Linux

Packages are not normally signed. The AppImage can be marked executable and run directly.
