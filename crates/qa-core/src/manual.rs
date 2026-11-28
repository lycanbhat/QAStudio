//! Manual and hybrid execution. The UI walks the steps: manual steps get a verdict
//! from the tester; automated steps (in hybrid tests) are executed by the sidecar.

use std::path::PathBuf;
use std::time::Duration;

use qa_protocol::{BrowserName, ScreenshotMode, Step, StepAction, StepContext, StepExecuteParams};
use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::model::{step_label, wire_name};
use crate::project::{Project, TestEntry};
use crate::runner::RunStepInfo;
use crate::sidecar::Sidecar;
use crate::store::{NewRun, NewTestResult, Status, StepRecord, Store, now_ms};

/// One manual execution of one test.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ManualSession {
    pub run_id: String,
    pub test_result_id: String,
    pub test_id: String,
    pub title: String,
    pub preconditions: Option<String>,
    pub steps: Vec<ManualStepInfo>,
    pub artifact_dir: String,
    #[serde(skip)]
    started_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ManualStepInfo {
    #[serde(flatten)]
    pub info: RunStepInfo,
    /// True when a person must judge the step (manual action or manual test).
    pub manual: bool,
    pub description: Option<String>,
    pub expected: Option<String>,
}

/// Settings for executing automated steps during a manual run.
#[derive(Debug, Clone)]
pub struct ExecContext {
    pub base_url: Option<String>,
    pub default_timeout_ms: u64,
    /// Variables (environment, project, global, secrets) for `{{name}}` in steps.
    pub vars: crate::vars::Vars,
}

/// The tester's verdict for one step.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub status: Status,
    pub actual_result: Option<String>,
    pub notes: Option<String>,
}

fn base_record(index: u32, step: &Step) -> StepRecord {
    StepRecord {
        step_index: index,
        step_id: step.id.clone(),
        action: wire_name(&step.action),
        label: step_label(step),
        status: Status::Skipped,
        #[allow(clippy::cast_precision_loss)]
        started_at: now_ms() as f64,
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

impl ManualSession {
    pub async fn start(
        project: &Project,
        store: &Store,
        entry: &TestEntry,
        case: &qa_protocol::TestCase,
        browser: BrowserName,
        viewport: (u32, u32),
        user: &str,
    ) -> Result<Self, CoreError> {
        let run_id = uuid::Uuid::now_v7().to_string();
        let test_result_id = uuid::Uuid::now_v7().to_string();
        let started_at = now_ms();
        store
            .create_run(
                &NewRun {
                    id: &run_id,
                    kind: "manual",
                    name: &case.title,
                    trigger: "ui",
                    browser: &wire_name(&browser),
                    viewport,
                    base_url: project.manifest.base_url.as_deref(),
                    created_by: user,
                    started_at,
                },
                &[NewTestResult {
                    id: &test_result_id,
                    test_id: &entry.id,
                    test_path: &entry.path,
                    title: &case.title,
                }],
            )
            .await?;
        let artifact_dir: PathBuf = project.artifacts_dir().join(&run_id).join("01-manual");
        store.start_test(&test_result_id, started_at, Some(&artifact_dir.to_string_lossy())).await?;
        let all_manual = Project::is_manual(case);
        let steps = case
            .steps
            .iter()
            .enumerate()
            .map(|(i, s)| ManualStepInfo {
                info: RunStepInfo {
                    index: u32::try_from(i).unwrap_or(u32::MAX),
                    step_id: s.id.clone(),
                    action: wire_name(&s.action),
                    label: step_label(s),
                    enabled: s.enabled != Some(false),
                },
                manual: all_manual || matches!(s.action, StepAction::Manual),
                description: s.description.clone(),
                expected: s.expected.clone(),
            })
            .collect();
        Ok(Self {
            run_id,
            test_result_id,
            test_id: entry.id.clone(),
            title: case.title.clone(),
            preconditions: case.preconditions.clone(),
            steps,
            artifact_dir: artifact_dir.to_string_lossy().to_string(),
            started_at,
        })
    }

    /// Record the tester's verdict for a step.
    pub async fn record(
        &self,
        store: &Store,
        step: &Step,
        index: u32,
        v: Verdict,
    ) -> Result<StepRecord, CoreError> {
        let rec = StepRecord {
            status: v.status,
            manual: true,
            actual_result: v.actual_result.filter(|s| !s.trim().is_empty()),
            notes: v.notes.filter(|s| !s.trim().is_empty()),
            expected: step.expected.clone(),
            ..base_record(index, step)
        };
        store.record_step(&self.test_result_id, &rec).await?;
        Ok(rec)
    }

    /// Execute an automated step of a hybrid test in `session_id` and record it.
    pub async fn execute(
        &self,
        store: &Store,
        sidecar: &Sidecar,
        session_id: &str,
        step: &Step,
        index: u32,
        ctx: &ExecContext,
    ) -> Result<StepRecord, CoreError> {
        let (base_url, default_timeout_ms) = (ctx.base_url.clone(), ctx.default_timeout_ms);
        let step = &ctx.vars.resolve_step(step).map_err(|e| CoreError::Protocol(e.to_string()))?;
        let params = StepExecuteParams {
            session_id: session_id.into(),
            step_index: u64::from(index),
            step: step.clone(),
            context: StepContext {
                base_url,
                default_timeout_ms,
                highlight_ms: 250,
                screenshot: ScreenshotMode::OnFailure,
                dom_snapshot_on_failure: Some(true),
                artifact_dir: Some(self.artifact_dir.clone()),
                baseline_dir: None,
            },
        };
        let timeout = Duration::from_millis(step.timeout_ms.unwrap_or(default_timeout_ms) + 15_000);
        let r = sidecar.call_with_timeout(&params, timeout).await?;
        let rec = crate::runner::from_result(base_record(index, step), &r);
        store.record_step(&self.test_result_id, &rec).await?;
        Ok(rec)
    }

    pub async fn attach(&self, store: &Store, step_index: Option<u32>, path: &str) -> Result<(), CoreError> {
        Ok(store.add_attachment(&self.test_result_id, step_index, path).await?)
    }

    /// Finish: the test status follows the worst verdict. Unjudged steps count as
    /// skipped; `abandon` marks the run stopped.
    pub async fn finish(
        &self,
        store: &Store,
        records: &[StepRecord],
        abandon: bool,
    ) -> Result<Status, CoreError> {
        let has = |s: Status| records.iter().any(|r| r.status == s);
        let status = if abandon {
            Status::Stopped
        } else if has(Status::Failed) || has(Status::Error) {
            Status::Failed
        } else if has(Status::Blocked) {
            Status::Blocked
        } else if has(Status::Passed) {
            Status::Passed
        } else {
            Status::Skipped
        };
        let now = now_ms();
        let first_problem =
            records.iter().find(|r| matches!(r.status, Status::Failed | Status::Blocked)).map(|r| {
                r.actual_result
                    .clone()
                    .or_else(|| r.error_message.clone())
                    .unwrap_or_else(|| format!("Step {} {}", r.step_index + 1, r.status.as_str()))
            });
        store
            .finish_test(&self.test_result_id, status, now, now - self.started_at, first_problem.as_deref())
            .await?;
        let run_status = if status == Status::Blocked { Status::Failed } else { status };
        store.finish_run(&self.run_id, run_status, now).await?;
        Ok(status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::MANIFEST_FILE;

    #[tokio::test]
    async fn manual_session_records_verdicts_and_finishes() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(MANIFEST_FILE), "schemaVersion: 1\nname: P\n").unwrap();
        let mut p = Project::open(dir.path()).unwrap();
        let steps: Vec<Step> = serde_json::from_value(serde_json::json!([
            {"id": "a", "action": "manual", "description": "Open the app", "expected": "Home page shows"},
            {"id": "b", "action": "navigate", "value": "/"},
            {"id": "c", "action": "manual", "description": "Check logo", "expected": "Logo is indigo"}
        ]))
        .unwrap();
        p.create_test(&[], "Hybrid", steps, vec![], "ada").unwrap();
        let (entry, mut case) = p.load_test("TC-0001").unwrap();
        case.type_ = Some(qa_protocol::TestKind::Hybrid);
        let store = Store::in_memory().await.unwrap();
        let s = ManualSession::start(&p, &store, &entry, &case, BrowserName::Chromium, (800, 600), "ada")
            .await
            .unwrap();
        assert_eq!(s.steps.iter().map(|x| x.manual).collect::<Vec<_>>(), vec![true, false, true]);
        assert_eq!(s.steps[2].expected.as_deref(), Some("Logo is indigo"));

        let r1 = s
            .record(
                &store,
                &case.steps[0],
                0,
                Verdict { status: Status::Passed, actual_result: None, notes: None },
            )
            .await
            .unwrap();
        let r3 = s
            .record(
                &store,
                &case.steps[2],
                2,
                Verdict {
                    status: Status::Blocked,
                    actual_result: Some("Logo missing".into()),
                    notes: Some("CDN down".into()),
                },
            )
            .await
            .unwrap();
        s.attach(&store, Some(2), "/tmp/x.png").await.unwrap();
        assert_eq!(s.finish(&store, &[r1, r3], false).await.unwrap(), Status::Blocked);

        let d = store.run_detail(&s.run_id).await.unwrap();
        assert_eq!((d.run.kind.as_str(), d.run.status, d.run.failed), ("manual", Status::Failed, 1));
        let t = &d.tests[0];
        assert_eq!((t.status, t.error_message.as_deref()), (Status::Blocked, Some("Logo missing")));
        assert_eq!(t.steps[1].notes.as_deref(), Some("CDN down"));
        assert_eq!(t.steps[1].attachments, vec!["/tmp/x.png"]);
    }
}
