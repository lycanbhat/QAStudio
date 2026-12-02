//! SQLite run history (`.qastudio/qastudio.db`), migrated on open.

use std::collections::BTreeMap;
use std::path::Path;
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{FromRow, SqlitePool};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("database error: {0}")]
    Db(#[from] sqlx::Error),
    #[error("migration failed: {0}")]
    Migrate(#[from] sqlx::migrate::MigrateError),
    #[error("run {0} not found")]
    RunNotFound(String),
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// Status of a run, a test result or a step result (each uses a subset).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Queued,
    Running,
    Passed,
    Failed,
    Skipped,
    Stopped,
    Error,
    Interrupted,
    /// Manual verdict: the step could not be executed.
    Blocked,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Queued => "queued",
            Status::Running => "running",
            Status::Passed => "passed",
            Status::Failed => "failed",
            Status::Skipped => "skipped",
            Status::Stopped => "stopped",
            Status::Error => "error",
            Status::Interrupted => "interrupted",
            Status::Blocked => "blocked",
        }
    }
}

impl FromStr for Status {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s {
            "queued" => Status::Queued,
            "running" => Status::Running,
            "passed" => Status::Passed,
            "failed" => Status::Failed,
            "skipped" => Status::Skipped,
            "stopped" => Status::Stopped,
            "error" => Status::Error,
            "interrupted" => Status::Interrupted,
            "blocked" => Status::Blocked,
            other => return Err(format!("unknown status {other}")),
        })
    }
}

fn status(s: &str) -> Status {
    s.parse().unwrap_or(Status::Error)
}

#[derive(Debug, Clone)]
pub struct NewRun<'a> {
    pub id: &'a str,
    /// "automated" or "manual".
    pub kind: &'a str,
    pub name: &'a str,
    pub trigger: &'a str,
    pub browser: &'a str,
    pub viewport: (u32, u32),
    pub base_url: Option<&'a str>,
    pub created_by: &'a str,
    pub started_at: i64,
}

#[derive(Debug, Clone)]
pub struct NewTestResult<'a> {
    pub id: &'a str,
    pub test_id: &'a str,
    pub test_path: &'a str,
    pub title: &'a str,
}

/// A finished (or stopped/skipped) step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StepRecord {
    pub step_index: u32,
    pub step_id: String,
    pub action: String,
    pub label: String,
    pub status: Status,
    pub started_at: f64,
    pub duration_ms: f64,
    pub error_kind: Option<String>,
    pub error_message: Option<String>,
    pub expected: Option<String>,
    pub actual: Option<String>,
    pub skip_reason: Option<String>,
    pub screenshot_path: Option<String>,
    #[serde(default)]
    pub dom_snapshot_path: Option<String>,
    #[serde(default)]
    pub visual_baseline_path: Option<String>,
    #[serde(default)]
    pub visual_actual_path: Option<String>,
    #[serde(default)]
    pub visual_diff_path: Option<String>,
    #[serde(default)]
    pub visual_diff_percent: Option<f64>,
    pub healed_with: Option<u32>,
    pub url: Option<String>,
    /// Judged by a person (manual run) rather than automation.
    #[serde(default)]
    pub manual: bool,
    #[serde(default)]
    pub actual_result: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// Attachment file paths (screenshots added by the tester).
    #[serde(default)]
    pub attachments: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub id: String,
    pub name: String,
    pub status: Status,
    pub trigger: String,
    pub kind: String,
    pub browser: String,
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub base_url: Option<String>,
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
    pub started_at: f64,
    pub finished_at: Option<f64>,
    pub duration_ms: Option<f64>,
    pub created_by: String,
    /// Machine the run happened on, e.g. "macOS 15.2 (arm64)".
    pub os: Option<String>,
    /// e.g. "Asia/Kolkata (UTC+05:30)".
    pub time_zone: Option<String>,
    /// e.g. "131.0.6778.33".
    pub browser_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TestResultDetail {
    pub id: String,
    pub ordinal: u32,
    pub test_id: String,
    pub test_path: String,
    pub title: String,
    pub status: Status,
    pub attempt: u32,
    pub started_at: Option<f64>,
    pub duration_ms: Option<f64>,
    pub error_message: Option<String>,
    pub artifact_dir: Option<String>,
    pub video_path: Option<String>,
    pub trace_path: Option<String>,
    pub har_path: Option<String>,
    pub steps: Vec<StepRecord>,
    /// Attachments not tied to a step.
    pub attachments: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConsoleRecord {
    pub level: String,
    pub text: String,
    pub url: Option<String>,
    pub line: Option<u32>,
    pub col: Option<u32>,
    pub timestamp: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PageErrorRecord {
    pub name: String,
    pub message: String,
    pub stack: Option<String>,
    pub timestamp: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NetworkRecord {
    pub request_id: String,
    pub method: String,
    pub url: String,
    pub resource_type: String,
    pub status: Option<i32>,
    pub status_text: Option<String>,
    pub request_headers: BTreeMap<String, String>,
    pub response_headers: BTreeMap<String, String>,
    pub post_data: Option<String>,
    pub response_body: Option<String>,
    pub response_body_truncated: bool,
    pub mime_type: Option<String>,
    pub duration_ms: Option<f64>,
    pub size_bytes: Option<f64>,
    pub error_text: Option<String>,
    pub mocked: bool,
    pub timestamp: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TestEvidence {
    pub video_path: Option<String>,
    pub trace_path: Option<String>,
    pub har_path: Option<String>,
    pub console: Vec<ConsoleRecord>,
    pub errors: Vec<PageErrorRecord>,
    pub network: Vec<NetworkRecord>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RunDetail {
    pub run: RunSummary,
    pub tests: Vec<TestResultDetail>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LinkedBugRecord {
    pub id: String,
    pub run_id: String,
    pub test_result_id: String,
    pub test_id: String,
    pub step_index: u32,
    pub tracker: String,
    pub issue_key: String,
    pub issue_url: String,
    pub title: String,
    pub created_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RunTrendPoint {
    pub run_id: String,
    pub name: String,
    pub status: Status,
    pub started_at: f64,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
    pub total: u32,
    pub pass_rate: f64,
    pub duration_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FlakyTestMetric {
    pub test_id: String,
    pub title: String,
    pub total_runs: u32,
    pub passed_count: u32,
    pub failed_count: u32,
    pub retried_pass_count: u32,
    pub flaky_rate: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SlowestTestMetric {
    pub test_id: String,
    pub title: String,
    pub avg_duration_ms: f64,
    pub max_duration_ms: f64,
    pub runs_count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TagCoverageMetric {
    pub tag: String,
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub not_run: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ReqCoverageMetric {
    pub id: String,
    pub title: Option<String>,
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub not_run: u32,
    pub uncovered: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsReport {
    pub trends: Vec<RunTrendPoint>,
    pub flaky: Vec<FlakyTestMetric>,
    pub slowest: Vec<SlowestTestMetric>,
    pub tags: Vec<TagCoverageMetric>,
    pub requirements: Vec<ReqCoverageMetric>,
}

#[derive(FromRow)]
struct RunRow {
    id: String,
    name: String,
    status: String,
    trigger: String,
    kind: String,
    browser: String,
    viewport_width: i64,
    viewport_height: i64,
    base_url: Option<String>,
    total: i64,
    passed: i64,
    failed: i64,
    skipped: i64,
    started_at: i64,
    finished_at: Option<i64>,
    duration_ms: Option<i64>,
    created_by: String,
    os: Option<String>,
    time_zone: Option<String>,
    browser_version: Option<String>,
}

fn u32_of(v: i64) -> u32 {
    u32::try_from(v.max(0)).unwrap_or(u32::MAX)
}

#[allow(clippy::cast_precision_loss)] // ms timestamps fit comfortably in f64
fn f64_of(v: i64) -> f64 {
    v as f64
}

impl From<RunRow> for RunSummary {
    fn from(r: RunRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            status: status(&r.status),
            trigger: r.trigger,
            kind: r.kind,
            browser: r.browser,
            viewport_width: u32_of(r.viewport_width),
            viewport_height: u32_of(r.viewport_height),
            base_url: r.base_url,
            total: u32_of(r.total),
            passed: u32_of(r.passed),
            failed: u32_of(r.failed),
            skipped: u32_of(r.skipped),
            started_at: f64_of(r.started_at),
            finished_at: r.finished_at.map(f64_of),
            duration_ms: r.duration_ms.map(f64_of),
            created_by: r.created_by,
            os: r.os,
            time_zone: r.time_zone,
            browser_version: r.browser_version,
        }
    }
}

#[derive(FromRow)]
struct TestRow {
    id: String,
    ordinal: i64,
    test_id: String,
    test_path: String,
    title: String,
    status: String,
    attempt: i64,
    started_at: Option<i64>,
    duration_ms: Option<i64>,
    error_message: Option<String>,
    artifact_dir: Option<String>,
    video_path: Option<String>,
    trace_path: Option<String>,
    har_path: Option<String>,
}

#[derive(FromRow)]
struct StepRow {
    test_result_id: String,
    step_index: i64,
    step_id: String,
    action: String,
    label: String,
    status: String,
    started_at: i64,
    duration_ms: i64,
    error_kind: Option<String>,
    error_message: Option<String>,
    expected: Option<String>,
    actual: Option<String>,
    skip_reason: Option<String>,
    screenshot_path: Option<String>,
    dom_snapshot_path: Option<String>,
    visual_baseline_path: Option<String>,
    visual_actual_path: Option<String>,
    visual_diff_path: Option<String>,
    visual_diff_percent: Option<f64>,
    healed_with: Option<i64>,
    url: Option<String>,
    manual: i64,
    actual_result: Option<String>,
    notes: Option<String>,
}

impl From<StepRow> for StepRecord {
    fn from(r: StepRow) -> Self {
        Self {
            step_index: u32_of(r.step_index),
            step_id: r.step_id,
            action: r.action,
            label: r.label,
            status: status(&r.status),
            started_at: f64_of(r.started_at),
            duration_ms: f64_of(r.duration_ms),
            error_kind: r.error_kind,
            error_message: r.error_message,
            expected: r.expected,
            actual: r.actual,
            skip_reason: r.skip_reason,
            screenshot_path: r.screenshot_path,
            dom_snapshot_path: r.dom_snapshot_path,
            visual_baseline_path: r.visual_baseline_path,
            visual_actual_path: r.visual_actual_path,
            visual_diff_path: r.visual_diff_path,
            visual_diff_percent: r.visual_diff_percent,
            healed_with: r.healed_with.map(u32_of),
            url: r.url,
            manual: r.manual != 0,
            actual_result: r.actual_result,
            notes: r.notes,
            attachments: Vec::new(),
        }
    }
}

#[allow(clippy::cast_possible_truncation)] // ms values; f64 -> i64 is intended
fn ms(v: f64) -> i64 {
    v.round() as i64
}

#[derive(Debug, Clone)]
pub struct Store {
    pool: SqlitePool,
}

impl Store {
    /// Open (creating if needed) and migrate. Runs left `running` by a crash become `interrupted`.
    pub async fn open(path: &Path) -> Result<Self, StoreError> {
        let opts = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new().max_connections(4).connect_with(opts).await?;
        sqlx::migrate!("./migrations").run(&pool).await?;
        let store = Self { pool };
        store.mark_interrupted().await?;
        Ok(store)
    }

    /// In-memory database (tests).
    pub async fn in_memory() -> Result<Self, StoreError> {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        let pool = SqlitePoolOptions::new().max_connections(1).connect_with(opts).await?;
        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok(Self { pool })
    }

    async fn mark_interrupted(&self) -> Result<(), StoreError> {
        let now = now_ms();
        sqlx::query("UPDATE runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'")
            .bind(now)
            .execute(&self.pool)
            .await?;
        sqlx::query("UPDATE test_results SET status = 'interrupted' WHERE status IN ('running', 'queued')")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Insert a run and its queued test results atomically.
    pub async fn create_run(&self, run: &NewRun<'_>, tests: &[NewTestResult<'_>]) -> Result<(), StoreError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO runs (id, name, status, trigger, browser, viewport_width, viewport_height, base_url,
                               total, started_at, created_by, kind, os, time_zone)
             VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(run.id)
        .bind(run.name)
        .bind(run.trigger)
        .bind(run.browser)
        .bind(i64::from(run.viewport.0))
        .bind(i64::from(run.viewport.1))
        .bind(run.base_url)
        .bind(i64::try_from(tests.len()).unwrap_or(i64::MAX))
        .bind(run.started_at)
        .bind(run.created_by)
        .bind(run.kind)
        .bind(crate::env::os_description())
        .bind(crate::env::time_zone())
        .execute(&mut *tx)
        .await?;
        for (i, t) in tests.iter().enumerate() {
            sqlx::query(
                "INSERT INTO test_results (id, run_id, ordinal, test_id, test_path, title, status)
                 VALUES (?, ?, ?, ?, ?, ?, 'queued')",
            )
            .bind(t.id)
            .bind(run.id)
            .bind(i64::try_from(i).unwrap_or(i64::MAX))
            .bind(t.test_id)
            .bind(t.test_path)
            .bind(t.title)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// The most recent finished run that included `test_id`.
    pub async fn latest_run_with(&self, test_id: &str) -> Result<Option<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "SELECT tr.run_id FROM test_results tr JOIN runs r ON r.id = tr.run_id
             WHERE tr.test_id = ? AND tr.status NOT IN ('queued', 'running')
             ORDER BY r.started_at DESC LIMIT 1",
        )
        .bind(test_id)
        .fetch_optional(&self.pool)
        .await?)
    }

    /// The browser version, once the first session of the run is open.
    pub async fn set_browser_version(&self, run_id: &str, version: &str) -> Result<(), StoreError> {
        sqlx::query("UPDATE runs SET browser_version = ? WHERE id = ? AND browser_version IS NULL")
            .bind(version)
            .bind(run_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// A new attempt (retry) of the test at `ordinal`.
    #[allow(clippy::too_many_arguments)]
    pub async fn add_attempt(
        &self,
        run_id: &str,
        ordinal: usize,
        id: &str,
        test_id: &str,
        test_path: &str,
        title: &str,
        attempt: u32,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO test_results (id, run_id, ordinal, test_id, test_path, title, status, attempt)
             VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)",
        )
        .bind(id)
        .bind(run_id)
        .bind(i64::try_from(ordinal).unwrap_or(i64::MAX))
        .bind(test_id)
        .bind(test_path)
        .bind(title)
        .bind(i64::from(attempt))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn start_test(
        &self,
        id: &str,
        started_at: i64,
        artifact_dir: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE test_results SET status = 'running', started_at = ?, artifact_dir = ? WHERE id = ?",
        )
        .bind(started_at)
        .bind(artifact_dir)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn record_step(&self, test_result_id: &str, s: &StepRecord) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT OR REPLACE INTO step_results
               (test_result_id, step_index, step_id, action, label, status, started_at, duration_ms, error_kind,
                error_message, expected, actual, skip_reason, screenshot_path, dom_snapshot_path,
                visual_baseline_path, visual_actual_path, visual_diff_path, visual_diff_percent,
                healed_with, url, manual, actual_result, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(test_result_id)
        .bind(i64::from(s.step_index))
        .bind(&s.step_id)
        .bind(&s.action)
        .bind(&s.label)
        .bind(s.status.as_str())
        .bind(ms(s.started_at))
        .bind(ms(s.duration_ms))
        .bind(&s.error_kind)
        .bind(&s.error_message)
        .bind(&s.expected)
        .bind(&s.actual)
        .bind(&s.skip_reason)
        .bind(&s.screenshot_path)
        .bind(&s.dom_snapshot_path)
        .bind(&s.visual_baseline_path)
        .bind(&s.visual_actual_path)
        .bind(&s.visual_diff_path)
        .bind(s.visual_diff_percent)
        .bind(s.healed_with.map(i64::from))
        .bind(&s.url)
        .bind(i64::from(s.manual))
        .bind(&s.actual_result)
        .bind(&s.notes)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn finish_test(
        &self,
        id: &str,
        status: Status,
        finished_at: i64,
        duration_ms: i64,
        error_message: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE test_results SET status = ?, finished_at = ?, duration_ms = ?, error_message = ? WHERE id = ?",
        )
        .bind(status.as_str())
        .bind(finished_at)
        .bind(duration_ms)
        .bind(error_message)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Close a run; counts come from each test's latest attempt.
    pub async fn finish_run(&self, run_id: &str, status: Status, finished_at: i64) -> Result<(), StoreError> {
        sqlx::query(
            "UPDATE runs SET status = ?, finished_at = ?, duration_ms = ? - started_at,
               passed  = (SELECT COUNT(*) FROM test_results t WHERE t.run_id = runs.id AND t.status = 'passed'
                          AND t.attempt = (SELECT MAX(u.attempt) FROM test_results u WHERE u.run_id = t.run_id AND u.ordinal = t.ordinal)),
               failed  = (SELECT COUNT(*) FROM test_results t WHERE t.run_id = runs.id AND t.status IN ('failed', 'error', 'blocked')
                          AND t.attempt = (SELECT MAX(u.attempt) FROM test_results u WHERE u.run_id = t.run_id AND u.ordinal = t.ordinal)),
               skipped = (SELECT COUNT(*) FROM test_results t WHERE t.run_id = runs.id AND t.status IN ('skipped', 'stopped', 'queued', 'interrupted')
                          AND t.attempt = (SELECT MAX(u.attempt) FROM test_results u WHERE u.run_id = t.run_id AND u.ordinal = t.ordinal))
             WHERE id = ?",
        )
        .bind(status.as_str())
        .bind(finished_at)
        .bind(finished_at)
        .bind(run_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_runs(&self, limit: u32) -> Result<Vec<RunSummary>, StoreError> {
        let rows: Vec<RunRow> = sqlx::query_as("SELECT * FROM runs ORDER BY started_at DESC LIMIT ?")
            .bind(i64::from(limit))
            .fetch_all(&self.pool)
            .await?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub async fn run_detail(&self, run_id: &str) -> Result<RunDetail, StoreError> {
        let run: RunRow = sqlx::query_as("SELECT * FROM runs WHERE id = ?")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| StoreError::RunNotFound(run_id.into()))?;
        let tests: Vec<TestRow> = sqlx::query_as(
            "SELECT id, ordinal, test_id, test_path, title, status, attempt, started_at, duration_ms, error_message,
                    artifact_dir, video_path, trace_path, har_path
             FROM test_results WHERE run_id = ? ORDER BY ordinal, attempt",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;
        let steps: Vec<StepRow> = sqlx::query_as(
            "SELECT s.* FROM step_results s JOIN test_results t ON t.id = s.test_result_id
             WHERE t.run_id = ? ORDER BY t.ordinal, t.attempt, s.step_index",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;
        let mut details: Vec<TestResultDetail> = tests
            .into_iter()
            .map(|t| TestResultDetail {
                id: t.id,
                ordinal: u32_of(t.ordinal),
                test_id: t.test_id,
                test_path: t.test_path,
                title: t.title,
                status: status(&t.status),
                attempt: u32_of(t.attempt),
                started_at: t.started_at.map(f64_of),
                duration_ms: t.duration_ms.map(f64_of),
                error_message: t.error_message,
                artifact_dir: t.artifact_dir,
                video_path: t.video_path,
                trace_path: t.trace_path,
                har_path: t.har_path,
                steps: Vec::new(),
                attachments: Vec::new(),
            })
            .collect();
        for s in steps {
            if let Some(t) = details.iter_mut().find(|t| t.id == s.test_result_id) {
                t.steps.push(s.into());
            }
        }
        let atts: Vec<(String, Option<i64>, String)> = sqlx::query_as(
            "SELECT a.test_result_id, a.step_index, a.path FROM attachments a JOIN test_results t ON t.id = a.test_result_id
             WHERE t.run_id = ? ORDER BY a.created_at",
        )
        .bind(run_id)
        .fetch_all(&self.pool)
        .await?;
        for (tr, idx, path) in atts {
            let Some(t) = details.iter_mut().find(|t| t.id == tr) else { continue };
            match idx.and_then(|i| t.steps.iter_mut().find(|s| i64::from(s.step_index) == i)) {
                Some(step) => step.attachments.push(path),
                None => t.attachments.push(path),
            }
        }
        Ok(RunDetail { run: run.into(), tests: details })
    }

    pub async fn add_attachment(
        &self,
        test_result_id: &str,
        step_index: Option<u32>,
        path: &str,
    ) -> Result<(), StoreError> {
        sqlx::query("INSERT INTO attachments (id, test_result_id, step_index, path, created_at) VALUES (?, ?, ?, ?, ?)")
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(test_result_id)
            .bind(step_index.map(i64::from))
            .bind(path)
            .bind(now_ms())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_test_artifacts(
        &self,
        test_result_id: &str,
        video_path: Option<&str>,
        trace_path: Option<&str>,
        har_path: Option<&str>,
    ) -> Result<(), StoreError> {
        sqlx::query("UPDATE test_results SET video_path = ?, trace_path = ?, har_path = ? WHERE id = ?")
            .bind(video_path)
            .bind(trace_path)
            .bind(har_path)
            .bind(test_result_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn record_test_evidence(
        &self,
        test_result_id: &str,
        console: &[ConsoleRecord],
        errors: &[PageErrorRecord],
        network: &[NetworkRecord],
    ) -> Result<(), StoreError> {
        let mut tx = self.pool.begin().await?;
        for c in console {
            sqlx::query(
                "INSERT INTO console_logs (test_result_id, level, text, url, line, col, timestamp)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(test_result_id)
            .bind(&c.level)
            .bind(&c.text)
            .bind(&c.url)
            .bind(c.line.map(i64::from))
            .bind(c.col.map(i64::from))
            .bind(ms(c.timestamp))
            .execute(&mut *tx)
            .await?;
        }
        for e in errors {
            sqlx::query(
                "INSERT INTO page_errors (test_result_id, name, message, stack, timestamp)
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(test_result_id)
            .bind(&e.name)
            .bind(&e.message)
            .bind(&e.stack)
            .bind(ms(e.timestamp))
            .execute(&mut *tx)
            .await?;
        }
        for n in network {
            let req_h = serde_json::to_string(&n.request_headers).ok();
            let res_h = serde_json::to_string(&n.response_headers).ok();
            sqlx::query(
                "INSERT INTO network_requests
                   (test_result_id, request_id, method, url, resource_type, status, status_text,
                    request_headers, response_headers, post_data, response_body, response_body_truncated,
                    mime_type, duration_ms, size_bytes, error_text, mocked, timestamp)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(test_result_id)
            .bind(&n.request_id)
            .bind(&n.method)
            .bind(&n.url)
            .bind(&n.resource_type)
            .bind(n.status.map(i64::from))
            .bind(&n.status_text)
            .bind(req_h)
            .bind(res_h)
            .bind(&n.post_data)
            .bind(&n.response_body)
            .bind(i64::from(n.response_body_truncated))
            .bind(&n.mime_type)
            .bind(n.duration_ms)
            .bind(n.size_bytes.map(ms))
            .bind(&n.error_text)
            .bind(i64::from(n.mocked))
            .bind(ms(n.timestamp))
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn test_evidence(&self, test_result_id: &str) -> Result<TestEvidence, StoreError> {
        let paths: Option<(Option<String>, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT video_path, trace_path, har_path FROM test_results WHERE id = ?")
                .bind(test_result_id)
                .fetch_optional(&self.pool)
                .await?;
        let (video_path, trace_path, har_path) = paths.unwrap_or((None, None, None));

        #[derive(FromRow)]
        struct ConsoleRow {
            level: String,
            text: String,
            url: Option<String>,
            line: Option<i64>,
            col: Option<i64>,
            timestamp: i64,
        }
        let c_rows: Vec<ConsoleRow> = sqlx::query_as(
            "SELECT level, text, url, line, col, timestamp FROM console_logs WHERE test_result_id = ? ORDER BY id",
        )
        .bind(test_result_id)
        .fetch_all(&self.pool)
        .await?;
        let console = c_rows
            .into_iter()
            .map(|r| ConsoleRecord {
                level: r.level,
                text: r.text,
                url: r.url,
                line: r.line.map(u32_of),
                col: r.col.map(u32_of),
                timestamp: f64_of(r.timestamp),
            })
            .collect();

        #[derive(FromRow)]
        struct ErrRow {
            name: String,
            message: String,
            stack: Option<String>,
            timestamp: i64,
        }
        let e_rows: Vec<ErrRow> = sqlx::query_as(
            "SELECT name, message, stack, timestamp FROM page_errors WHERE test_result_id = ? ORDER BY id",
        )
        .bind(test_result_id)
        .fetch_all(&self.pool)
        .await?;
        let errors = e_rows
            .into_iter()
            .map(|r| PageErrorRecord {
                name: r.name,
                message: r.message,
                stack: r.stack,
                timestamp: f64_of(r.timestamp),
            })
            .collect();

        #[derive(FromRow)]
        struct NetRow {
            request_id: String,
            method: String,
            url: String,
            resource_type: String,
            status: Option<i64>,
            status_text: Option<String>,
            request_headers: Option<String>,
            response_headers: Option<String>,
            post_data: Option<String>,
            response_body: Option<String>,
            response_body_truncated: i64,
            mime_type: Option<String>,
            duration_ms: Option<f64>,
            size_bytes: Option<i64>,
            error_text: Option<String>,
            mocked: i64,
            timestamp: i64,
        }
        let n_rows: Vec<NetRow> = sqlx::query_as(
            "SELECT request_id, method, url, resource_type, status, status_text, request_headers,
                    response_headers, post_data, response_body, response_body_truncated, mime_type,
                    duration_ms, size_bytes, error_text, mocked, timestamp
             FROM network_requests WHERE test_result_id = ? ORDER BY id",
        )
        .bind(test_result_id)
        .fetch_all(&self.pool)
        .await?;
        let network = n_rows
            .into_iter()
            .map(|r| NetworkRecord {
                request_id: r.request_id,
                method: r.method,
                url: r.url,
                resource_type: r.resource_type,
                status: r.status.and_then(|v| i32::try_from(v).ok()),
                status_text: r.status_text,
                request_headers: r
                    .request_headers
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
                response_headers: r
                    .response_headers
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
                post_data: r.post_data,
                response_body: r.response_body,
                response_body_truncated: r.response_body_truncated != 0,
                mime_type: r.mime_type,
                duration_ms: r.duration_ms,
                size_bytes: r.size_bytes.map(f64_of),
                error_text: r.error_text,
                mocked: r.mocked != 0,
                timestamp: f64_of(r.timestamp),
            })
            .collect();

        Ok(TestEvidence { video_path, trace_path, har_path, console, errors, network })
    }

    pub async fn record_linked_bug(&self, b: &LinkedBugRecord) -> Result<(), StoreError> {
        sqlx::query(
            "INSERT INTO linked_bugs
               (id, run_id, test_result_id, test_id, step_index, tracker, issue_key, issue_url, title, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&b.id)
        .bind(&b.run_id)
        .bind(&b.test_result_id)
        .bind(&b.test_id)
        .bind(i64::from(b.step_index))
        .bind(&b.tracker)
        .bind(&b.issue_key)
        .bind(&b.issue_url)
        .bind(&b.title)
        .bind(ms(b.created_at))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_linked_bugs(&self, run_id: Option<&str>) -> Result<Vec<LinkedBugRecord>, StoreError> {
        #[derive(FromRow)]
        struct BugRow {
            id: String,
            run_id: String,
            test_result_id: String,
            test_id: String,
            step_index: i64,
            tracker: String,
            issue_key: String,
            issue_url: String,
            title: String,
            created_at: i64,
        }
        let rows: Vec<BugRow> = if let Some(rid) = run_id {
            sqlx::query_as(
                "SELECT id, run_id, test_result_id, test_id, step_index, tracker, issue_key, issue_url, title, created_at
                 FROM linked_bugs WHERE run_id = ? ORDER BY created_at DESC",
            )
            .bind(rid)
            .fetch_all(&self.pool)
            .await?
        } else {
            sqlx::query_as(
                "SELECT id, run_id, test_result_id, test_id, step_index, tracker, issue_key, issue_url, title, created_at
                 FROM linked_bugs ORDER BY created_at DESC LIMIT 200",
            )
            .fetch_all(&self.pool)
            .await?
        };
        Ok(rows
            .into_iter()
            .map(|r| LinkedBugRecord {
                id: r.id,
                run_id: r.run_id,
                test_result_id: r.test_result_id,
                test_id: r.test_id,
                step_index: u32_of(r.step_index),
                tracker: r.tracker,
                issue_key: r.issue_key,
                issue_url: r.issue_url,
                title: r.title,
                created_at: f64_of(r.created_at),
            })
            .collect())
    }

    pub async fn analytics(
        &self,
        project_tests: &[crate::project::TestEntry],
        requirements: &[qa_protocol::RequirementDef],
        limit_runs: u32,
    ) -> Result<AnalyticsReport, StoreError> {
        let mut trends: Vec<RunTrendPoint> = self
            .list_runs(limit_runs)
            .await?
            .into_iter()
            .filter(|r| r.total > 0 && r.status != Status::Running)
            .map(|r| {
                let pass_rate = (f64::from(r.passed) / f64::from(r.total)) * 100.0;
                RunTrendPoint {
                    run_id: r.id,
                    name: r.name,
                    status: r.status,
                    started_at: r.started_at,
                    passed: r.passed,
                    failed: r.failed,
                    skipped: r.skipped,
                    total: r.total,
                    pass_rate: (pass_rate * 10.0).round() / 10.0,
                    duration_ms: r.duration_ms,
                }
            })
            .collect();
        trends.reverse();

        #[derive(FromRow)]
        struct TestAggRow {
            test_id: String,
            title: String,
            total_runs: i64,
            passed_count: i64,
            failed_count: i64,
            retried_pass_count: i64,
        }
        let agg_rows: Vec<TestAggRow> = sqlx::query_as(
            "SELECT test_id, MAX(title) AS title, COUNT(*) AS total_runs,
                    SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS passed_count,
                    SUM(CASE WHEN status IN ('failed', 'error') THEN 1 ELSE 0 END) AS failed_count,
                    SUM(CASE WHEN status = 'passed' AND attempt > 1 THEN 1 ELSE 0 END) AS retried_pass_count
             FROM test_results
             WHERE status IN ('passed', 'failed', 'error')
             GROUP BY test_id",
        )
        .fetch_all(&self.pool)
        .await?;

        let mut flaky: Vec<FlakyTestMetric> = agg_rows
            .into_iter()
            .filter(|r| (r.passed_count > 0 && r.failed_count > 0) || r.retried_pass_count > 0)
            .map(|r| {
                let total = u32_of(r.total_runs).max(1);
                let flips = u32_of(r.failed_count + r.retried_pass_count);
                let rate = ((f64::from(flips) / f64::from(total)) * 1000.0).round() / 10.0;
                FlakyTestMetric {
                    test_id: r.test_id,
                    title: r.title,
                    total_runs: u32_of(r.total_runs),
                    passed_count: u32_of(r.passed_count),
                    failed_count: u32_of(r.failed_count),
                    retried_pass_count: u32_of(r.retried_pass_count),
                    flaky_rate: rate.min(100.0),
                }
            })
            .collect();
        flaky.sort_by(|a, b| b.flaky_rate.total_cmp(&a.flaky_rate));

        #[derive(FromRow)]
        struct SlowRow {
            test_id: String,
            title: String,
            avg_duration_ms: f64,
            max_duration_ms: i64,
            runs_count: i64,
        }
        let slow_rows: Vec<SlowRow> = sqlx::query_as(
            "SELECT test_id, MAX(title) AS title,
                    AVG(duration_ms) AS avg_duration_ms,
                    MAX(duration_ms) AS max_duration_ms,
                    COUNT(*) AS runs_count
             FROM test_results
             WHERE duration_ms IS NOT NULL AND status IN ('passed', 'failed')
             GROUP BY test_id
             ORDER BY avg_duration_ms DESC
             LIMIT 10",
        )
        .fetch_all(&self.pool)
        .await?;
        let slowest = slow_rows
            .into_iter()
            .map(|r| SlowestTestMetric {
                test_id: r.test_id,
                title: r.title,
                avg_duration_ms: r.avg_duration_ms.round(),
                max_duration_ms: f64_of(r.max_duration_ms),
                runs_count: u32_of(r.runs_count),
            })
            .collect();

        #[derive(FromRow)]
        struct LatestRow {
            test_id: String,
            status: String,
        }
        let latest_rows: Vec<LatestRow> = sqlx::query_as(
            "SELECT tr.test_id, tr.status
             FROM test_results tr
             JOIN runs r ON r.id = tr.run_id
             WHERE tr.status IN ('passed', 'failed', 'error', 'skipped')
             ORDER BY r.started_at DESC, tr.attempt DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut latest_by_id: BTreeMap<String, Status> = BTreeMap::new();
        for row in latest_rows {
            latest_by_id.entry(row.test_id).or_insert_with(|| status(&row.status));
        }

        let active_tests: Vec<&crate::project::TestEntry> =
            project_tests.iter().filter(|t| !t.archived).collect();

        let mut tag_map: BTreeMap<String, TagCoverageMetric> = BTreeMap::new();
        for t in &active_tests {
            let st = latest_by_id.get(&t.id).copied();
            for tag in &t.tags {
                let e = tag_map.entry(tag.clone()).or_insert_with(|| TagCoverageMetric {
                    tag: tag.clone(),
                    total: 0,
                    passed: 0,
                    failed: 0,
                    not_run: 0,
                });
                e.total += 1;
                match st {
                    Some(Status::Passed) => e.passed += 1,
                    Some(Status::Failed | Status::Error) => e.failed += 1,
                    _ => e.not_run += 1,
                }
            }
        }
        let tags: Vec<TagCoverageMetric> = tag_map.into_values().collect();

        let mut req_map: BTreeMap<String, ReqCoverageMetric> = BTreeMap::new();
        for req in requirements {
            req_map.insert(
                req.id.clone(),
                ReqCoverageMetric {
                    id: req.id.clone(),
                    title: req.title.clone(),
                    total: 0,
                    passed: 0,
                    failed: 0,
                    not_run: 0,
                    uncovered: true,
                },
            );
        }
        for t in &active_tests {
            let st = latest_by_id.get(&t.id).copied();
            for req_id in &t.requirements {
                let e = req_map.entry(req_id.clone()).or_insert_with(|| ReqCoverageMetric {
                    id: req_id.clone(),
                    title: None,
                    total: 0,
                    passed: 0,
                    failed: 0,
                    not_run: 0,
                    uncovered: false,
                });
                e.uncovered = false;
                e.total += 1;
                match st {
                    Some(Status::Passed) => e.passed += 1,
                    Some(Status::Failed | Status::Error) => e.failed += 1,
                    _ => e.not_run += 1,
                }
            }
        }
        let reqs_out: Vec<ReqCoverageMetric> = req_map.into_values().collect();

        Ok(AnalyticsReport { trends, flaky, slowest, tags, requirements: reqs_out })
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(i: u32, status: Status) -> StepRecord {
        StepRecord {
            step_index: i,
            step_id: format!("s{i}"),
            action: "click".into(),
            label: "Click".into(),
            status,
            started_at: 1.0,
            duration_ms: 12.0,
            error_kind: (status == Status::Failed).then(|| "assertion".into()),
            error_message: (status == Status::Failed).then(|| "nope".into()),
            expected: None,
            actual: None,
            skip_reason: None,
            screenshot_path: None,
            dom_snapshot_path: None,
            visual_baseline_path: None,
            visual_actual_path: None,
            visual_diff_path: None,
            visual_diff_percent: None,
            healed_with: Some(1),
            url: Some("http://x".into()),
            manual: false,
            actual_result: None,
            notes: None,
            attachments: vec![],
        }
    }

    #[tokio::test]
    async fn records_a_run_and_reads_it_back() {
        let s = Store::in_memory().await.unwrap();
        let run = NewRun {
            id: "r1",
            kind: "automated",
            name: "Smoke",
            trigger: "ui",
            browser: "chromium",
            viewport: (1280, 720),
            base_url: Some("http://x"),
            created_by: "ada",
            started_at: 1000,
        };
        let tests = [
            NewTestResult { id: "t1", test_id: "TC-1", test_path: "tests/a.test.yaml", title: "A" },
            NewTestResult { id: "t2", test_id: "TC-2", test_path: "tests/b.test.yaml", title: "B" },
        ];
        s.create_run(&run, &tests).await.unwrap();
        s.start_test("t1", 1001, Some("/tmp/a")).await.unwrap();
        s.record_step("t1", &step(1, Status::Failed)).await.unwrap();
        s.record_step("t1", &step(0, Status::Passed)).await.unwrap();
        s.finish_test("t1", Status::Failed, 1100, 99, Some("nope")).await.unwrap();
        s.finish_test("t2", Status::Passed, 1200, 50, None).await.unwrap();
        s.finish_run("r1", Status::Failed, 1500).await.unwrap();

        let runs = s.list_runs(10).await.unwrap();
        assert_eq!(runs.len(), 1);
        let r = &runs[0];
        assert_eq!((r.status, r.total, r.passed, r.failed, r.skipped), (Status::Failed, 2, 1, 1, 0));
        assert_eq!(r.duration_ms, Some(500.0));

        let d = s.run_detail("r1").await.unwrap();
        assert_eq!(d.tests.len(), 2);
        assert_eq!(d.tests[0].steps.iter().map(|s| s.step_index).collect::<Vec<_>>(), vec![0, 1]);
        assert_eq!(d.tests[0].steps[1].error_message.as_deref(), Some("nope"));
        assert_eq!(d.tests[0].steps[1].healed_with, Some(1));
        assert_eq!(d.tests[1].status, Status::Passed);
        assert!(matches!(s.run_detail("nope").await, Err(StoreError::RunNotFound(_))));

        // A retry of t1 that passes: counts use the latest attempt only.
        s.add_attempt("r1", 0, "t1b", "TC-1", "tests/a.test.yaml", "A", 2).await.unwrap();
        s.finish_test("t1b", Status::Passed, 1600, 10, None).await.unwrap();
        s.finish_run("r1", Status::Passed, 1700).await.unwrap();
        let r = &s.list_runs(10).await.unwrap()[0];
        assert_eq!((r.passed, r.failed, r.total), (2, 0, 2));
        let d = s.run_detail("r1").await.unwrap();
        assert_eq!(
            d.tests.iter().map(|t| (t.ordinal, t.attempt)).collect::<Vec<_>>(),
            vec![(0, 1), (0, 2), (1, 1)]
        );

        // Manual verdicts and attachments.
        let mut m = step(2, Status::Blocked);
        m.manual = true;
        m.actual_result = Some("Spinner never stops".into());
        m.notes = Some("Env down".into());
        s.record_step("t2", &m).await.unwrap();
        s.add_attachment("t2", Some(2), "/tmp/a.png").await.unwrap();
        s.add_attachment("t2", None, "/tmp/b.png").await.unwrap();
        let d = s.run_detail("r1").await.unwrap();
        let t2 = d.tests.iter().find(|t| t.id == "t2").unwrap();
        let st = &t2.steps[0];
        assert_eq!(
            (st.status, st.manual, st.actual_result.as_deref()),
            (Status::Blocked, true, Some("Spinner never stops"))
        );
        assert_eq!(st.attachments, vec!["/tmp/a.png"]);
        assert_eq!(t2.attachments, vec!["/tmp/b.png"]);
        assert_eq!(d.run.kind, "automated");
    }

    #[tokio::test]
    async fn marks_crashed_runs_interrupted_on_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("q.db");
        {
            let s = Store::open(&path).await.unwrap();
            let run = NewRun {
                id: "r1",
                kind: "manual",
                name: "x",
                trigger: "ui",
                browser: "chromium",
                viewport: (1, 1),
                base_url: None,
                created_by: "a",
                started_at: 1,
            };
            s.create_run(&run, &[NewTestResult { id: "t1", test_id: "a", test_path: "a", title: "a" }])
                .await
                .unwrap();
            s.close().await;
        }
        let s = Store::open(&path).await.unwrap();
        let d = s.run_detail("r1").await.unwrap();
        assert_eq!(d.run.status, Status::Interrupted);
        assert_eq!(d.tests[0].status, Status::Interrupted);
    }

    #[tokio::test]
    async fn computes_analytics_and_linked_bugs() {
        let s = Store::in_memory().await.unwrap();
        let r1 = NewRun {
            id: "r1",
            kind: "automated",
            name: "Run 1",
            trigger: "ui",
            browser: "chromium",
            viewport: (1280, 720),
            base_url: None,
            created_by: "ada",
            started_at: 100,
        };
        s.create_run(
            &r1,
            &[
                NewTestResult { id: "r1t1", test_id: "TC-1", test_path: "a.yaml", title: "Login" },
                NewTestResult { id: "r1t2", test_id: "TC-2", test_path: "b.yaml", title: "Checkout" },
            ],
        )
        .await
        .unwrap();
        s.finish_test("r1t1", Status::Passed, 200, 120, None).await.unwrap();
        s.finish_test("r1t2", Status::Failed, 500, 900, Some("boom")).await.unwrap();
        s.add_attempt("r1", 1, "r1t2_retry", "TC-2", "b.yaml", "Checkout", 2).await.unwrap();
        s.finish_test("r1t2_retry", Status::Passed, 900, 800, None).await.unwrap();
        s.finish_run("r1", Status::Passed, 1000).await.unwrap();

        let entries = vec![
            crate::project::TestEntry {
                id: "TC-1".into(),
                title: "Login".into(),
                path: "a.yaml".into(),
                folders: vec![],
                tags: vec!["smoke".into()],
                priority: None,
                kind: "automated".into(),
                step_count: 1,
                requirements: vec!["REQ-1".into()],
                owner: None,
                archived: false,
                custom: Default::default(),
                error: None,
            },
            crate::project::TestEntry {
                id: "TC-2".into(),
                title: "Checkout".into(),
                path: "b.yaml".into(),
                folders: vec![],
                tags: vec!["smoke".into(), "checkout".into()],
                priority: None,
                kind: "automated".into(),
                step_count: 1,
                requirements: vec![],
                owner: None,
                archived: false,
                custom: Default::default(),
                error: None,
            },
        ];
        let reqs = vec![
            qa_protocol::RequirementDef { id: "REQ-1".into(), title: Some("Auth".into()) },
            qa_protocol::RequirementDef { id: "REQ-2".into(), title: Some("Empty".into()) },
        ];
        let report = s.analytics(&entries, &reqs, 10).await.unwrap();
        assert_eq!(report.trends.len(), 1);
        assert_eq!(report.trends[0].pass_rate, 100.0);
        assert_eq!(report.flaky.len(), 1);
        assert_eq!(report.flaky[0].test_id, "TC-2");
        assert_eq!(report.slowest[0].test_id, "TC-2");
        assert_eq!(report.tags.iter().find(|t| t.tag == "smoke").unwrap().passed, 2);
        assert!(report.requirements.iter().find(|r| r.id == "REQ-2").unwrap().uncovered);

        s.record_linked_bug(&LinkedBugRecord {
            id: "b1".into(),
            run_id: "r1".into(),
            test_result_id: "r1t2".into(),
            test_id: "TC-2".into(),
            step_index: 0,
            tracker: "jira".into(),
            issue_key: "QA-9".into(),
            issue_url: "https://jira.example/browse/QA-9".into(),
            title: "Checkout fails intermittently".into(),
            created_at: 950.0,
        })
        .await
        .unwrap();
        let bugs = s.list_linked_bugs(Some("r1")).await.unwrap();
        assert_eq!(bugs.len(), 1);
        assert_eq!(bugs[0].issue_key, "QA-9");
    }
}
