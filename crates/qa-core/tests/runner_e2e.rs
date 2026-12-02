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
    fn release_session<'a>(&'a self, session_id: &'a str, close: bool) -> BoxFuture<'a, Option<String>> {
        self.inner.release_session(session_id, close)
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
        video: qa_protocol::ScreenshotMode::Never,
        trace: qa_protocol::ScreenshotMode::Never,
        dom_snapshot_on_failure: false,
        artifacts_root: artifacts.to_path_buf(),
        baselines_dir: artifacts.join("baselines"),
        auth_dir: artifacts.join("auth"),
        mocks: vec![],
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
    assert_eq!(project.tests.len(), 10, "{:?}", project.tests);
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
    assert!(matches!(events.first(), Some(RunEvent::RunStarted { tests, .. }) if tests.len() == 11));
    assert!(matches!(
        events.last(),
        Some(RunEvent::RunFinished { status: Status::Failed, passed: 9, failed: 1, skipped: 1, .. })
    ));

    // Persisted results.
    let d = store.run_detail(&run_id).await.unwrap();
    assert_eq!((d.run.passed, d.run.failed, d.run.skipped), (9, 1, 1));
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
    // iframe + shadow DOM
    let frames = by_id("TC-0011");
    assert_eq!(frames.status, Status::Passed, "{frames:?}");
    let form = by_id("TC-0003");
    assert!(form.steps.iter().find(|s| s.step_id == "send").unwrap().screenshot_path.is_some());
    assert_eq!(by_id("TC-0007").status, Status::Skipped);
    // Data-driven: one result per row, variables and setVariable resolved.
    let rows: Vec<_> = d.tests.iter().filter(|t| t.test_id == "TC-0010").collect();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|t| t.status == Status::Passed), "{rows:?}");
    assert!(rows[0].title.ends_with("[#1 email=ada@example.com]"), "{}", rows[0].title);
    assert_eq!(provider.opened.lock().unwrap().len(), 10, "manual test opens no session");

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

#[tokio::test(flavor = "multi_thread")]
async fn evidence_mocks_and_auth_reuse() {
    if skip() {
        return;
    }
    let Some(demo) = start_demo() else {
        return;
    };
    let sidecar = start_sidecar().await;
    let store = Store::in_memory().await.unwrap();
    let tmp = tempfile::tempdir().unwrap();

    // Test 1: log in / store localStorage + saveAuth "user".
    let t1 = case(serde_json::json!({
        "schemaVersion": 1,
        "id": "AUTH-SAVE",
        "title": "Save auth",
        "saveAuth": "user",
        "steps": [
            {"id": "go", "action": "navigate", "value": "/"},
            {"id": "set", "action": "evaluate", "value": "localStorage.setItem('sessionUser', 'ada')"}
        ]
    }));
    // Test 2: reuse "user" auth, mock a JSON endpoint, capture console + DOM snapshot + trace + video + HAR on failure.
    let t2 = case(serde_json::json!({
        "schemaVersion": 1,
        "id": "EVID-FAIL",
        "title": "Evidence on failure",
        "useAuth": "user",
        "mocks": [{
            "url": "**/mocked.json",
            "method": "GET",
            "status": 200,
            "contentType": "application/json",
            "body": "{\"ok\":true}"
        }],
        "steps": [
            {"id": "go", "action": "navigate", "value": "/"},
            {"id": "check-auth", "action": "evaluate", "value": "localStorage.getItem('sessionUser')", "options": {"variable": "u"}},
            {"id": "log", "action": "evaluate", "value": "console.log('evidence-log', 'hi'); fetch('/mocked.json');"},
            {"id": "var-ok", "action": "setVariable", "value": "{{u}}", "options": {"variable": "u2"}},
            {"id": "fail", "action": "assert", "target": {"by": "css", "selector": "h1"}, "assert": {"type": "textEquals", "value": "never-matches", "timeoutMs": 150}}
        ]
    }));
    let mut req = adhoc_request(
        vec![
            RunTest { entry: entry("AUTH-SAVE"), case: t1, iteration: None },
            RunTest { entry: entry("EVID-FAIL"), case: t2, iteration: None },
        ],
        &demo.1,
        tmp.path(),
    );
    req.video = qa_protocol::ScreenshotMode::OnFailure;
    req.trace = qa_protocol::ScreenshotMode::OnFailure;
    req.dom_snapshot_on_failure = true;

    let (etx, _erx) = mpsc::unbounded_channel();
    let h = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req, etx).await.unwrap();
    let run_id = h.run_id.clone();
    assert_eq!(h.wait().await, Status::Failed);

    assert!(tmp.path().join("auth/user.json").is_file());
    let detail = store.run_detail(&run_id).await.unwrap();
    assert_eq!(detail.tests[0].status, Status::Passed);
    assert!(detail.tests[0].video_path.is_none());
    assert!(detail.tests[0].trace_path.is_none());

    let failed = &detail.tests[1];
    assert_eq!(failed.status, Status::Failed);
    let video = failed.video_path.as_deref().expect("video_path");
    let trace = failed.trace_path.as_deref().expect("trace_path");
    let har = failed.har_path.as_deref().expect("har_path");
    assert!(std::path::Path::new(video).is_file());
    assert!(std::path::Path::new(trace).is_file());
    assert!(std::path::Path::new(har).is_file());

    let fail_step = failed.steps.last().unwrap();
    let dom = fail_step.dom_snapshot_path.as_deref().expect("dom_snapshot_path");
    assert!(std::fs::read_to_string(dom).unwrap().contains("<html"));

    let ev = store.test_evidence(&failed.id).await.unwrap();
    assert!(ev.console.iter().any(|c| c.text.contains("evidence-log")));
    assert!(ev.network.iter().any(|n| n.url.contains("/mocked.json") && n.mocked));

    let parsed_trace = qa_core::trace::parse_trace_zip(std::path::Path::new(trace)).unwrap();
    assert!(!parsed_trace.actions.is_empty());

    sidecar.shutdown().await;
    drop(demo);
}

#[tokio::test(flavor = "multi_thread")]
async fn api_chaining_and_visual_regression_e2e() {
    if skip() {
        return;
    }
    let Some(demo) = start_demo() else {
        return;
    };
    let sidecar = start_sidecar().await;
    let store = Store::in_memory().await.unwrap();
    let tmp = tempfile::tempdir().unwrap();

    let (etx, _erx) = mpsc::unbounded_channel();

    // Real local HTTP API server for callApi chaining test.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api_port = listener.local_addr().unwrap().port();
    let api_task = tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        while let Ok((mut sock, _)) = listener.accept().await {
            let mut buf = vec![0_u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first = req.lines().next().unwrap_or("");
            let auth_hdr = req
                .lines()
                .find(|l| l.to_ascii_lowercase().starts_with("authorization:"))
                .and_then(|l| l.split_once(':'))
                .map(|(_, v)| v.trim().to_string())
                .unwrap_or_default();
            let body = if first.contains("/api/token") {
                r#"{"auth":{"token":"tok-42"}}"#.to_string()
            } else {
                format!(r#"{{"user":"ada","auth":"{auth_hdr}"}}"#)
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });
    let api_base = format!("http://127.0.0.1:{api_port}");

    // Test 1: API extraction chaining + initial missing baseline screenshot.
    let api_and_missing = case(serde_json::json!({
        "schemaVersion": 1,
        "id": "SPEC-API-VIS",
        "title": "API + visual",
        "steps": [
            {
                "id": "login-api",
                "action": "callApi",
                "value": format!("{api_base}/api/token"),
                "options": {
                    "api": { "method": "POST", "extract": { "token": "$.auth.token" } }
                },
                "assert": { "type": "apiStatus", "value": "200" }
            },
            {
                "id": "profile-api",
                "action": "callApi",
                "value": format!("{api_base}/api/profile"),
                "options": {
                    "api": { "method": "GET", "auth": { "type": "bearer", "token": "{{token}}" } }
                },
                "assert": { "type": "apiJsonPath", "attribute": "$.auth", "value": "Bearer tok-42" }
            },
            {
                "id": "go",
                "action": "navigate",
                "value": "/"
            },
            {
                "id": "set-var",
                "action": "setVariable",
                "value": "{{token}}",
                "options": { "variable": "copied" }
            },
            {
                "id": "vis",
                "action": "assert",
                "assert": { "type": "screenshotMatch", "baseline": "home", "threshold": 0.1 }
            }
        ]
    }));

    let req1 = adhoc_request(
        vec![RunTest { entry: entry("SPEC-API-VIS"), case: api_and_missing.clone(), iteration: None }],
        &demo.1,
        tmp.path(),
    );
    let h1 = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req1, etx.clone()).await.unwrap();
    let r1 = h1.run_id.clone();
    assert_eq!(h1.wait().await, Status::Failed);

    let d1 = store.run_detail(&r1).await.unwrap();
    let steps1 = &d1.tests[0].steps;
    assert_eq!(steps1[0].status, Status::Passed);
    assert_eq!(steps1[1].status, Status::Passed);
    assert_eq!(steps1[3].status, Status::Passed);
    let vis_step1 = &steps1[4];
    assert_eq!(vis_step1.status, Status::Failed);
    let actual_path = vis_step1.visual_actual_path.as_deref().expect("actual_path");
    let baseline_path = vis_step1.visual_baseline_path.as_deref().expect("baseline_path");
    assert!(std::path::Path::new(actual_path).is_file());

    // Approve baseline (same copy operation the desktop UI triggers).
    std::fs::create_dir_all(std::path::Path::new(baseline_path).parent().unwrap()).unwrap();
    std::fs::copy(actual_path, baseline_path).unwrap();

    // Run again against approved baseline -> passes with 0% diff.
    let req2 = adhoc_request(
        vec![RunTest { entry: entry("SPEC-API-VIS"), case: api_and_missing, iteration: None }],
        &demo.1,
        tmp.path(),
    );
    let h2 = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req2, etx.clone()).await.unwrap();
    let r2 = h2.run_id.clone();
    assert_eq!(h2.wait().await, Status::Passed);
    let d2 = store.run_detail(&r2).await.unwrap();
    assert_eq!(d2.tests[0].steps[4].visual_diff_percent, Some(0.0));

    // Mutate page visually -> mismatch generates diff PNG.
    let mutated = case(serde_json::json!({
        "schemaVersion": 1,
        "id": "SPEC-VIS-DIFF",
        "title": "Visual mismatch",
        "steps": [
            { "id": "go", "action": "navigate", "value": "/" },
            { "id": "paint", "action": "evaluate", "value": "document.body.style.background = 'rgb(255, 0, 0)'" },
            { "id": "vis", "action": "assert", "assert": { "type": "screenshotMatch", "baseline": "home", "threshold": 0.1 } }
        ]
    }));
    let req3 = adhoc_request(
        vec![RunTest { entry: entry("SPEC-VIS-DIFF"), case: mutated, iteration: None }],
        &demo.1,
        tmp.path(),
    );
    let h3 = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req3, etx).await.unwrap();
    let r3 = h3.run_id.clone();
    assert_eq!(h3.wait().await, Status::Failed);
    let d3 = store.run_detail(&r3).await.unwrap();
    let diff_step = &d3.tests[0].steps[2];
    let diff_path = diff_step.visual_diff_path.as_deref().expect("diff_path");
    assert!(std::path::Path::new(diff_path).is_file());
    assert!(diff_step.visual_diff_percent.unwrap_or(0.0) > 1.0);

    api_task.abort();
    sidecar.shutdown().await;
    drop(demo);
}

/// A real run with a screenshot of every step, then test case documents in every format.
/// Set QASTUDIO_DOC_OUT=<dir> to keep the files for a look.
#[tokio::test(flavor = "multi_thread")]
async fn documents_from_a_real_run() {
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
    let ids = ["TC-0001", "TC-0006", "TC-0011"];
    let tests: Vec<RunTest> = ids
        .iter()
        .map(|id| {
            let (entry, case) = project.load_test(id).unwrap();
            RunTest { entry, case, iteration: None }
        })
        .collect();
    let mut req = RunRequest::for_project(&project, "Docs".into(), tests);
    req.base_url = Some(demo.1.clone());
    req.screenshots = qa_protocol::ScreenshotMode::Always;
    req.artifacts_root = tmp.path().join("artifacts");
    let (etx, _erx) = mpsc::unbounded_channel();
    let handle = start_run(sidecar.clone(), store.clone(), counting(&sidecar), req, etx).await.unwrap();
    let run_id = handle.run_id.clone();
    tokio::time::timeout(Duration::from_secs(60), handle.wait()).await.unwrap();

    // Environment recorded on the run.
    let d = store.run_detail(&run_id).await.unwrap();
    assert!(d.run.os.as_deref().is_some_and(|o| !o.is_empty()), "{:?}", d.run.os);
    assert!(d.run.time_zone.as_deref().is_some_and(|z| z.contains("UTC")), "{:?}", d.run.time_zone);
    assert!(d.run.browser_version.as_deref().is_some_and(|v| v.contains('.')), "{:?}", d.run.browser_version);

    use qa_core::testdoc::{self, DocSource};
    let ids: Vec<String> = ids.iter().map(|s| (*s).to_string()).collect();
    let (docs, missing) =
        testdoc::collect(&store, &DocSource::LatestRun, &ids, |id| project.load_test(id).ok()).await.unwrap();
    assert!(missing.is_empty());
    assert_eq!(docs.len(), 3);
    assert!(docs.iter().all(|t| t.result.is_some()));
    let shots: usize = docs
        .iter()
        .flat_map(|t| &t.result.as_ref().unwrap().steps)
        .filter(|s| s.screenshot_path.is_some())
        .count();
    assert!(shots >= 15, "a screenshot per executed step, got {shots}");

    let out = std::env::var_os("QASTUDIO_DOC_OUT").map_or_else(|| tmp.path().join("docs"), PathBuf::from);
    std::fs::create_dir_all(&out).unwrap();
    let tpl = project.manifest.document.as_ref();
    let docx = testdoc::to_docx(&docs, tpl, "Demo project").unwrap();
    std::fs::write(out.join("demo.docx"), &docx).unwrap();
    testdoc::to_xlsx(&out.join("demo.xlsx"), &docs, tpl, "Demo project").unwrap();
    let html = testdoc::to_html(&docs, tpl, "Demo project");
    std::fs::write(out.join("demo.html"), &html).unwrap();
    assert!(html.contains("Payment accepted") || html.contains("Pay now"), "iframe test in the doc");
    assert!(html.contains(">Failed</span>"));
    let pdf = out.join("demo.pdf");
    sidecar
        .call(&qa_protocol::DocPdfParams { html, path: pdf.to_string_lossy().into(), landscape: Some(true) })
        .await
        .unwrap();
    let bytes = std::fs::read(&pdf).unwrap();
    assert!(bytes.starts_with(b"%PDF") && bytes.len() > 50_000, "{} bytes", bytes.len());
    let zip = testdoc::screenshots_zip(&docs).unwrap().unwrap();
    std::fs::write(out.join("demo-screenshots.zip"), zip).unwrap();

    // Steps-only documents need no run.
    let (plain, _) =
        testdoc::collect(&store, &DocSource::StepsOnly, &ids, |id| project.load_test(id).ok()).await.unwrap();
    assert!(plain.iter().all(|t| t.result.is_none()));
    sidecar.shutdown().await;
}
