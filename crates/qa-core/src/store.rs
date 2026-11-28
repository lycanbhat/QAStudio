//! SQLite run history (`.qastudio/qastudio.db`), migrated on open.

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
    pub steps: Vec<StepRecord>,
    /// Attachments not tied to a step.
    pub attachments: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RunDetail {
    pub run: RunSummary,
    pub tests: Vec<TestResultDetail>,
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
                               total, started_at, created_by, kind)
             VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                error_message, expected, actual, skip_reason, screenshot_path, healed_with, url, manual,
                actual_result, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                    artifact_dir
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
}
