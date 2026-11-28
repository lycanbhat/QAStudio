//! Integration tests against the real Node sidecar and Chromium.
//! Skipped (with a message) when `node` is not on PATH or QASTUDIO_SKIP_E2E is set.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::num::NonZeroU64;
use std::path::PathBuf;
use std::time::Duration;

use qa_core::{CoreEvent, Sidecar, SidecarConfig, SidecarStatus};
use qa_protocol::{
    BrowserLaunchParams, BrowserName, PageNavigateParams, ScreencastStartParams, SessionCreateParams,
    SystemPingParams, Viewport,
};
use tokio::sync::mpsc;

fn sidecar_script() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../sidecar/src/index.ts")
}

fn skip() -> bool {
    if std::env::var_os("QASTUDIO_SKIP_E2E").is_some() {
        return true;
    }
    if std::process::Command::new("node").arg("--version").output().is_err() {
        eprintln!("node not found; skipping sidecar integration test");
        return true;
    }
    false
}

fn nz(n: u64) -> NonZeroU64 {
    NonZeroU64::new(n).unwrap()
}

fn config() -> SidecarConfig {
    let mut cfg = SidecarConfig::new("node", sidecar_script().to_string_lossy());
    cfg.ping_interval = Duration::from_millis(300);
    cfg.client_name = "qa-core-test".into();
    cfg
}

async fn wait_status(
    rx: &mut mpsc::UnboundedReceiver<CoreEvent>,
    want: SidecarStatus,
) -> qa_core::StatusInfo {
    tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(ev) = rx.recv().await {
            if let CoreEvent::Status(s) = ev
                && s.status == want
            {
                return s;
            }
        }
        panic!("event channel closed before {want:?}");
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {want:?}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn starts_streams_frames_restarts_after_crash_and_shuts_down() {
    if skip() {
        return;
    }
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sidecar = Sidecar::start(config(), tx, &tokio::runtime::Handle::current());

    let ready = wait_status(&mut rx, SidecarStatus::Ready).await;
    assert!(ready.playwright_version.is_some());
    let pid = ready.pid.expect("pid");

    sidecar.call(&SystemPingParams {}).await.unwrap();

    // Live screencast of a page.
    let b = sidecar
        .call(&BrowserLaunchParams { browser: BrowserName::Chromium, headless: Some(true) })
        .await
        .unwrap();
    let s = sidecar
        .call(&SessionCreateParams {
            browser_id: b.browser_id,
            viewport: Viewport { width: nz(800), height: nz(600) },
            device_scale_factor: None,
            emulation: None,
            record_video_dir: None,
            storage_state_path: None,
            mocks: vec![],
        })
        .await
        .unwrap();
    let mut frames = sidecar.frames();
    let st = sidecar
        .call(&ScreencastStartParams {
            session_id: s.session_id.clone(),
            quality: Some(nz(50)),
            max_width: None,
            max_height: None,
        })
        .await
        .unwrap();
    sidecar
        .call(&PageNavigateParams {
            session_id: s.session_id.clone(),
            url: "data:text/html,<h1 style='font-size:80px'>Hello QA Studio</h1>".into(),
            wait_until: None,
            timeout_ms: None,
        })
        .await
        .unwrap();
    let frame = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            frames.changed().await.unwrap();
            if let Some(f) = frames.borrow_and_update().clone() {
                return f;
            }
        }
    })
    .await
    .expect("a frame");
    assert_eq!(frame.header.stream_id, st.stream_id);
    assert_eq!(frame.header.device_width, 800.0);

    // Sidecar notifications arrive as events.
    let saw_nav = tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(ev) = rx.recv().await {
            if let CoreEvent::Notification(n) = ev
                && n.method == "page.navigated"
            {
                return true;
            }
        }
        false
    })
    .await
    .unwrap_or(false);
    assert!(saw_nav, "expected page.navigated");

    // Crash: kill -9 the sidecar; the supervisor must bring it back.
    std::process::Command::new("kill").args(["-9", &pid.to_string()]).status().unwrap();
    let restarted = wait_status(&mut rx, SidecarStatus::Ready).await;
    assert_ne!(restarted.pid, Some(pid));
    assert_eq!(restarted.restarts, 1);
    sidecar.call(&SystemPingParams {}).await.unwrap();

    // Manual restart.
    sidecar.restart();
    wait_status(&mut rx, SidecarStatus::Restarting).await;
    let again = wait_status(&mut rx, SidecarStatus::Ready).await;
    assert_eq!(again.restarts, 2);

    sidecar.shutdown().await;
    assert_eq!(sidecar.status().status, SidecarStatus::Stopped);
    assert!(sidecar.call(&SystemPingParams {}).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn gives_up_when_sidecar_cannot_start() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let mut cfg = SidecarConfig::new("/definitely/not/node", "x.js");
    cfg.restart.max_restarts = 2;
    cfg.restart.base_delay = Duration::from_millis(10);
    let sidecar = Sidecar::start(cfg, tx, &tokio::runtime::Handle::current());
    let failed = wait_status(&mut rx, SidecarStatus::Failed).await;
    assert!(failed.message.unwrap_or_default().contains("could not start"));
    assert!(matches!(
        sidecar.call(&SystemPingParams {}).await,
        Err(qa_core::CoreError::SidecarUnavailable(_))
    ));
    sidecar.shutdown().await;
}
