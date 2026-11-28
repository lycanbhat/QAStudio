//! Run orchestration: the core drives the sidecar one step at a time.
//!
//! Driving step by step (instead of shipping a whole test to the sidecar) keeps
//! control in Rust: stop, and later pause, breakpoints, run-from-step and retries.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use qa_protocol::{
    BrowserName, ScreenshotMode, StepContext, StepExecuteParams, StepResult, StepStatus, TestCase,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use crate::error::CoreError;
use crate::model::{step_label, wire_name};
use crate::project::{Project, TestEntry};
use crate::sidecar::Sidecar;
use crate::store::{NewRun, NewTestResult, Status, StepRecord, Store, now_ms};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Supplies browser sessions for tests. The desktop app attaches them to the live
/// preview; the CLI (Phase 8) will create headless ones.
pub trait SessionProvider: Send + Sync + 'static {
    /// A fresh, isolated session (new browser context) for one test.
    fn open_session(
        &self,
        browser: BrowserName,
        viewport: (u32, u32),
    ) -> BoxFuture<'_, Result<String, CoreError>>;
    /// The test is done with the session. Providers may keep it (e.g. to show the final page).
    fn release_session<'a>(&'a self, session_id: &'a str) -> BoxFuture<'a, ()>;
}

#[derive(Debug, Clone)]
pub struct RunTest {
    pub entry: TestEntry,
    pub case: TestCase,
}

#[derive(Debug, Clone)]
pub struct RunRequest {
    pub name: String,
    pub tests: Vec<RunTest>,
    pub browser: BrowserName,
    pub viewport: (u32, u32),
    pub base_url: Option<String>,
    pub default_timeout_ms: u64,
    /// Pause after highlighting each target so a viewer can follow (0 for headless).
    pub highlight_ms: u64,
    pub screenshots: ScreenshotMode,
    pub artifacts_root: PathBuf,
    pub trigger: String,
    pub created_by: String,
}

impl RunRequest {
    /// Defaults from the project manifest.
    pub fn for_project(project: &Project, name: String, tests: Vec<RunTest>) -> Self {
        let defaults = project.manifest.defaults.as_ref();
        Self {
            name,
            tests,
            browser: BrowserName::Chromium,
            viewport: (1280, 720),
            base_url: project.manifest.base_url.clone(),
            default_timeout_ms: defaults.and_then(|d| d.timeout_ms).unwrap_or(10_000),
            highlight_ms: 0,
            screenshots: defaults.and_then(|d| d.screenshots).unwrap_or(ScreenshotMode::OnFailure),
            artifacts_root: project.artifacts_dir(),
            trigger: "ui".into(),
            created_by: current_user(),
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
    TestFinished {
        run_id: String,
        test_result_id: String,
        status: Status,
        duration_ms: f64,
        error: Option<String>,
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
    task: JoinHandle<Status>,
}

impl RunHandle {
    /// Stop after (or during) the current step. Remaining steps/tests are not run.
    pub fn stop(&self) {
        let _ = self.cancel.send(true);
    }

    pub fn is_finished(&self) -> bool {
        self.task.is_finished()
    }

    pub async fn wait(self) -> Status {
        self.task.await.unwrap_or(Status::Error)
    }
}

/// Create the run in the store and start executing it in the background.
pub async fn start_run(
    sidecar: Sidecar,
    store: Store,
    provider: Arc<dyn SessionProvider>,
    req: RunRequest,
    events: mpsc::UnboundedSender<RunEvent>,
) -> Result<RunHandle, CoreError> {
    let run_id = uuid::Uuid::now_v7().to_string();
    let result_ids: Vec<String> = req.tests.iter().map(|_| uuid::Uuid::now_v7().to_string()).collect();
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
                .map(|(t, id)| NewTestResult {
                    id,
                    test_id: &t.entry.id,
                    test_path: &t.entry.path,
                    title: &t.case.title,
                })
                .collect::<Vec<_>>(),
        )
        .await?;

    let (cancel, cancel_rx) = watch::channel(false);
    let ctx = RunCtx { sidecar, store, provider, events, run_id: run_id.clone(), cancel: cancel_rx };
    let task = tokio::spawn(async move { ctx.run(req, result_ids).await });
    Ok(RunHandle { run_id, cancel, task })
}

struct RunCtx {
    sidecar: Sidecar,
    store: Store,
    provider: Arc<dyn SessionProvider>,
    events: mpsc::UnboundedSender<RunEvent>,
    run_id: String,
    cancel: watch::Receiver<bool>,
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

    async fn run(self, req: RunRequest, result_ids: Vec<String>) -> Status {
        let started = Instant::now();
        let infos: Vec<RunTestInfo> = req
            .tests
            .iter()
            .zip(&result_ids)
            .map(|(t, id)| RunTestInfo {
                test_result_id: id.clone(),
                test_id: t.entry.id.clone(),
                title: t.case.title.clone(),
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

        let (mut passed, mut failed, mut skipped) = (0u32, 0u32, 0u32);
        for (ordinal, (test, result_id)) in req.tests.iter().zip(&result_ids).enumerate() {
            let status = if self.cancelled() {
                let now = now_ms();
                Self::log_store(self.store.finish_test(result_id, Status::Stopped, now, 0, None).await);
                self.emit(RunEvent::TestFinished {
                    run_id: self.run_id.clone(),
                    test_result_id: result_id.clone(),
                    status: Status::Stopped,
                    duration_ms: 0.0,
                    error: None,
                });
                Status::Stopped
            } else {
                self.run_test(&req, ordinal, test, result_id).await
            };
            match status {
                Status::Passed => passed += 1,
                Status::Failed | Status::Error => failed += 1,
                _ => skipped += 1,
            }
        }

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

    async fn run_test(&self, req: &RunRequest, ordinal: usize, test: &RunTest, result_id: &str) -> Status {
        let started = Instant::now();
        let artifact_dir = req.artifacts_root.join(&self.run_id).join(format!(
            "{:02}-{}",
            ordinal + 1,
            safe_name(&test.entry.id)
        ));
        let artifact_str = artifact_dir.to_string_lossy().to_string();
        Self::log_store(self.store.start_test(result_id, now_ms(), Some(&artifact_str)).await);

        let finish = |status: Status, error: Option<String>| {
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
                });
                status
            }
        };

        if Project::is_manual(&test.case) {
            self.emit(RunEvent::TestStarted {
                run_id: self.run_id.clone(),
                test_result_id: result_id.into(),
                session_id: None,
            });
            return finish(Status::Skipped, Some("manual test".into())).await;
        }

        let session = match self.provider.open_session(req.browser, req.viewport).await {
            Ok(s) => s,
            Err(e) => {
                self.emit(RunEvent::TestStarted {
                    run_id: self.run_id.clone(),
                    test_result_id: result_id.into(),
                    session_id: None,
                });
                return finish(Status::Error, Some(format!("could not open a browser session: {e}"))).await;
            }
        };
        self.emit(RunEvent::TestStarted {
            run_id: self.run_id.clone(),
            test_result_id: result_id.into(),
            session_id: Some(session.clone()),
        });

        let ctx = StepContext {
            base_url: req.base_url.clone(),
            default_timeout_ms: req.default_timeout_ms,
            highlight_ms: req.highlight_ms,
            screenshot: req.screenshots,
            artifact_dir: Some(artifact_str),
        };
        let end = self.run_steps(req, test, result_id, &session, &ctx).await;
        self.provider.release_session(&session).await;

        match end {
            StepLoopEnd::Completed => {
                let executed = test.case.steps.iter().any(|s| {
                    s.enabled != Some(false) && !matches!(s.action, qa_protocol::StepAction::Manual)
                });
                finish(
                    if executed { Status::Passed } else { Status::Skipped },
                    (!executed).then(|| "no automated steps".into()),
                )
                .await
            }
            StepLoopEnd::Failed(msg) => finish(Status::Failed, Some(msg)).await,
            StepLoopEnd::Stopped => finish(Status::Stopped, Some("run stopped".into())).await,
            StepLoopEnd::Aborted(msg) => finish(Status::Error, Some(msg)).await,
        }
    }

    async fn run_steps(
        &self,
        req: &RunRequest,
        test: &RunTest,
        result_id: &str,
        session: &str,
        ctx: &StepContext,
    ) -> StepLoopEnd {
        let mut end: Option<StepLoopEnd> = None;
        for (i, step) in test.case.steps.iter().enumerate() {
            let index = u32::try_from(i).unwrap_or(u32::MAX);
            let base = StepRecord {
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
                healed_with: None,
                url: None,
                manual: false,
                actual_result: None,
                notes: None,
                attachments: vec![],
            };

            // After a failure/stop, record the remaining steps so the log is complete.
            if end.is_none() && self.cancelled() {
                end = Some(StepLoopEnd::Stopped);
            }
            if let Some(e) = &end {
                let reason = match e {
                    StepLoopEnd::Stopped => "run stopped",
                    StepLoopEnd::Aborted(_) => "test aborted",
                    _ => "previous step failed",
                };
                self.record(result_id, StepRecord { skip_reason: Some(reason.into()), ..base }).await;
                continue;
            }

            self.emit(RunEvent::StepStarted {
                run_id: self.run_id.clone(),
                test_result_id: result_id.into(),
                step_index: index,
            });
            let started = Instant::now();
            let timeout = step.timeout_ms.unwrap_or(req.default_timeout_ms)
                + step.assert.as_ref().and_then(|a| a.timeout_ms).unwrap_or(0)
                + req.highlight_ms
                + 15_000;
            let params = StepExecuteParams {
                session_id: session.into(),
                step_index: u64::from(index),
                step: step.clone(),
                context: ctx.clone(),
            };
            let mut cancel = self.cancel.clone();
            let call = self.sidecar.call_with_timeout(&params, Duration::from_millis(timeout));
            let outcome = tokio::select! {
                r = call => Some(r),
                _ = cancel.wait_for(|c| *c) => None,
            };
            let duration_ms = elapsed_ms(started);
            let record = match outcome {
                None => {
                    end = Some(StepLoopEnd::Stopped);
                    StepRecord {
                        status: Status::Stopped,
                        duration_ms,
                        skip_reason: Some("run stopped".into()),
                        ..base
                    }
                }
                Some(Err(e)) => {
                    let msg = e.to_string();
                    end = Some(StepLoopEnd::Aborted(msg.clone()));
                    StepRecord {
                        status: Status::Failed,
                        duration_ms,
                        error_kind: Some("internal".into()),
                        error_message: Some(msg),
                        ..base
                    }
                }
                Some(Ok(r)) => {
                    let rec = from_result(base, &r);
                    if rec.status == Status::Failed {
                        end = Some(StepLoopEnd::Failed(
                            rec.error_message.clone().unwrap_or_else(|| "step failed".into()),
                        ));
                    }
                    rec
                }
            };
            self.record(result_id, record).await;
        }
        end.unwrap_or(StepLoopEnd::Completed)
    }

    async fn record(&self, result_id: &str, record: StepRecord) {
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
        healed_with: r.healed_with.and_then(|h| u32::try_from(h).ok()),
        url: Some(r.url.clone()),
        ..base
    }
}
