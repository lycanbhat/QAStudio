//! Runs the sample project (`examples/demo-project`) end to end: real sidecar,
//! real Chromium, real demo site, SQLite store. Skipped when `node` is missing.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use qa_core::project::Project;
use qa_core::runner::{
    BoxFuture, DebugCommand, DebugOptions, HeadlessProvider, PauseReason, RunEvent, RunRequest, RunTest,
    SessionProvider, SessionSpec, start_run,
};
use qa_core::store::{Status, Store};
use qa_core::vars::Vars;
use qa_core::{CoreError, CoreEvent, Sidecar, SidecarConfig, SidecarStatus};
use qa_protocol::{BrowserName, TestCase};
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

/// Counts sessions opened through the real headless provider.
struct Counting {
    inner: HeadlessProvider,
    opened: Mutex<Vec<String>>,
}

impl SessionProvider for Counting {
    fn open_session<'a>(&'a self, spec: &'a SessionSpec) -> BoxFuture<'a, Result<String, CoreError>> {
        Box::pin(async move {
            let id = self.inner.open_session(spec).await?;
            self.opened.lock().unwrap().push(id.clone());
            Ok(id)
        })
    }
    fn release_session<'a>(&'a self, session_id: &'a str) -> BoxFuture<'a, ()> {
        self.inner.release_session(session_id)
    }
    fn finish(&self) -> BoxFuture<'_, ()> {
        self.inner.finish()
    }
}

fn counting(sidecar: &Sidecar) -> Arc<Counting> {
    Arc::new(Counting { inner: HeadlessProvider::new(sidecar.clone()), opened: Mutex::new(vec![]) })
}

async fn start_sidecar() -> Sidecar {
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
    sidecar
}

fn skip() -> bool {
    std::env::var_os("QASTUDIO_SKIP_E2E").is_some()
}

fn case(json: serde_json::Value) -> TestCase {
    serde_json::from_value(json).unwrap()
}

fn entry(id: &str) -> qa_core::project::TestEntry {
    qa_core::project::TestEntry {
        id: id.into(),
        title: id.into(),
        path: format!("tests/{id}.test.yaml"),
        folders: vec![],
        tags: vec![],
        priority: None,
        kind: "automated".into(),
        step_count: 0,
        requirements: vec![],
        owner: None,
        archived: false,
        custom: Default::default(),
        error: None,
    }
}

fn adhoc_request(tests: Vec<RunTest>, base: &str, artifacts: &std::path::Path) -> RunRequest {
    RunRequest {
        name: "adhoc".into(),
        tests,
        browser: BrowserName::Chromium,
        viewport: (1000, 700),
        emulation: None,
        base_url: Some(base.into()),
        default_timeout_ms: 3000,
        highlight_ms: 0,
        screenshots: qa_protocol::ScreenshotMode::Never,
        artifacts_root: artifacts.to_path_buf(),
        trigger: "test".into(),
        created_by: "t".into(),
        vars: Vars::new(),
        workers: 1,
        retries: 0,
        debug: None,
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
    assert_eq!(project.tests.len(), 9, "{:?}", project.tests);
    assert!(project.tests.iter().all(|t| t.error.is_none()), "{:?}", project.tests);

    let sidecar = start_sidecar().await;

    let store = Store::open(&project.db_path()).await.unwrap();
    let ids: Vec<String> = project.tests.iter().map(|e| e.id.clone()).collect();
    let tests = RunTest::prepare(&project, &ids).unwrap();
    let mut req = RunRequest::for_project(&project, "All tests".into(), tests);
    req.base_url = Some(demo.1.clone());
    req.workers = 3; // parallel: same results as a serial run
    let provider = counting(&sidecar);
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
    assert!(matches!(events.first(), Some(RunEvent::RunStarted { tests, .. }) if tests.len() == 10));
    assert!(matches!(
        events.last(),
        Some(RunEvent::RunFinished { status: Status::Failed, passed: 8, failed: 1, skipped: 1, .. })
    ));

    // Persisted results.
    let d = store.run_detail(&run_id).await.unwrap();
    assert_eq!((d.run.passed, d.run.failed, d.run.skipped), (8, 1, 1));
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
    // Data-driven: one result per row, variables and setVariable resolved.
    let rows: Vec<_> = d.tests.iter().filter(|t| t.test_id == "TC-0010").collect();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|t| t.status == Status::Passed), "{rows:?}");
    assert!(rows[0].title.ends_with("[#1 email=ada@example.com]"), "{}", rows[0].title);
    assert_eq!(provider.opened.lock().unwrap().len(), 9, "manual test opens no session");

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
    let sidecar = start_sidecar().await;
    let store = Store::in_memory().await.unwrap();
    let tests: Vec<RunTest> = ["TC-0001", "TC-0003", "TC-0005"]
        .iter()
        .map(|id| {
            let (entry, case) = project.load_test(id).unwrap();
            RunTest { entry, case, iteration: None }
        })
        .collect();
    let mut req = RunRequest::for_project(&project, "x".into(), tests);
    req.base_url = Some(demo.1.clone());
    req.highlight_ms = 400; // slow enough to stop mid-test
    let provider = counting(&sidecar);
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

#[tokio::test(flavor = "multi_thread")]
async fn variables_data_rows_and_retries() {
    if skip() {
        return;
    }
    let Some(demo) = start_demo() else { return };
    let sidecar = start_sidecar().await;
    let store = Store::in_memory().await.unwrap();
    let tmp = tempfile::tempdir().unwrap();

    // Variables: env layer + secret + fakers + captured values + data rows.
    let login = case(serde_json::json!({
        "schemaVersion": 1, "id": "V", "title": "Login with variables",
        "variables": {"loginPath": "/login.html"},
        "steps": [
            {"id": "go", "action": "navigate", "value": "{{loginPath}}"},
            {"id": "email", "action": "fill", "target": {"by": "label", "text": "Email"}, "value": "{{email}}"},
            {"id": "pw", "action": "fill", "target": {"by": "label", "text": "Password"}, "value": "{{password}}"},
            {"id": "go2", "action": "click", "target": {"by": "role", "role": "button", "name": "Sign in"}},
            {"id": "check", "action": "assert", "assert": {"type": "titleContains", "value": "{{expectTitle}}"}},
            {"id": "grab", "action": "setVariable", "target": {"by": "role", "role": "heading"}, "options": {"variable": "greeting"}},
            {"id": "echo", "action": "evaluate", "value": "'{{greeting}}'.toUpperCase()", "options": {"variable": "loud"}},
            {"id": "use", "action": "assert", "target": {"by": "role", "role": "heading"}, "assert": {"type": "textEquals", "value": "{{greeting}}", "ignoreCase": true}}
        ]
    }));
    let rows: Vec<qa_core::data::Row> = vec![
        [("email", "ada@example.com"), ("expectTitle", "Dashboard")]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        [("email", "wrong@example.com"), ("expectTitle", "Dashboard")]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    ];
    let tests: Vec<RunTest> = rows
        .into_iter()
        .enumerate()
        .map(|(i, r)| RunTest { entry: entry("V"), case: login.clone(), iteration: Some((i, r)) })
        .collect();
    let mut req = adhoc_request(tests, &demo.1, tmp.path());
    req.vars.extend([("unused", "x")]);
    req.vars.set_secret("password", "lovelace");
    let (etx, _erx) = mpsc::unbounded_channel();
    let h = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req, etx).await.unwrap();
    let run_id = h.run_id.clone();
    assert_eq!(h.wait().await, Status::Failed);
    let d = store.run_detail(&run_id).await.unwrap();
    assert_eq!(d.tests[0].title, "Login with variables [#1 email=ada@example.com]");
    assert_eq!(d.tests[0].status, Status::Passed, "{:?}", d.tests[0].steps);
    // Row 2 signs in with the wrong email: the title check fails; the secret never shows.
    let bad = &d.tests[1];
    assert_eq!(bad.status, Status::Failed);
    let failed = bad.steps.iter().find(|s| s.status == Status::Failed).unwrap();
    assert_eq!(failed.step_id, "check");
    assert!(!format!("{:?}", bad.steps).contains("lovelace"));

    // Missing variable: a clear invalidStep failure.
    let missing = case(serde_json::json!({"schemaVersion": 1, "id": "M", "title": "M",
        "steps": [{"id": "a", "action": "navigate", "value": "{{nowhere}}"}]}));
    let (etx, _erx) = mpsc::unbounded_channel();
    let h = start_run(
        sidecar.clone(),
        store.clone(),
        counting(&sidecar),
        adhoc_request(
            vec![RunTest { entry: entry("M"), case: missing, iteration: None }],
            &demo.1,
            tmp.path(),
        ),
        etx,
    )
    .await
    .unwrap();
    let id = h.run_id.clone();
    h.wait().await;
    let s = &store.run_detail(&id).await.unwrap().tests[0].steps[0];
    assert_eq!(s.error_kind.as_deref(), Some("invalidStep"));
    assert!(
        s.error_message.as_deref().unwrap().contains("unknown variable {{nowhere}}"),
        "{:?}",
        s.error_message
    );

    // Retries: passes on the second attempt; counts use the final attempt.
    let flaky = case(serde_json::json!({"schemaVersion": 1, "id": "F", "title": "Flaky",
        "steps": [{"id": "a", "action": "navigate", "value": "/flaky/{{$uuid}}-fixed"},
                  {"id": "b", "action": "assert", "assert": {"type": "titleEquals", "value": "Flaky ok", "timeoutMs": 300}}]}));
    // Same URL for both attempts: resolve the uuid once via a test variable.
    let mut flaky = flaky;
    flaky.variables.insert("key".into(), "k1".into());
    flaky.steps[0].value = Some("/flaky/{{key}}".into());
    let mut req =
        adhoc_request(vec![RunTest { entry: entry("F"), case: flaky, iteration: None }], &demo.1, tmp.path());
    req.retries = 2;
    let (etx, mut erx) = mpsc::unbounded_channel();
    let h = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req, etx).await.unwrap();
    let id = h.run_id.clone();
    assert_eq!(h.wait().await, Status::Passed);
    let mut retried = false;
    while let Ok(e) = erx.try_recv() {
        if matches!(e, RunEvent::TestRetrying { attempt: 2, .. }) {
            retried = true;
        }
    }
    assert!(retried);
    let d = store.run_detail(&id).await.unwrap();
    assert_eq!(
        d.tests.iter().map(|t| (t.attempt, t.status)).collect::<Vec<_>>(),
        vec![(1, Status::Failed), (2, Status::Passed)]
    );
    assert_eq!((d.run.passed, d.run.failed), (1, 0));
    sidecar.shutdown().await;
    drop(demo);
}

#[tokio::test(flavor = "multi_thread")]
async fn debugger_breakpoints_steps_and_retry() {
    if skip() {
        return;
    }
    let Some(demo) = start_demo() else { return };
    let sidecar = start_sidecar().await;
    let store = Store::in_memory().await.unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let t = case(serde_json::json!({"schemaVersion": 1, "id": "D", "title": "Debug me", "steps": [
        {"id": "go", "action": "navigate", "value": "/"},
        {"id": "click", "action": "click", "target": {"by": "testId", "testId": "increment"}},
        {"id": "typo", "action": "assert", "target": {"by": "testId", "testId": "count"}, "assert": {"type": "textEquals", "value": "9", "timeoutMs": 200}},
        {"id": "after", "action": "click", "target": {"by": "testId", "testId": "increment"}}
    ]}));
    let mut req =
        adhoc_request(vec![RunTest { entry: entry("D"), case: t, iteration: None }], &demo.1, tmp.path());
    req.debug =
        Some(DebugOptions { breakpoints: vec!["click".into()], pause_on_failure: true, start_at: None });
    let (etx, mut erx) = mpsc::unbounded_channel();
    let h = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req, etx).await.unwrap();
    let id = h.run_id.clone();
    async fn pause(erx: &mut mpsc::UnboundedReceiver<RunEvent>) -> (u32, PauseReason) {
        loop {
            match tokio::time::timeout(Duration::from_secs(20), erx.recv()).await.unwrap() {
                Some(RunEvent::Paused { step_index, reason, .. }) => return (step_index, reason),
                Some(_) => {}
                None => panic!("run ended without pausing"),
            }
        }
    }
    assert_eq!(pause(&mut erx).await, (1, PauseReason::Breakpoint));
    h.debug(DebugCommand::Step); // run "click", pause before "typo"
    assert_eq!(pause(&mut erx).await, (2, PauseReason::Stepping));
    h.debug(DebugCommand::Resume);
    assert_eq!(pause(&mut erx).await, (2, PauseReason::Failed));
    // Fix the expected value and retry the failed step in place.
    let fixed = serde_json::json!({"id": "typo", "action": "assert", "target": {"by": "testId", "testId": "count"},
        "assert": {"type": "textEquals", "value": "1"}});
    h.debug(DebugCommand::Retry { step_json: Some(fixed.to_string()) });
    assert_eq!(h.wait().await, Status::Passed);
    let d = store.run_detail(&id).await.unwrap();
    let st = &d.tests[0].steps;
    assert_eq!(
        st.iter().map(|s| (s.step_id.as_str(), s.status)).collect::<Vec<_>>(),
        vec![
            ("go", Status::Passed),
            ("click", Status::Passed),
            ("typo", Status::Passed),
            ("after", Status::Passed)
        ]
    );
    sidecar.shutdown().await;
    drop(demo);
}
