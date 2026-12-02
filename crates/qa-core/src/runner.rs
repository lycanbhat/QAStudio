//! Run orchestration: the core drives the sidecar one step at a time.
//!
//! Driving step by step (instead of shipping a whole test to the sidecar) keeps
//! control in Rust: variables, stop, pause, breakpoints, run-from-step, retries
//! and parallel workers.

use std::collections::{HashSet, VecDeque};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex as StdMutex, PoisonError};
use std::time::{Duration, Instant};

use qa_protocol::{
    AssertionType, BrowserName, Emulation, MockRule, ScreenshotMode, SessionCollectEvidenceParams,
    SessionSetMocksParams, SessionStorageStateParams, SessionTraceStartParams, SessionTraceStopParams, Step,
    StepAction, StepContext, StepExecuteParams, StepResult, StepStatus, TestCase,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, mpsc, watch};
use tokio::task::JoinHandle;

use crate::data::Row;
use crate::error::CoreError;
use crate::model::{step_label, wire_name};
use crate::project::{Project, TestEntry};
use crate::sidecar::Sidecar;
use crate::store::{
    ConsoleRecord, NetworkRecord, NewRun, NewTestResult, PageErrorRecord, Status, StepRecord, Store, now_ms,
};
use crate::vars::Vars;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What kind of browser session a test needs.
#[derive(Debug, Clone)]
pub struct SessionSpec {
    pub browser: BrowserName,
    pub viewport: (u32, u32),
    pub emulation: Option<Emulation>,
    /// Debugging "run from here": keep the current page instead of a fresh context.
    pub reuse: bool,
    pub record_video_dir: Option<PathBuf>,
    pub storage_state_path: Option<PathBuf>,
    pub mocks: Vec<MockRule>,
}

/// Supplies browser sessions for tests. The desktop app attaches them to the live
/// preview; background runs and the CLI use [`HeadlessProvider`].
pub trait SessionProvider: Send + Sync + 'static {
    /// A fresh, isolated session (new browser context) for one test.
    fn open_session<'a>(&'a self, spec: &'a SessionSpec) -> BoxFuture<'a, Result<String, CoreError>>;
    /// The test is done with the session. Returns the finalized video path if closed.
    fn release_session<'a>(&'a self, session_id: &'a str, close: bool) -> BoxFuture<'a, Option<String>>;
    /// The run is over (close browsers that were opened for it).
    fn finish(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// Headless sessions: one browser per run (per browser type), a context per test.
pub struct HeadlessProvider {
    sidecar: Sidecar,
    browsers: Mutex<Vec<(BrowserName, String)>>,
}

impl HeadlessProvider {
    pub fn new(sidecar: Sidecar) -> Self {
        Self { sidecar, browsers: Mutex::new(vec![]) }
    }
}

impl SessionProvider for HeadlessProvider {
    fn open_session<'a>(&'a self, spec: &'a SessionSpec) -> BoxFuture<'a, Result<String, CoreError>> {
        Box::pin(async move {
            let browser_id = {
                let mut b = self.browsers.lock().await;
                match b.iter().find(|(n, _)| *n == spec.browser) {
                    Some((_, id)) => id.clone(),
                    None => {
                        let r = self
                            .sidecar
                            .call(&qa_protocol::BrowserLaunchParams {
                                browser: spec.browser,
                                headless: Some(true),
                            })
                            .await?;
                        b.push((spec.browser, r.browser_id.clone()));
                        r.browser_id
                    }
                }
            };
            let nz =
                |v: u32| std::num::NonZeroU64::new(u64::from(v.max(1))).unwrap_or(std::num::NonZeroU64::MIN);
            let s = self
                .sidecar
                .call(&qa_protocol::SessionCreateParams {
                    browser_id,
                    viewport: qa_protocol::Viewport {
                        width: nz(spec.viewport.0),
                        height: nz(spec.viewport.1),
                    },
                    device_scale_factor: None,
                    emulation: spec.emulation.clone(),
                    record_video_dir: spec.record_video_dir.as_ref().map(|p| p.to_string_lossy().into()),
                    storage_state_path: spec.storage_state_path.as_ref().map(|p| p.to_string_lossy().into()),
                    mocks: spec.mocks.clone(),
                })
                .await?;
            Ok(s.session_id)
        })
    }

    fn release_session<'a>(&'a self, session_id: &'a str, _close: bool) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            self.sidecar
                .call(&qa_protocol::SessionCloseParams { session_id: session_id.into() })
                .await
                .ok()
                .and_then(|r| r.video_path)
        })
    }

    fn finish(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            for (_, id) in self.browsers.lock().await.drain(..) {
                let _ = self.sidecar.call(&qa_protocol::BrowserCloseParams { browser_id: id }).await;
            }
        })
    }
}

#[derive(Debug, Clone)]
pub struct RunTest {
    pub entry: TestEntry,
    /// The test with sub-flows already expanded (see `flows::expand`).
    pub case: TestCase,
    /// Data-driven iteration: index and row (columns become variables).
    pub iteration: Option<(usize, Row)>,
}

impl RunTest {
    /// Load tests for a run: archived ones are dropped, sub-flows expanded,
    /// and data-driven tests become one entry per row.
    pub fn prepare(project: &Project, ids: &[String]) -> Result<Vec<RunTest>, String> {
        let load = |id: &str| project.load_test(id).ok().map(|(_, c)| c);
        let mut out = vec![];
        for id in ids {
            let (entry, mut case) = project.load_test(id).map_err(|e| e.to_string())?;
            if entry.archived {
                continue; // archived tests never run
            }
            case.steps = crate::flows::expand(&case, &load).map_err(|e| format!("{id}: {e}"))?;
            match &case.data {
                Some(ds) => {
                    let rows = crate::data::load_rows(&project.root, ds).map_err(|e| format!("{id}: {e}"))?;
                    if rows.is_empty() {
                        return Err(format!("{id}: the data source has no rows"));
                    }
                    for (i, row) in rows.into_iter().enumerate() {
                        out.push(RunTest {
                            entry: entry.clone(),
                            case: case.clone(),
                            iteration: Some((i, row)),
                        });
                    }
                }
                None => out.push(RunTest { entry, case, iteration: None }),
            }
        }
        Ok(out)
    }
}

/// Debugger settings for a single-test, single-worker run.
#[derive(Debug, Clone, Default)]
pub struct DebugOptions {
    /// Step ids to pause before.
    pub breakpoints: Vec<String>,
    /// Pause on a failed step so it can be edited and retried.
    pub pause_on_failure: bool,
    /// Start executing at this step index ("run from here").
    pub start_at: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct RunRequest {
    pub name: String,
    pub tests: Vec<RunTest>,
    pub browser: BrowserName,
    pub viewport: (u32, u32),
    pub emulation: Option<Emulation>,
    pub base_url: Option<String>,
    pub default_timeout_ms: u64,
    /// Pause after highlighting each target so a viewer can follow (0 for headless).
    pub highlight_ms: u64,
    pub screenshots: ScreenshotMode,
    pub video: ScreenshotMode,
    pub trace: ScreenshotMode,
    pub dom_snapshot_on_failure: bool,
    pub artifacts_root: PathBuf,
    pub baselines_dir: PathBuf,
    pub auth_dir: PathBuf,
    pub mocks: Vec<MockRule>,
    pub trigger: String,
    pub created_by: String,
    /// Variables available to every test (global, project, environment, secrets).
    pub vars: Vars,
    /// Parallel workers (each with its own session).
    pub workers: usize,
    /// Extra attempts for failing tests.
    pub retries: u32,
    pub debug: Option<DebugOptions>,
}

impl RunRequest {
    /// Defaults from the project manifest.
    pub fn for_project(project: &Project, name: String, tests: Vec<RunTest>) -> Self {
        let defaults = project.manifest.defaults.as_ref();
        let mut vars = Vars::new();
        vars.extend(project.manifest.variables.iter().map(|(k, v)| (k.clone(), v.clone())));
        Self {
            name,
            tests,
            browser: BrowserName::Chromium,
            viewport: (1280, 720),
            emulation: None,
            base_url: project.manifest.base_url.clone(),
            default_timeout_ms: defaults.and_then(|d| d.timeout_ms).unwrap_or(10_000),
            highlight_ms: 0,
            screenshots: defaults.and_then(|d| d.screenshots).unwrap_or(ScreenshotMode::OnFailure),
            video: ScreenshotMode::Never,
            trace: ScreenshotMode::OnFailure,
            dom_snapshot_on_failure: true,
            artifacts_root: project.artifacts_dir(),
            baselines_dir: project.baselines_dir(),
            auth_dir: project.auth_dir(),
            mocks: project.manifest.mocks.clone(),
            trigger: "ui".into(),
            created_by: current_user(),
            vars,
            workers: 1,
            retries: 0,
            debug: None,
        }
    }
}

/// Best-effort OS user name for `createdBy`.
pub fn current_user() -> String {
    std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "local".into())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RunStepInfo {
    pub index: u32,
    pub step_id: String,
    pub action: String,
    pub label: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RunTestInfo {
    pub test_result_id: String,
    pub test_id: String,
    pub title: String,
    pub path: String,
    pub steps: Vec<RunStepInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum PauseReason {
    Breakpoint,
    Requested,
    Stepping,
    Failed,
}

/// Commands for a paused (or pausable) debug run.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DebugCommand {
    /// Continue until the next breakpoint (accepts a failure when paused on one).
    Resume,
    /// Execute the current step and pause before the next.
    Step,
    /// Pause before the next step.
    Pause,
    /// Skip the current step (also turns a failed step into a skipped one).
    Skip,
    /// Run the current step again, optionally with an edited definition (JSON `Step`).
    Retry {
        step_json: Option<String>,
    },
    SetBreakpoints {
        step_ids: Vec<String>,
    },
}

/// Progress of a run, in order. Persisted state is in the store; these drive the live UI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RunEvent {
    RunStarted {
        run_id: String,
        name: String,
        tests: Vec<RunTestInfo>,
    },
    TestStarted {
        run_id: String,
        test_result_id: String,
        session_id: Option<String>,
    },
    /// A failed test is being tried again under a new result id.
    TestRetrying {
        run_id: String,
        test_result_id: String,
        new_test_result_id: String,
        attempt: u32,
    },
    StepStarted {
        run_id: String,
        test_result_id: String,
        step_index: u32,
    },
    StepFinished {
        run_id: String,
        test_result_id: String,
        step: Box<StepRecord>,
    },
    Paused {
        run_id: String,
        test_result_id: String,
        step_index: u32,
        reason: PauseReason,
    },
    Resumed {
        run_id: String,
    },
    TestFinished {
        run_id: String,
        test_result_id: String,
        status: Status,
        duration_ms: f64,
        error: Option<String>,
        video_path: Option<String>,
        trace_path: Option<String>,
        har_path: Option<String>,
    },
    RunFinished {
        run_id: String,
        status: Status,
        passed: u32,
        failed: u32,
        skipped: u32,
        duration_ms: f64,
    },
}

pub struct RunHandle {
    pub run_id: String,
    cancel: watch::Sender<bool>,
    debug: mpsc::UnboundedSender<DebugCommand>,
    task: JoinHandle<Status>,
}

impl RunHandle {
    /// Stop after (or during) the current step. Remaining steps/tests are not run.
    pub fn stop(&self) {
        let _ = self.cancel.send(true);
    }

    /// Send a debugger command (ignored by runs without debugging).
    pub fn debug(&self, cmd: DebugCommand) {
        let _ = self.debug.send(cmd);
    }

    pub fn is_finished(&self) -> bool {
        self.task.is_finished()
    }

    pub async fn wait(self) -> Status {
        self.task.await.unwrap_or(Status::Error)
    }
}

fn title_of(t: &RunTest) -> String {
    match &t.iteration {
        Some((i, row)) => format!("{} [{}]", t.case.title, crate::data::row_label(*i, row)),
        None => t.case.title.clone(),
    }
}

/// Create the run in the store and start executing it in the background.
pub async fn start_run(
    sidecar: Sidecar,
    store: Store,
    provider: Arc<dyn SessionProvider>,
    mut req: RunRequest,
    events: mpsc::UnboundedSender<RunEvent>,
) -> Result<RunHandle, CoreError> {
    if req.debug.is_some() {
        req.workers = 1; // one paused page at a time
    }
    req.workers = req.workers.clamp(1, 16);
    let run_id = uuid::Uuid::now_v7().to_string();
    let result_ids: Vec<String> = req.tests.iter().map(|_| uuid::Uuid::now_v7().to_string()).collect();
    let titles: Vec<String> = req.tests.iter().map(title_of).collect();
    let browser = wire_name(&req.browser);
    store
        .create_run(
            &NewRun {
                id: &run_id,
                kind: "automated",
                name: &req.name,
                trigger: &req.trigger,
                browser: &browser,
                viewport: req.viewport,
                base_url: req.base_url.as_deref(),
                created_by: &req.created_by,
                started_at: now_ms(),
            },
            &req.tests
                .iter()
                .zip(&result_ids)
                .zip(&titles)
                .map(|((t, id), title)| NewTestResult {
                    id,
                    test_id: &t.entry.id,
                    test_path: &t.entry.path,
                    title,
                })
                .collect::<Vec<_>>(),
        )
        .await?;

    let (cancel, cancel_rx) = watch::channel(false);
    let (debug_tx, debug_rx) = mpsc::unbounded_channel();
    let debug = req.debug.clone().map(|d| DebugState {
        rx: Mutex::new(debug_rx),
        breakpoints: StdMutex::new(d.breakpoints.iter().cloned().collect()),
        pause: AtomicBool::new(false),
        pause_on_failure: d.pause_on_failure,
        start_at: d.start_at,
    });
    let ctx = Arc::new(RunCtx {
        sidecar,
        store,
        provider,
        events,
        run_id: run_id.clone(),
        cancel: cancel_rx,
        debug,
        req: Arc::new(req),
        browser_version_saved: std::sync::atomic::AtomicBool::new(false),
    });
    let task = tokio::spawn(async move { ctx.run(result_ids).await });
    Ok(RunHandle { run_id, cancel, debug: debug_tx, task })
}

struct DebugState {
    rx: Mutex<mpsc::UnboundedReceiver<DebugCommand>>,
    breakpoints: StdMutex<HashSet<String>>,
    pause: AtomicBool,
    pause_on_failure: bool,
    start_at: Option<u32>,
}

struct RunCtx {
    sidecar: Sidecar,
    store: Store,
    provider: Arc<dyn SessionProvider>,
    events: mpsc::UnboundedSender<RunEvent>,
    run_id: String,
    cancel: watch::Receiver<bool>,
    debug: Option<DebugState>,
    req: Arc<RunRequest>,
    /// Set once the browser version has been stored for the run.
    browser_version_saved: std::sync::atomic::AtomicBool,
}

#[allow(clippy::cast_precision_loss)]
fn elapsed_ms(t: Instant) -> f64 {
    t.elapsed().as_millis() as f64
}

#[allow(clippy::cast_precision_loss)]
fn now_f() -> f64 {
    now_ms() as f64
}

fn safe_name(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(48)
        .collect()
}

/// Outcome of one test's step loop.
enum StepLoopEnd {
    Completed,
    Failed(String),
    Stopped,
    Aborted(String),
}

/// What the debugger decided at a pause point.
enum Decision {
    Execute,
    Skip,
    Retry(Option<Box<Step>>),
    Stop,
}

fn base_record(index: u32, step: &Step) -> StepRecord {
    StepRecord {
        step_index: index,
        step_id: step.id.clone(),
        action: wire_name(&step.action),
        label: step_label(step),
        status: Status::Skipped,
        started_at: now_f(),
        duration_ms: 0.0,
        error_kind: None,
        error_message: None,
        expected: None,
        actual: None,
        skip_reason: None,
        screenshot_path: None,
        dom_snapshot_path: None,
        visual_baseline_path: None,
        visual_actual_path: None,
        visual_diff_path: None,
        visual_diff_percent: None,
        healed_with: None,
        url: None,
        manual: false,
        actual_result: None,
        notes: None,
        attachments: vec![],
    }
}

/// Value to store for `options.variable`: evaluate returns JSON, callApi returns body, setVariable plain text.
fn captured(step: &Step, output: &str) -> String {
    match step.action {
        StepAction::Evaluate => match serde_json::from_str::<serde_json::Value>(output) {
            Ok(serde_json::Value::String(s)) => s,
            Ok(v) => v.to_string(),
            Err(_) => output.to_string(),
        },
        StepAction::CallApi => serde_json::from_str::<serde_json::Value>(output)
            .ok()
            .and_then(|v| v.get("body").and_then(|b| b.as_str()).map(str::to_string))
            .unwrap_or_else(|| output.to_string()),
        _ => output.to_string(),
    }
}

fn json_path_value<'a>(root: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    let clean = path.trim().trim_start_matches('$').trim_start_matches('.');
    if clean.is_empty() {
        return Some(root);
    }
    let normalized = clean.replace('[', ".").replace(']', "");
    let mut cur = root;
    for part in normalized.split('.').filter(|p| !p.is_empty()) {
        match cur {
            serde_json::Value::Array(arr) => {
                let idx: usize = part.parse().ok()?;
                cur = arr.get(idx)?;
            }
            serde_json::Value::Object(map) => {
                cur = map.get(part)?;
            }
            _ => return None,
        }
    }
    Some(cur)
}

fn extract_api_vars(step: &Step, output: &str, vars: &mut Vars) {
    let Some(extract) = step.options.as_ref().and_then(|o| o.api.as_ref()).map(|a| &a.extract) else {
        return;
    };
    if extract.is_empty() {
        return;
    }
    let Ok(resp) = serde_json::from_str::<serde_json::Value>(output) else { return };
    let Some(body_str) = resp.get("body").and_then(|b| b.as_str()) else { return };
    let Ok(body_json) = serde_json::from_str::<serde_json::Value>(body_str) else { return };
    for (var_name, path) in extract {
        if let Some(found) = json_path_value(&body_json, path) {
            let text = match found {
                serde_json::Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            vars.set(var_name.clone(), text);
        }
    }
}

fn apply_visual_check(
    baselines_dir: &std::path::Path,
    index: u32,
    step: &Step,
    mut rec: StepRecord,
    actual_path_str: &str,
) -> StepRecord {
    let Some(assertion) = step.assert.as_ref() else { return rec };
    let raw_name = assertion.baseline.as_deref().unwrap_or(&step.id);
    let stem = safe_name(raw_name.strip_suffix(".png").unwrap_or(raw_name));
    let baseline_path = baselines_dir.join(format!("{stem}.png"));
    let actual_path = PathBuf::from(actual_path_str);
    let diff_path = actual_path.with_file_name(format!("visual-{:03}-{stem}-diff.png", index + 1));
    let threshold = assertion.threshold.unwrap_or(0.1);
    let ignore_regions = &assertion.ignore_regions;

    rec.visual_baseline_path = Some(baseline_path.to_string_lossy().to_string());
    rec.visual_actual_path = Some(actual_path_str.to_string());
    if rec.screenshot_path.is_none() {
        rec.screenshot_path = Some(actual_path_str.to_string());
    }

    match crate::visual::compare_png(&actual_path, &baseline_path, &diff_path, threshold, ignore_regions) {
        Ok(crate::visual::VisualOutcome::Matched { diff_percent }) => {
            rec.visual_diff_percent = Some(diff_percent);
        }
        Ok(crate::visual::VisualOutcome::BaselineMissing) => {
            rec.status = Status::Failed;
            rec.error_kind = Some("assertion".into());
            rec.error_message = Some(format!(
                "Baseline screenshot missing: {}. Approve the captured screenshot to create it.",
                baseline_path.display()
            ));
            rec.expected = Some(baseline_path.display().to_string());
            rec.actual = Some(actual_path_str.to_string());
        }
        Ok(crate::visual::VisualOutcome::Mismatched { diff_percent, reason }) => {
            rec.visual_diff_percent = Some(diff_percent);
            rec.visual_diff_path = Some(diff_path.to_string_lossy().to_string());
            rec.status = Status::Failed;
            rec.error_kind = Some("assertion".into());
            rec.error_message =
                Some(format!("Visual mismatch ({diff_percent}% diff > {threshold}% threshold): {reason}"));
            rec.expected = Some(format!("<= {threshold}% diff vs {}", baseline_path.display()));
            rec.actual = Some(format!("{diff_percent}% diff"));
        }
        Err(e) => {
            rec.status = Status::Failed;
            rec.error_kind = Some("internal".into());
            rec.error_message = Some(format!("Visual comparison failed: {e}"));
        }
    }
    rec
}

impl RunCtx {
    fn emit(&self, e: RunEvent) {
        let _ = self.events.send(e);
    }

    fn cancelled(&self) -> bool {
        *self.cancel.borrow()
    }

    /// Store errors must not kill a run: log and carry on.
    fn log_store<T>(r: Result<T, crate::store::StoreError>) {
        if let Err(e) = r {
            tracing::error!("run store error: {e}");
        }
    }

    async fn run(self: Arc<Self>, result_ids: Vec<String>) -> Status {
        let started = Instant::now();
        let req = self.req.clone();
        let infos: Vec<RunTestInfo> = req
            .tests
            .iter()
            .zip(&result_ids)
            .map(|(t, id)| RunTestInfo {
                test_result_id: id.clone(),
                test_id: t.entry.id.clone(),
                title: title_of(t),
                path: t.entry.path.clone(),
                steps: t
                    .case
                    .steps
                    .iter()
                    .enumerate()
                    .map(|(i, s)| RunStepInfo {
                        index: u32::try_from(i).unwrap_or(u32::MAX),
                        step_id: s.id.clone(),
                        action: wire_name(&s.action),
                        label: step_label(s),
                        enabled: s.enabled != Some(false),
                    })
                    .collect(),
            })
            .collect();
        self.emit(RunEvent::RunStarted { run_id: self.run_id.clone(), name: req.name.clone(), tests: infos });

        let queue: Arc<StdMutex<VecDeque<(usize, String)>>> =
            Arc::new(StdMutex::new(result_ids.into_iter().enumerate().collect()));
        let passed = Arc::new(AtomicU32::new(0));
        let failed = Arc::new(AtomicU32::new(0));
        let skipped = Arc::new(AtomicU32::new(0));
        let mut workers = vec![];
        for _ in 0..req.workers.min(req.tests.len().max(1)) {
            let me = self.clone();
            let (queue, passed, failed, skipped) =
                (queue.clone(), passed.clone(), failed.clone(), skipped.clone());
            workers.push(tokio::spawn(async move {
                loop {
                    let next = queue.lock().unwrap_or_else(PoisonError::into_inner).pop_front();
                    let Some((ordinal, result_id)) = next else { break };
                    let status = me.run_with_retries(ordinal, result_id).await;
                    match status {
                        Status::Passed => passed.fetch_add(1, Ordering::Relaxed),
                        Status::Failed | Status::Error | Status::Blocked => {
                            failed.fetch_add(1, Ordering::Relaxed)
                        }
                        _ => skipped.fetch_add(1, Ordering::Relaxed),
                    };
                }
            }));
        }
        for w in workers {
            let _ = w.await;
        }
        self.provider.finish().await;

        let (passed, failed, skipped) =
            (passed.load(Ordering::Relaxed), failed.load(Ordering::Relaxed), skipped.load(Ordering::Relaxed));
        let status = if self.cancelled() {
            Status::Stopped
        } else if failed > 0 {
            Status::Failed
        } else if passed == 0 {
            Status::Skipped
        } else {
            Status::Passed
        };
        Self::log_store(self.store.finish_run(&self.run_id, status, now_ms()).await);
        self.emit(RunEvent::RunFinished {
            run_id: self.run_id.clone(),
            status,
            passed,
            failed,
            skipped,
            duration_ms: elapsed_ms(started),
        });
        status
    }

    async fn run_with_retries(&self, ordinal: usize, first_id: String) -> Status {
        let test = &self.req.tests[ordinal];
        let mut result_id = first_id;
        let mut attempt = 1;
        loop {
            if self.cancelled() {
                Self::log_store(self.store.finish_test(&result_id, Status::Stopped, now_ms(), 0, None).await);
                self.emit(RunEvent::TestFinished {
                    run_id: self.run_id.clone(),
                    test_result_id: result_id.clone(),
                    status: Status::Stopped,
                    duration_ms: 0.0,
                    error: None,
                    video_path: None,
                    trace_path: None,
                    har_path: None,
                });
                return Status::Stopped;
            }
            let status = self.run_test(ordinal, test, &result_id, attempt).await;
            let retry = matches!(status, Status::Failed | Status::Error)
                && attempt <= self.req.retries
                && !self.cancelled();
            if !retry {
                return status;
            }
            attempt += 1;
            let new_id = uuid::Uuid::now_v7().to_string();
            Self::log_store(
                self.store
                    .add_attempt(
                        &self.run_id,
                        ordinal,
                        &new_id,
                        &test.entry.id,
                        &test.entry.path,
                        &title_of(test),
                        attempt,
                    )
                    .await,
            );
            self.emit(RunEvent::TestRetrying {
                run_id: self.run_id.clone(),
                test_result_id: result_id.clone(),
                new_test_result_id: new_id.clone(),
                attempt,
            });
            result_id = new_id;
        }
    }

    async fn run_test(&self, ordinal: usize, test: &RunTest, result_id: &str, attempt: u32) -> Status {
        let req = &self.req;
        let started = Instant::now();
        let mut dir = format!("{:02}-{}", ordinal + 1, safe_name(&test.entry.id));
        if attempt > 1 {
            dir.push_str(&format!("-attempt{attempt}"));
        }
        let artifact_dir = req.artifacts_root.join(&self.run_id).join(dir);
        let artifact_str = artifact_dir.to_string_lossy().to_string();
        Self::log_store(self.store.start_test(result_id, now_ms(), Some(&artifact_str)).await);

        let finish = |status: Status,
                      error: Option<String>,
                      video_path: Option<String>,
                      trace_path: Option<String>,
                      har_path: Option<String>| {
            let duration = elapsed_ms(started);
            async move {
                #[allow(clippy::cast_possible_truncation)]
                let d = duration as i64;
                Self::log_store(
                    self.store.finish_test(result_id, status, now_ms(), d, error.as_deref()).await,
                );
                self.emit(RunEvent::TestFinished {
                    run_id: self.run_id.clone(),
                    test_result_id: result_id.to_string(),
                    status,
                    duration_ms: duration,
                    error,
                    video_path,
                    trace_path,
                    har_path,
                });
                status
            }
        };

        let started_event = |session_id: Option<String>| RunEvent::TestStarted {
            run_id: self.run_id.clone(),
            test_result_id: result_id.into(),
            session_id,
        };
        if Project::is_manual(&test.case) {
            self.emit(started_event(None));
            return finish(Status::Skipped, Some("manual test".into()), None, None, None).await;
        }

        // Variables: run-wide layers, then test variables, then the data row.
        let mut vars = req.vars.clone();
        for (k, v) in &test.case.variables {
            let resolved = vars.resolve_str(v).unwrap_or_else(|_| v.clone());
            vars.set(k.clone(), resolved);
        }
        if let Some((_, row)) = &test.iteration {
            vars.extend(row.iter().map(|(k, v)| (k.clone(), v.clone())));
        }

        let storage_state_path = match test.case.use_auth.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(name) => {
                let p = auth_file(&req.auth_dir, name);
                if !p.is_file() {
                    self.emit(started_event(None));
                    return finish(
                        Status::Error,
                        Some(format!(
                            "Auth profile \"{name}\" not found (save it first via saveAuth or the preview)"
                        )),
                        None,
                        None,
                        None,
                    )
                    .await;
                }
                Some(p)
            }
            None => None,
        };

        let mocks: Vec<MockRule> = req
            .mocks
            .iter()
            .chain(&test.case.mocks)
            .cloned()
            .map(|mut m| {
                m.url = vars.resolve_str(&m.url).unwrap_or(m.url);
                if let Some(b) = m.body {
                    m.body = Some(vars.resolve_str(&b).unwrap_or(b));
                }
                m
            })
            .collect();

        let want_video = req.video != ScreenshotMode::Never;
        let want_trace = req.trace != ScreenshotMode::Never;
        let reuse = self.debug.as_ref().is_some_and(|d| d.start_at.is_some());

        let spec = SessionSpec {
            browser: req.browser,
            viewport: req.viewport,
            emulation: req.emulation.clone(),
            reuse,
            record_video_dir: want_video.then(|| artifact_dir.clone()),
            storage_state_path,
            mocks: mocks.clone(),
        };
        let session = match self.provider.open_session(&spec).await {
            Ok(s) => s,
            Err(e) => {
                self.emit(started_event(None));
                return finish(
                    Status::Error,
                    Some(format!("could not open a browser session: {e}")),
                    None,
                    None,
                    None,
                )
                .await;
            }
        };
        self.emit(started_event(Some(session.clone())));
        if !self.browser_version_saved.swap(true, std::sync::atomic::Ordering::Relaxed)
            && let Ok(info) =
                self.sidecar.call(&qa_protocol::SessionInfoParams { session_id: session.clone() }).await
        {
            Self::log_store(self.store.set_browser_version(&self.run_id, &info.browser_version).await);
        }

        if reuse && !mocks.is_empty() {
            let _ = self.sidecar.call(&SessionSetMocksParams { session_id: session.clone(), mocks }).await;
        }
        if want_trace {
            let _ = self
                .sidecar
                .call(&SessionTraceStartParams {
                    session_id: session.clone(),
                    screenshots: Some(true),
                    snapshots: Some(true),
                })
                .await;
        }

        let ctx = StepContext {
            base_url: req.base_url.as_ref().map(|b| vars.resolve_str(b).unwrap_or_else(|_| b.clone())),
            default_timeout_ms: req.default_timeout_ms,
            highlight_ms: req.highlight_ms,
            screenshot: req.screenshots,
            dom_snapshot_on_failure: Some(req.dom_snapshot_on_failure),
            artifact_dir: Some(artifact_str),
            baseline_dir: Some(req.baselines_dir.to_string_lossy().to_string()),
        };
        let end = self.run_steps(test, result_id, &session, &ctx, &mut vars).await;

        let (test_status, test_error) = match end {
            StepLoopEnd::Completed => {
                let executed = test
                    .case
                    .steps
                    .iter()
                    .any(|s| s.enabled != Some(false) && !matches!(s.action, StepAction::Manual));
                if executed {
                    (Status::Passed, None)
                } else {
                    (Status::Skipped, Some("no automated steps".into()))
                }
            }
            StepLoopEnd::Failed(msg) => (Status::Failed, Some(msg)),
            StepLoopEnd::Stopped => (Status::Stopped, Some("run stopped".into())),
            StepLoopEnd::Aborted(msg) => (Status::Error, Some(msg)),
        };

        let (har_path, trace_path, video_path) =
            self.collect_artifacts(&session, result_id, test, test_status, &artifact_dir, &vars).await;

        finish(test_status, test_error, video_path, trace_path, har_path).await
    }

    /// Wait for a debugger decision while paused.
    async fn paused(&self, result_id: &str, index: u32, reason: PauseReason) -> Decision {
        let Some(d) = &self.debug else { return Decision::Execute };
        self.emit(RunEvent::Paused {
            run_id: self.run_id.clone(),
            test_result_id: result_id.into(),
            step_index: index,
            reason,
        });
        let mut rx = d.rx.lock().await;
        let mut cancel = self.cancel.clone();
        let decision = loop {
            let cmd = tokio::select! {
                c = rx.recv() => c,
                _ = cancel.wait_for(|c| *c) => break Decision::Stop,
            };
            match cmd {
                None | Some(DebugCommand::Resume) => {
                    d.pause.store(false, Ordering::Relaxed);
                    break Decision::Execute;
                }
                Some(DebugCommand::Step) => {
                    d.pause.store(true, Ordering::Relaxed);
                    break Decision::Execute;
                }
                Some(DebugCommand::Skip) => break Decision::Skip,
                Some(DebugCommand::Retry { step_json }) => {
                    let step = step_json.and_then(|j| serde_json::from_str::<Step>(&j).ok()).map(Box::new);
                    break Decision::Retry(step);
                }
                Some(DebugCommand::Pause) => d.pause.store(true, Ordering::Relaxed),
                Some(DebugCommand::SetBreakpoints { step_ids }) => {
                    *d.breakpoints.lock().unwrap_or_else(PoisonError::into_inner) =
                        step_ids.into_iter().collect();
                }
            }
        };
        self.emit(RunEvent::Resumed { run_id: self.run_id.clone() });
        decision
    }

    /// Apply commands sent while running (pause requests, breakpoint edits).
    async fn drain_debug(&self) {
        let Some(d) = &self.debug else { return };
        let mut rx = d.rx.lock().await;
        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                DebugCommand::Pause | DebugCommand::Step => d.pause.store(true, Ordering::Relaxed),
                DebugCommand::SetBreakpoints { step_ids } => {
                    *d.breakpoints.lock().unwrap_or_else(PoisonError::into_inner) =
                        step_ids.into_iter().collect();
                }
                _ => {}
            }
        }
    }

    async fn run_steps(
        &self,
        test: &RunTest,
        result_id: &str,
        session: &str,
        ctx: &StepContext,
        vars: &mut Vars,
    ) -> StepLoopEnd {
        let mut steps = test.case.steps.clone();
        let mut end: Option<StepLoopEnd> = None;
        let start_at = self.debug.as_ref().and_then(|d| d.start_at).unwrap_or(0);
        let mut resumed_at: Option<usize> = None;
        let mut i = 0usize;
        while i < steps.len() {
            let index = u32::try_from(i).unwrap_or(u32::MAX);
            let base = base_record(index, &steps[i]);

            if end.is_none() && self.cancelled() {
                end = Some(StepLoopEnd::Stopped);
            }
            if let Some(e) = &end {
                let reason = match e {
                    StepLoopEnd::Stopped => "run stopped",
                    StepLoopEnd::Aborted(_) => "test aborted",
                    _ => "previous step failed",
                };
                self.record(result_id, StepRecord { skip_reason: Some(reason.into()), ..base }, vars).await;
                i += 1;
                continue;
            }
            if index < start_at {
                self.record(
                    result_id,
                    StepRecord { skip_reason: Some("before the start step".into()), ..base },
                    vars,
                )
                .await;
                i += 1;
                continue;
            }

            // Debugger: pause before this step?
            if let Some(d) = &self.debug {
                self.drain_debug().await;
                let at_breakpoint =
                    d.breakpoints.lock().unwrap_or_else(PoisonError::into_inner).contains(&steps[i].id);
                let requested = d.pause.load(Ordering::Relaxed);
                if (requested || at_breakpoint) && resumed_at != Some(i) {
                    let reason = if at_breakpoint && !requested {
                        PauseReason::Breakpoint
                    } else {
                        PauseReason::Stepping
                    };
                    match self.paused(result_id, index, reason).await {
                        Decision::Execute => {}
                        Decision::Retry(Some(s)) => steps[i] = *s,
                        Decision::Retry(None) => {}
                        Decision::Skip => {
                            self.record(
                                result_id,
                                StepRecord { skip_reason: Some("skipped in the debugger".into()), ..base },
                                vars,
                            )
                            .await;
                            i += 1;
                            continue;
                        }
                        Decision::Stop => {
                            end = Some(StepLoopEnd::Stopped);
                            continue;
                        }
                    }
                    resumed_at = Some(i);
                }
            }

            let record = self.execute(result_id, session, ctx, index, &steps[i], vars).await;
            let failed = record.status == Status::Failed;
            let aborted = record.error_kind.as_deref() == Some("internal")
                && record.skip_reason.as_deref() == Some("engine");
            let stopped = record.status == Status::Stopped;
            let message = record.error_message.clone().unwrap_or_else(|| "step failed".into());
            self.record(result_id, record, vars).await;

            if stopped {
                end = Some(StepLoopEnd::Stopped);
            } else if aborted {
                end = Some(StepLoopEnd::Aborted(message));
            } else if failed {
                // Debugger: let the user fix the step and try again.
                if self.debug.as_ref().is_some_and(|d| d.pause_on_failure) {
                    match self.paused(result_id, index, PauseReason::Failed).await {
                        Decision::Retry(s) => {
                            if let Some(s) = s {
                                steps[i] = *s;
                            }
                            resumed_at = Some(i);
                            continue; // same index again
                        }
                        Decision::Skip => {
                            let b = base_record(index, &steps[i]);
                            self.record(
                                result_id,
                                StepRecord { skip_reason: Some("skipped in the debugger".into()), ..b },
                                vars,
                            )
                            .await;
                            i += 1;
                            continue;
                        }
                        Decision::Stop => end = Some(StepLoopEnd::Stopped),
                        Decision::Execute => end = Some(StepLoopEnd::Failed(message)),
                    }
                } else {
                    end = Some(StepLoopEnd::Failed(message));
                }
            }
            i += 1;
        }
        end.unwrap_or(StepLoopEnd::Completed)
    }

    /// Resolve variables, execute one step, capture its output.
    async fn execute(
        &self,
        result_id: &str,
        session: &str,
        ctx: &StepContext,
        index: u32,
        step: &Step,
        vars: &mut Vars,
    ) -> StepRecord {
        let base = base_record(index, step);
        self.emit(RunEvent::StepStarted {
            run_id: self.run_id.clone(),
            test_result_id: result_id.into(),
            step_index: index,
        });
        let started = Instant::now();
        let resolved = match vars.resolve_step(step) {
            Ok(s) => s,
            Err(e) => {
                return StepRecord {
                    status: Status::Failed,
                    error_kind: Some("invalidStep".into()),
                    error_message: Some(format!(
                        "{e}. Define it in the environment, project or test variables."
                    )),
                    ..base
                };
            }
        };
        let timeout = resolved.timeout_ms.unwrap_or(ctx.default_timeout_ms)
            + resolved.assert.as_ref().and_then(|a| a.timeout_ms).unwrap_or(0)
            + ctx.highlight_ms
            + 15_000;
        let params = StepExecuteParams {
            session_id: session.into(),
            step_index: u64::from(index),
            step: resolved.clone(),
            context: ctx.clone(),
        };
        let mut cancel = self.cancel.clone();
        let call = self.sidecar.call_with_timeout(&params, Duration::from_millis(timeout));
        let outcome = tokio::select! {
            r = call => Some(r),
            _ = cancel.wait_for(|c| *c) => None,
        };
        let duration_ms = elapsed_ms(started);
        match outcome {
            None => StepRecord {
                status: Status::Stopped,
                duration_ms,
                skip_reason: Some("run stopped".into()),
                ..base
            },
            Some(Err(e)) => StepRecord {
                status: Status::Failed,
                duration_ms,
                error_kind: Some("internal".into()),
                error_message: Some(e.to_string()),
                // Marker for "the engine failed, not the test".
                skip_reason: Some("engine".into()),
                ..base
            },
            Some(Ok(r)) => {
                if r.status == StepStatus::Passed
                    && let Some(out) = r.output.as_ref()
                {
                    if let Some(name) = resolved.options.as_ref().and_then(|o| o.variable.as_ref()) {
                        vars.set(name.clone(), captured(&resolved, out));
                    }
                    if matches!(resolved.action, StepAction::CallApi) {
                        extract_api_vars(&resolved, out, vars);
                    }
                }
                let mut rec = from_result(base, &r);
                if rec.status == Status::Passed
                    && resolved.assert.as_ref().is_some_and(|a| a.type_ == AssertionType::ScreenshotMatch)
                    && let Some(actual_path) = r.visual_actual_path.as_deref()
                {
                    rec = apply_visual_check(&self.req.baselines_dir, index, &resolved, rec, actual_path);
                }
                rec
            }
        }
    }

    async fn record(&self, result_id: &str, mut record: StepRecord, vars: &Vars) {
        if vars.has_secrets() {
            for f in [&mut record.error_message, &mut record.expected, &mut record.actual, &mut record.url] {
                if let Some(v) = f.as_mut() {
                    *v = vars.mask(v);
                }
            }
        }
        if record.skip_reason.as_deref() == Some("engine") {
            record.skip_reason = None;
        }
        Self::log_store(self.store.record_step(result_id, &record).await);
        self.emit(RunEvent::StepFinished {
            run_id: self.run_id.clone(),
            test_result_id: result_id.into(),
            step: Box::new(record),
        });
    }
}

pub(crate) fn from_result(base: StepRecord, r: &StepResult) -> StepRecord {
    let status = match r.status {
        StepStatus::Passed => Status::Passed,
        StepStatus::Failed => Status::Failed,
        StepStatus::Skipped => Status::Skipped,
    };
    let err = r.error.as_ref();
    StepRecord {
        status,
        duration_ms: r.duration_ms,
        error_kind: err.map(|e| wire_name(&e.kind)),
        error_message: err.map(|e| e.message.clone()),
        expected: err.and_then(|e| e.expected.clone()),
        actual: err.and_then(|e| e.actual.clone()),
        skip_reason: r.skip_reason.clone(),
        screenshot_path: r.screenshot_path.clone(),
        dom_snapshot_path: r.dom_snapshot_path.clone(),
        visual_baseline_path: r.visual_baseline_path.clone(),
        visual_actual_path: r.visual_actual_path.clone(),
        visual_diff_path: r.visual_diff_path.clone(),
        visual_diff_percent: r.visual_diff_percent,
        healed_with: r.healed_with.and_then(|h| u32::try_from(h).ok()),
        url: Some(r.url.clone()),
        ..base
    }
}

fn auth_file(auth_dir: &std::path::Path, name: &str) -> PathBuf {
    let safe: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(64)
        .collect();
    let stem = if safe.is_empty() { "default".into() } else { safe };
    auth_dir.join(format!("{stem}.json"))
}

impl RunCtx {
    async fn collect_artifacts(
        &self,
        session: &str,
        result_id: &str,
        test: &RunTest,
        test_status: Status,
        artifact_dir: &std::path::Path,
        vars: &Vars,
    ) -> (Option<String>, Option<String>, Option<String>) {
        let req = &self.req;
        let failed = matches!(test_status, Status::Failed | Status::Error);

        let mut har_path = None;
        if let Ok(ev) = self
            .sidecar
            .call(&SessionCollectEvidenceParams { session_id: session.into(), clear: Some(false) })
            .await
        {
            let mask = |s: &str| if vars.has_secrets() { vars.mask(s) } else { s.to_string() };
            let console: Vec<ConsoleRecord> = ev
                .console
                .into_iter()
                .map(|c| ConsoleRecord {
                    level: c.level,
                    text: mask(&c.text),
                    url: c.url.map(|u| mask(&u)),
                    line: c.line.and_then(|n| u32::try_from(n).ok()),
                    col: c.column.and_then(|n| u32::try_from(n).ok()),
                    timestamp: c.timestamp,
                })
                .collect();
            let errors: Vec<PageErrorRecord> = ev
                .errors
                .into_iter()
                .map(|e| PageErrorRecord {
                    name: e.name,
                    message: mask(&e.message),
                    stack: e.stack.map(|s| mask(&s)),
                    timestamp: e.timestamp,
                })
                .collect();
            let network: Vec<NetworkRecord> = ev
                .network
                .into_iter()
                .map(|n| NetworkRecord {
                    request_id: n.request_id,
                    method: n.method,
                    url: mask(&n.url),
                    resource_type: n.resource_type,
                    status: n.status.and_then(|s| i32::try_from(s).ok()),
                    status_text: n.status_text,
                    request_headers: n.request_headers.into_iter().map(|(k, v)| (k, mask(&v))).collect(),
                    response_headers: n.response_headers.into_iter().map(|(k, v)| (k, mask(&v))).collect(),
                    post_data: n.post_data.map(|p| mask(&p)),
                    response_body: n.response_body.map(|b| mask(&b)),
                    response_body_truncated: n.response_body_truncated.unwrap_or(false),
                    mime_type: n.mime_type,
                    duration_ms: n.duration_ms,
                    size_bytes: n.size_bytes.map(|v| {
                        #[allow(clippy::cast_precision_loss)]
                        {
                            v as f64
                        }
                    }),
                    error_text: n.error_text,
                    mocked: n.mocked.unwrap_or(false),
                    timestamp: n.timestamp,
                })
                .collect();
            Self::log_store(self.store.record_test_evidence(result_id, &console, &errors, &network).await);
            if !network.is_empty() {
                let har_file = artifact_dir.join("network.har");
                let har_json = crate::har::to_har_json(&network, &wire_name(&req.browser), Some(vars));
                if std::fs::create_dir_all(artifact_dir).is_ok()
                    && std::fs::write(&har_file, har_json).is_ok()
                {
                    har_path = Some(har_file.to_string_lossy().to_string());
                }
            }
        }

        if test_status == Status::Passed
            && let Some(auth_name) = test.case.save_auth.as_deref().filter(|s| !s.trim().is_empty())
        {
            let path = auth_file(&req.auth_dir, auth_name);
            let _ = self
                .sidecar
                .call(&SessionStorageStateParams {
                    session_id: session.into(),
                    path: path.to_string_lossy().into(),
                })
                .await;
        }

        let mut trace_path = None;
        if req.trace != ScreenshotMode::Never {
            let keep_trace =
                req.trace == ScreenshotMode::Always || (req.trace == ScreenshotMode::OnFailure && failed);
            let trace_file = artifact_dir.join("trace.zip");
            let res = self
                .sidecar
                .call(&SessionTraceStopParams {
                    session_id: session.into(),
                    path: trace_file.to_string_lossy().into(),
                })
                .await;
            if res.is_ok() {
                if keep_trace {
                    trace_path = Some(trace_file.to_string_lossy().to_string());
                } else {
                    let _ = std::fs::remove_file(&trace_file);
                }
            }
        }

        let keep_video =
            req.video == ScreenshotMode::Always || (req.video == ScreenshotMode::OnFailure && failed);
        let closed_video = self.provider.release_session(session, keep_video).await;
        let video_path = if keep_video {
            closed_video
        } else {
            if let Some(p) = closed_video {
                let _ = std::fs::remove_file(p);
            }
            None
        };

        Self::log_store(
            self.store
                .set_test_artifacts(
                    result_id,
                    video_path.as_deref(),
                    trace_path.as_deref(),
                    har_path.as_deref(),
                )
                .await,
        );
        (har_path, trace_path, video_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captured_values() {
        let s = |action: &str| -> Step {
            serde_json::from_value(serde_json::json!({"id": "a", "action": action})).unwrap()
        };
        assert_eq!(captured(&s("evaluate"), "\"hi\""), "hi");
        assert_eq!(captured(&s("evaluate"), "42"), "42");
        assert_eq!(captured(&s("evaluate"), "{\"a\":1}"), "{\"a\":1}");
        assert_eq!(captured(&s("setVariable"), "\"quoted\""), "\"quoted\"");
    }
}
