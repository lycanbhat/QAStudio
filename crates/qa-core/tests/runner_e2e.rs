//! Runs the sample project (`examples/demo-project`) end to end: real sidecar,
//! real Chromium, real demo site, SQLite store. Skipped when `node` is missing.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use qa_core::project::Project;
use qa_core::runner::{BoxFuture, RunEvent, RunRequest, RunTest, SessionProvider, start_run};
use qa_core::store::{Status, Store};
use qa_core::{CoreError, CoreEvent, Sidecar, SidecarConfig, SidecarStatus};
use qa_protocol::{BrowserLaunchParams, BrowserName, SessionCloseParams, SessionCreateParams, Viewport};
use tokio::sync::mpsc;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

struct Demo(Child, String);
impl Drop for Demo {
    fn drop(&mut self) {
        let _ = self.0.kill();
    }
}

fn start_demo() -> Option<Demo> {
    let mut child = Command::new("node")
        .arg(repo().join("demo-app/server.ts"))
        .arg("0")
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take()?).read_line(&mut line).ok()?;
    let url = line.trim().strip_prefix("demo app at ")?.to_string();
    Some(Demo(child, url))
}

/// Headless provider: one browser, a fresh session per test, closed after.
struct Provider {
    sidecar: Sidecar,
    browser: tokio::sync::Mutex<Option<String>>,
    opened: Mutex<Vec<String>>,
}

impl SessionProvider for Provider {
    fn open_session(
        &self,
        browser: BrowserName,
        viewport: (u32, u32),
    ) -> BoxFuture<'_, Result<String, CoreError>> {
        Box::pin(async move {
            let mut b = self.browser.lock().await;
            if b.is_none() {
                let r = self.sidecar.call(&BrowserLaunchParams { browser, headless: Some(true) }).await?;
                *b = Some(r.browser_id);
            }
            let s = self
                .sidecar
                .call(&SessionCreateParams {
                    browser_id: b.clone().unwrap(),
                    viewport: Viewport {
                        width: (u64::from(viewport.0)).try_into().unwrap(),
                        height: (u64::from(viewport.1)).try_into().unwrap(),
                    },
                    device_scale_factor: None,
                    emulation: None,
                })
                .await?;
            self.opened.lock().unwrap().push(s.session_id.clone());
            Ok(s.session_id)
        })
    }
    fn release_session<'a>(&'a self, session_id: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let _ = self.sidecar.call(&SessionCloseParams { session_id: session_id.into() }).await;
        })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_the_demo_project() {
    if std::env::var_os("QASTUDIO_SKIP_E2E").is_some() {
        return;
    }
    let Some(demo) = start_demo() else {
        eprintln!("node not available; skipping");
        return;
    };

    // Copy the project so the run history doesn't land in the repo.
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("demo-project");
    copy_dir(&repo().join("examples/demo-project"), &root);
    let project = Project::open(&root).unwrap();
    assert_eq!(project.tests.len(), 8, "{:?}", project.tests);
    assert!(project.tests.iter().all(|t| t.error.is_none()), "{:?}", project.tests);

    let (tx, mut core_rx) = mpsc::unbounded_channel();
    let sidecar = Sidecar::start(
        SidecarConfig::new("node", repo().join("sidecar/src/index.ts").to_string_lossy()),
        tx,
        &tokio::runtime::Handle::current(),
    );
    while let Some(ev) = core_rx.recv().await {
        if let CoreEvent::Status(s) = ev
            && s.status == SidecarStatus::Ready
        {
            break;
        }
    }

    let store = Store::open(&project.db_path()).await.unwrap();
    let tests: Vec<RunTest> = project
        .tests
        .iter()
        .map(|e| {
            let (entry, case) = project.load_test(&e.id).unwrap();
            RunTest { entry, case }
        })
        .collect();
    let mut req = RunRequest::for_project(&project, "All tests".into(), tests);
    req.base_url = Some(demo.1.clone());
    let provider = Arc::new(Provider {
        sidecar: sidecar.clone(),
        browser: Default::default(),
        opened: Default::default(),
    });
    let (etx, mut erx) = mpsc::unbounded_channel();
    let handle = start_run(sidecar.clone(), store.clone(), provider.clone(), req, etx).await.unwrap();
    let run_id = handle.run_id.clone();
    let status = tokio::time::timeout(Duration::from_secs(120), handle.wait()).await.unwrap();
    assert_eq!(status, Status::Failed, "TC-0006 fails on purpose");

    // Event stream shape.
    let mut events = Vec::new();
    while let Ok(e) = erx.try_recv() {
        events.push(e);
    }
    assert!(matches!(events.first(), Some(RunEvent::RunStarted { tests, .. }) if tests.len() == 8));
    assert!(matches!(
        events.last(),
        Some(RunEvent::RunFinished { status: Status::Failed, passed: 6, failed: 1, skipped: 1, .. })
    ));

    // Persisted results.
    let d = store.run_detail(&run_id).await.unwrap();
    assert_eq!((d.run.passed, d.run.failed, d.run.skipped), (6, 1, 1));
    let by_id = |id: &str| d.tests.iter().find(|t| t.test_id == id).unwrap();
    // Hybrid: automated steps ran, manual steps were skipped.
    let hybrid = by_id("TC-0009");
    assert_eq!(hybrid.status, Status::Passed);
    assert_eq!(hybrid.steps.iter().filter(|s| s.skip_reason.as_deref() == Some("manual step")).count(), 2);
    let fail = by_id("TC-0006");
    assert_eq!(fail.status, Status::Failed);
    let unread = fail.steps.iter().find(|s| s.step_id == "unread").unwrap();
    assert_eq!(unread.error_kind.as_deref(), Some("assertion"));
    assert_eq!(unread.expected.as_deref(), Some("text equals \"5\""));
    assert_eq!(unread.actual.as_deref(), Some("\"3\""));
    assert!(std::path::Path::new(unread.screenshot_path.as_deref().unwrap()).exists());
    let after = fail.steps.iter().find(|s| s.step_id == "logout").unwrap();
    assert_eq!((after.status, after.skip_reason.as_deref()), (Status::Skipped, Some("previous step failed")));

    let login = by_id("TC-0001");
    assert_eq!(login.status, Status::Passed);
    assert_eq!(login.steps.len(), 7);
    assert!(login.steps.iter().any(|s| s.label == "Fill field \"Password\" with \"••••••\""));
    let form = by_id("TC-0003");
    assert!(form.steps.iter().find(|s| s.step_id == "send").unwrap().screenshot_path.is_some());
    assert_eq!(by_id("TC-0007").status, Status::Skipped);
    assert_eq!(provider.opened.lock().unwrap().len(), 7, "manual test opens no session");

    sidecar.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_the_run_quickly() {
    if std::env::var_os("QASTUDIO_SKIP_E2E").is_some() {
        return;
    }
    let Some(demo) = start_demo() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("p");
    copy_dir(&repo().join("examples/demo-project"), &root);
    let project = Project::open(&root).unwrap();
    let (tx, mut core_rx) = mpsc::unbounded_channel();
    let sidecar = Sidecar::start(
        SidecarConfig::new("node", repo().join("sidecar/src/index.ts").to_string_lossy()),
        tx,
        &tokio::runtime::Handle::current(),
    );
    while let Some(ev) = core_rx.recv().await {
        if matches!(ev, CoreEvent::Status(ref s) if s.status == SidecarStatus::Ready) {
            break;
        }
    }
    let store = Store::in_memory().await.unwrap();
    let tests: Vec<RunTest> = ["TC-0001", "TC-0003", "TC-0005"]
        .iter()
        .map(|id| {
            let (entry, case) = project.load_test(id).unwrap();
            RunTest { entry, case }
        })
        .collect();
    let mut req = RunRequest::for_project(&project, "x".into(), tests);
    req.base_url = Some(demo.1.clone());
    req.highlight_ms = 400; // slow enough to stop mid-test
    let provider = Arc::new(Provider {
        sidecar: sidecar.clone(),
        browser: Default::default(),
        opened: Default::default(),
    });
    let (etx, mut erx) = mpsc::unbounded_channel();
    let handle = start_run(sidecar.clone(), store.clone(), provider, req, etx).await.unwrap();
    // Wait for the second step to start, then stop.
    loop {
        if let Some(RunEvent::StepStarted { step_index: 2, .. }) = erx.recv().await {
            break;
        }
    }
    handle.stop();
    let run_id = handle.run_id.clone();
    let status = tokio::time::timeout(Duration::from_secs(10), handle.wait()).await.expect("stops promptly");
    assert_eq!(status, Status::Stopped);
    let d = store.run_detail(&run_id).await.unwrap();
    assert_eq!(d.run.status, Status::Stopped);
    assert_eq!(d.tests[0].status, Status::Stopped);
    assert!(d.tests[0].steps.iter().any(|s| s.status == Status::Stopped));
    assert_eq!(d.tests[0].steps.len(), 7, "remaining steps recorded as skipped");
    assert!(d.tests[1..].iter().all(|t| t.status == Status::Stopped));
    sidecar.shutdown().await;
}

/// Files under `dir` that Git knows about (tracked or staged), so local
/// experiments in the sample project don't change test results.
fn tracked(dir: &std::path::Path) -> Option<std::collections::HashSet<std::path::PathBuf>> {
    let out = Command::new("git").arg("-C").arg(dir).args(["ls-files", "-z", "."]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(
        String::from_utf8_lossy(&out.stdout)
            .split('\0')
            .filter(|s| !s.is_empty())
            .map(|s| dir.join(s))
            .collect(),
    )
}

fn copy_dir(from: &std::path::Path, to: &std::path::Path) {
    let known = tracked(from);
    for entry in walkdir::WalkDir::new(from) {
        let entry = entry.unwrap();
        let rel = entry.path().strip_prefix(from).unwrap();
        if rel.starts_with(".qastudio") {
            continue;
        }
        if entry.file_type().is_file() && known.as_ref().is_some_and(|k| !k.contains(entry.path())) {
            continue;
        }
        let dest = to.join(rel);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&dest).unwrap();
        } else {
            std::fs::copy(entry.path(), &dest).unwrap();
        }
    }
}
