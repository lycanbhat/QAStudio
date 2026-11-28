#!/usr/bin/env bash
# Build the Linux x64 installers in Docker from the current commit.
# Output: target/linux/{deb,rpm,appimage}/
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/target/linux"
image=qastudio-linux-build

docker build --platform linux/amd64 -t "$image" "$root/scripts/linux"
mkdir -p "$out"
git -C "$root" archive --format=tar HEAD | docker run --rm -i --platform linux/amd64 \
  -v "$out:/out" -v qastudio-linux-cargo:/usr/local/cargo/registry -v qastudio-linux-target:/target \
  -e CARGO_TARGET_DIR=/target "$image" bash -euo pipefail -c '
    tar -x
    pnpm install --frozen-lockfile
    node scripts/package-sidecar.ts
    cd apps/desktop
    pnpm tauri build --bundles deb,rpm,appimage --config src-tauri/tauri.bundle.json
    rm -rf /out/*
    cp -r /target/release/bundle/deb /target/release/bundle/rpm /target/release/bundle/appimage /out/
  '
echo "Linux installers in $out"
