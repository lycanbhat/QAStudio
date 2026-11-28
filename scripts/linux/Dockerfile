# Builds the Linux installers (.deb, .rpm, .AppImage) in a clean Ubuntu container.
# Used by scripts/build-linux.sh; the repo is copied in from `git archive`.
FROM --platform=linux/amd64 ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential curl wget file ca-certificates git xz-utils pkg-config \
      libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
      patchelf rpm desktop-file-utils fuse libfuse2 \
    && rm -rf /var/lib/apt/lists/*

ARG NODE_VERSION=24.15.0
RUN curl -fsSL https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz \
      | tar -xJ -C /usr/local --strip-components=1
ARG PNPM_VERSION=12.10.1
RUN npm install -g pnpm@${PNPM_VERSION}

ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable

ENV APPIMAGE_EXTRACT_AND_RUN=1 CI=true
WORKDIR /src

# Under amd64 emulation (Apple Silicon) AppImages with the "AI\x02" magic bytes at offset 8 fail
# with "Exec format error". Pre-fetch the AppImage plugin Tauri uses and zero those bytes.
RUN mkdir -p /root/.cache/tauri \
    && curl -fsSL -o /root/.cache/tauri/linuxdeploy-plugin-appimage.AppImage \
       https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-x86_64.AppImage \
    && dd if=/dev/zero bs=1 count=3 seek=8 conv=notrunc of=/root/.cache/tauri/linuxdeploy-plugin-appimage.AppImage \
    && chmod +x /root/.cache/tauri/linuxdeploy-plugin-appimage.AppImage
