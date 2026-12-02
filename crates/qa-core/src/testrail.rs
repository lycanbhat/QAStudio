//! TestRail: send test cases (created or updated, steps separated) and run results
//! (a new TestRail run, one result per linked case, failure screenshots attached).
//!
//! API: `<url>/index.php?/api/v2/<endpoint>` with Basic auth (login email + API key).

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;

use qa_protocol::{Priority, StepAction, TestCase, TestRailConfig};
use serde_json::{Value, json};
use thiserror::Error;

use crate::model::{describe_assertion, step_label};
use crate::store::{RunDetail, Status, TestResultDetail};

#[derive(Debug, Error)]
pub enum TestRailError {
    #[error("Could not reach TestRail: {0}")]
    Http(#[from] reqwest::Error),
    #[error("TestRail said {status}: {message}")]
    Api { status: u16, message: String },
    #[error("{0}")]
    Config(String),
}

pub struct TestRail {
    base: String,
    username: String,
    key: String,
    client: reqwest::Client,
}

/// A run sent to TestRail.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SentRun {
    pub run_id: u32,
    pub url: String,
    /// Results sent.
    pub sent: u32,
    /// Tests without a TestRail case id, left out.
    pub unlinked: Vec<String>,
}

impl TestRail {
    pub fn new(cfg: &TestRailConfig, api_key: &str) -> Result<Self, TestRailError> {
        let base = cfg.url.trim().trim_end_matches('/').to_string();
        if !base.starts_with("http") {
            return Err(TestRailError::Config("Set the TestRail address (https://…)".into()));
        }
        if cfg.username.trim().is_empty() || api_key.trim().is_empty() {
            return Err(TestRailError::Config("Set the TestRail login email and API key".into()));
        }
        Ok(Self {
            base,
            username: cfg.username.trim().into(),
            key: api_key.trim().into(),
            client: reqwest::Client::new(),
        })
    }

    fn endpoint(&self, path: &str) -> String {
        format!("{}/index.php?/api/v2/{path}", self.base)
    }

    async fn check(resp: reqwest::Response) -> Result<Value, TestRailError> {
        let status = resp.status();
        let text = resp.text().await?;
        if !status.is_success() {
            let message = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("error").and_then(Value::as_str).map(String::from))
                .unwrap_or(text);
            return Err(TestRailError::Api { status: status.as_u16(), message });
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn post(&self, path: &str, body: &Value) -> Result<Value, TestRailError> {
        let resp = self
            .client
            .post(self.endpoint(path))
            .basic_auth(&self.username, Some(&self.key))
            .json(body)
            .send()
            .await?;
        Self::check(resp).await
    }

    async fn attach(&self, result_id: i64, file: &Path) -> Result<(), TestRailError> {
        let bytes =
            std::fs::read(file).map_err(|e| TestRailError::Config(format!("{}: {e}", file.display())))?;
        let name =
            file.file_name().map_or_else(|| "screenshot.png".into(), |n| n.to_string_lossy().into_owned());
        let part = reqwest::multipart::Part::bytes(bytes).file_name(name);
        let resp = self
            .client
            .post(self.endpoint(&format!("add_attachment_to_result/{result_id}")))
            .basic_auth(&self.username, Some(&self.key))
            .multipart(reqwest::multipart::Form::new().part("attachment", part))
            .send()
            .await?;
        Self::check(resp).await.map(|_| ())
    }

    /// Create the case in `sectionId`, or update it when the test is already linked.
    /// Returns the case id.
    pub async fn send_case(&self, cfg: &TestRailConfig, case: &TestCase) -> Result<i64, TestRailError> {
        let body = case_payload(case, true);
        let (path, linked) = match case.testrail_case {
            Some(id) => (format!("update_case/{id}"), true),
            None => {
                let section = cfg.section_id.ok_or_else(|| {
                    TestRailError::Config("Set the TestRail section where new test cases go".into())
                })?;
                (format!("add_case/{section}"), false)
            }
        };
        let res = match self.post(&path, &body).await {
            // Projects without the "Test Case (Steps)" template: send the steps as text.
            Err(TestRailError::Api { status: 400, message })
                if message.contains("template") || message.contains("custom_steps_separated") =>
            {
                self.post(&path, &case_payload(case, false)).await?
            }
            other => other?,
        };
        match (linked, res.get("id").and_then(Value::as_i64)) {
            (true, _) => Ok(case.testrail_case.map_or(0, |id| i64::try_from(id.get()).unwrap_or(0))),
            (false, Some(id)) => Ok(id),
            (false, None) => {
                Err(TestRailError::Api { status: 200, message: "no case id in the reply".into() })
            }
        }
    }

    /// A TestRail run with a result for each linked test in `detail`.
    /// `cases`: QA Studio test id -> TestRail case id.
    pub async fn send_run(
        &self,
        cfg: &TestRailConfig,
        detail: &RunDetail,
        cases: &BTreeMap<String, i64>,
    ) -> Result<SentRun, TestRailError> {
        let finals = crate::reports::final_attempts(&detail.tests);
        let mut unlinked: Vec<String> = Vec::new();
        let mut results: Vec<(&TestResultDetail, i64)> = Vec::new();
        for t in finals {
            match cases.get(&t.test_id) {
                Some(id) if status_id(t.status).is_some() => results.push((t, *id)),
                Some(_) => {}
                None => {
                    if !unlinked.contains(&t.test_id) {
                        unlinked.push(t.test_id.clone());
                    }
                }
            }
        }
        if results.is_empty() {
            return Err(TestRailError::Config(
                "None of the tests in this run are linked to a TestRail case. Send the test cases first."
                    .into(),
            ));
        }
        let mut case_ids: Vec<i64> = results.iter().map(|(_, id)| *id).collect();
        case_ids.sort_unstable();
        case_ids.dedup();
        let mut run = json!({
            "name": format!("QA Studio: {}", detail.run.name),
            "description": run_description(&detail.run),
            "include_all": false,
            "case_ids": case_ids,
        });
        if let Some(suite) = cfg.suite_id {
            run["suite_id"] = json!(suite);
        }
        let created = self.post(&format!("add_run/{}", cfg.project_id), &run).await?;
        let run_id = created
            .get("id")
            .and_then(Value::as_i64)
            .ok_or_else(|| TestRailError::Api { status: 200, message: "no run id in the reply".into() })?;

        // Data-driven tests: several results for one case are all sent, in order.
        let body: Vec<Value> = results.iter().map(|(t, id)| result_payload(t, *id, &detail.run)).collect();
        let sent = self.post(&format!("add_results_for_cases/{run_id}"), &json!({ "results": body })).await?;
        if let Some(ids) = sent.as_array() {
            for ((t, _), r) in results.iter().zip(ids) {
                let Some(result_id) = r.get("id").and_then(Value::as_i64) else { continue };
                if let Some(shot) = failure_screenshot(t) {
                    self.attach(result_id, Path::new(&shot)).await?;
                }
            }
        }
        Ok(SentRun {
            run_id: u32::try_from(run_id).unwrap_or(0),
            url: format!("{}/index.php?/runs/view/{run_id}", self.base),
            sent: u32::try_from(results.len()).unwrap_or(u32::MAX),
            unlinked,
        })
    }
}

/// TestRail's default statuses: 1 passed, 2 blocked, 4 retest, 5 failed. Not-run tests send nothing.
fn status_id(s: Status) -> Option<u8> {
    match s {
        Status::Passed => Some(1),
        Status::Blocked => Some(2),
        Status::Failed | Status::Error => Some(5),
        Status::Interrupted | Status::Stopped => Some(4),
        _ => None,
    }
}

fn priority_id(p: Option<&Priority>) -> Option<u8> {
    // TestRail's default priorities: 1 Low, 2 Medium, 3 High, 4 Critical.
    match p? {
        Priority::Low => Some(1),
        Priority::Medium => Some(2),
        Priority::High => Some(3),
        Priority::Critical => Some(4),
    }
}

/// The step text and expected result of each enabled step.
fn steps_of(case: &TestCase) -> Vec<(String, String)> {
    case.steps
        .iter()
        .filter(|s| s.enabled != Some(false))
        .map(|s| {
            let content = if matches!(s.action, StepAction::Manual) {
                s.description.clone().unwrap_or_else(|| step_label(s))
            } else {
                step_label(s)
            };
            let expected = s
                .expected
                .clone()
                .filter(|e| !e.trim().is_empty())
                .or_else(|| s.assert.as_ref().map(|a| describe_assertion(a, s.target.as_ref())))
                .unwrap_or_default();
            (content, expected)
        })
        .collect()
}

/// add_case / update_case body. `separated`: the "Test Case (Steps)" template's step list;
/// otherwise the steps as numbered text.
pub fn case_payload(case: &TestCase, separated: bool) -> Value {
    let steps = steps_of(case);
    let mut body = json!({ "title": case.title });
    if separated {
        body["template_id"] = json!(2);
        body["custom_steps_separated"] =
            json!(steps.iter().map(|(c, e)| json!({ "content": c, "expected": e })).collect::<Vec<_>>());
    } else {
        let mut text = String::new();
        let mut expected = String::new();
        for (i, (c, e)) in steps.iter().enumerate() {
            let _ = writeln!(text, "{}. {c}", i + 1);
            if !e.is_empty() {
                let _ = writeln!(expected, "{}. {e}", i + 1);
            }
        }
        body["custom_steps"] = json!(text.trim_end());
        body["custom_expected"] = json!(expected.trim_end());
    }
    if let Some(p) = priority_id(case.priority.as_ref()) {
        body["priority_id"] = json!(p);
    }
    if !case.requirements.is_empty() {
        body["refs"] = json!(case.requirements.join(", "));
    }
    if let Some(pre) = case.preconditions.as_deref().filter(|p| !p.trim().is_empty()) {
        body["custom_preconds"] = json!(pre);
    }
    body
}

fn run_description(run: &crate::store::RunSummary) -> String {
    crate::reports::environment(run).iter().map(|(k, v)| format!("{k}: {v}")).collect::<Vec<_>>().join("\n")
}

fn elapsed(ms: Option<f64>) -> Option<String> {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let secs = (ms? / 1000.0).round().max(1.0) as u64;
    Some(if secs >= 60 { format!("{}m {}s", secs / 60, secs % 60) } else { format!("{secs}s") })
}

/// One result for add_results_for_cases.
pub fn result_payload(t: &TestResultDetail, case_id: i64, run: &crate::store::RunSummary) -> Value {
    let mut comment = String::new();
    let _ = writeln!(comment, "{} · {}", t.test_id, t.title);
    if let Some(f) = t.steps.iter().find(|s| matches!(s.status, Status::Failed | Status::Error)) {
        let _ = writeln!(comment, "\nFailed at step {}: {}", f.step_index + 1, f.label);
        if let Some(e) = &f.expected {
            let _ = writeln!(comment, "Expected: {e}");
        }
        if let Some(a) = &f.actual {
            let _ = writeln!(comment, "Actual: {a}");
        }
        if let Some(m) = f.error_message.as_deref().filter(|m| !m.is_empty()) {
            let _ = writeln!(comment, "Error: {}", m.lines().next().unwrap_or(m));
        }
        if let Some(u) = &f.url {
            let _ = writeln!(comment, "Page: {u}");
        }
    } else if let Some(m) = &t.error_message {
        let _ = writeln!(comment, "\n{m}");
    }
    let passed = t.steps.iter().filter(|s| s.status == Status::Passed).count();
    let _ = writeln!(comment, "\n{passed} of {} steps passed.", t.steps.len());
    let _ = write!(comment, "{}", run_description(run));
    let mut body = json!({
        "case_id": case_id,
        "status_id": status_id(t.status).unwrap_or(4),
        "comment": comment,
    });
    if let Some(e) = elapsed(t.duration_ms) {
        body["elapsed"] = json!(e);
    }
    if let Some(v) = run.browser_version.as_deref() {
        body["version"] = json!(format!("{} {v}", run.browser));
    }
    body
}

fn failure_screenshot(t: &TestResultDetail) -> Option<String> {
    if !matches!(t.status, Status::Failed | Status::Error) {
        return None;
    }
    t.steps
        .iter()
        .filter(|s| matches!(s.status, Status::Failed | Status::Error))
        .find_map(|s| s.screenshot_path.clone())
        .filter(|p| Path::new(p).is_file())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;
    use crate::store::{RunSummary, StepRecord};

    fn case(json: serde_json::Value) -> TestCase {
        serde_json::from_value(json).unwrap()
    }

    fn sample_case(link: Option<u64>) -> TestCase {
        let mut c = case(serde_json::json!({
            "schemaVersion": 1, "id": "TC-1", "title": "Sign in", "priority": "high",
            "requirements": ["REQ-1"], "preconditions": "A user exists",
            "steps": [
                { "id": "a", "action": "navigate", "value": "/login" },
                { "id": "b", "action": "click", "target": { "by": "role", "role": "button", "name": "Go" }, "expected": "The /home page opens" },
                { "id": "c", "action": "manual", "description": "Look at the logo", "expected": "It is indigo" }
            ]
        }));
        c.testrail_case = link.and_then(std::num::NonZeroU64::new);
        c
    }

    #[test]
    fn case_payloads() {
        let p = case_payload(&sample_case(None), true);
        assert_eq!(p["template_id"], 2);
        assert_eq!(p["priority_id"], 3);
        assert_eq!(p["refs"], "REQ-1");
        assert_eq!(p["custom_preconds"], "A user exists");
        assert_eq!(p["custom_steps_separated"][1]["content"], "Click button \"Go\"");
        assert_eq!(p["custom_steps_separated"][1]["expected"], "The /home page opens");
        assert_eq!(p["custom_steps_separated"][2]["content"], "Look at the logo");
        let t = case_payload(&sample_case(None), false);
        assert_eq!(t["custom_steps"], "1. Navigate to /login\n2. Click button \"Go\"\n3. Look at the logo");
        assert_eq!(t["custom_expected"], "2. The /home page opens\n3. It is indigo");
        assert_eq!(elapsed(Some(400.0)).as_deref(), Some("1s"));
        assert_eq!(elapsed(Some(75_000.0)).as_deref(), Some("1m 15s"));
    }

    type Log = Arc<Mutex<Vec<String>>>;

    /// A tiny TestRail: answers by endpoint and logs each request line + body.
    async fn fake_testrail(reject_template: bool) -> (String, Log) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let log: Log = Arc::default();
        let seen = log.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { break };
                let mut buf = Vec::new();
                let mut chunk = vec![0_u8; 65536];
                // Read headers, then the body by Content-Length.
                loop {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if let Some(end) = text.find("\r\n\r\n") {
                        let len = text
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase().strip_prefix("content-length: ").map(String::from)
                            })
                            .and_then(|v| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if buf.len() >= end + 4 + len {
                            break;
                        }
                    }
                }
                let req = String::from_utf8_lossy(&buf).to_string();
                let first = req.lines().next().unwrap_or("").to_string();
                assert!(req.to_ascii_lowercase().contains("authorization: basic "), "{req}");
                let body_text = req.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
                seen.lock().unwrap().push(format!("{first} {body_text}"));
                let (code, body) =
                    if first.contains("add_case/") && reject_template && body_text.contains("template_id") {
                        (
                            "400 Bad Request",
                            r#"{"error":"Field :template_id is not a valid template."}"#.to_string(),
                        )
                    } else if first.contains("add_case/") {
                        ("200 OK", r#"{"id":321}"#.into())
                    } else if first.contains("update_case/") {
                        ("200 OK", r#"{"id":77}"#.into())
                    } else if first.contains("add_run/") {
                        ("200 OK", r#"{"id":9}"#.into())
                    } else if first.contains("add_results_for_cases/") {
                        ("200 OK", r#"[{"id":501},{"id":502}]"#.into())
                    } else if first.contains("add_attachment_to_result/") {
                        ("200 OK", r#"{"attachment_id":1}"#.into())
                    } else {
                        ("404 Not Found", r#"{"error":"nope"}"#.into())
                    };
                let resp = format!(
                    "HTTP/1.1 {code}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        (url, log)
    }

    fn cfg(url: &str) -> TestRailConfig {
        serde_json::from_value(serde_json::json!({
            "url": url, "username": "qa@example.com", "projectId": 3, "suiteId": 4, "sectionId": 12
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn sends_cases_creating_updating_and_falling_back_to_text_steps() {
        let (url, log) = fake_testrail(false).await;
        let tr = TestRail::new(&cfg(&url), "key").unwrap();
        assert_eq!(tr.send_case(&cfg(&url), &sample_case(None)).await.unwrap(), 321);
        assert_eq!(tr.send_case(&cfg(&url), &sample_case(Some(77))).await.unwrap(), 77);
        let l = log.lock().unwrap().clone();
        assert!(l[0].starts_with("POST /index.php?/api/v2/add_case/12 "), "{l:?}");
        assert!(l[1].starts_with("POST /index.php?/api/v2/update_case/77 "), "{l:?}");

        let (url, log) = fake_testrail(true).await;
        let tr = TestRail::new(&cfg(&url), "key").unwrap();
        assert_eq!(tr.send_case(&cfg(&url), &sample_case(None)).await.unwrap(), 321);
        let l = log.lock().unwrap().clone();
        assert_eq!(l.len(), 2, "retried without the template");
        assert!(l[1].contains("custom_steps\""), "{l:?}");

        let mut no_section = cfg(&url);
        no_section.section_id = None;
        let err = tr.send_case(&no_section, &sample_case(None)).await.unwrap_err();
        assert!(err.to_string().contains("section"));
        assert!(TestRail::new(&cfg(&url), " ").is_err());
    }

    fn step(i: u32, status: Status, shot: Option<&Path>) -> StepRecord {
        StepRecord {
            step_index: i,
            step_id: format!("s{i}"),
            action: "assert".into(),
            label: format!("Step {}", i + 1),
            status,
            started_at: 0.0,
            duration_ms: 10.0,
            error_kind: None,
            error_message: (status == Status::Failed).then(|| "Expected \"5\"".into()),
            expected: (status == Status::Failed).then(|| "text equals \"5\"".into()),
            actual: (status == Status::Failed).then(|| "\"3\"".into()),
            skip_reason: None,
            screenshot_path: shot.map(|p| p.to_string_lossy().into_owned()),
            dom_snapshot_path: None,
            visual_baseline_path: None,
            visual_actual_path: None,
            visual_diff_path: None,
            visual_diff_percent: None,
            healed_with: None,
            url: Some("http://x/dashboard".into()),
            manual: false,
            actual_result: None,
            notes: None,
            attachments: vec![],
        }
    }

    fn result(id: &str, ordinal: u32, status: Status, steps: Vec<StepRecord>) -> TestResultDetail {
        TestResultDetail {
            id: format!("r-{id}"),
            ordinal,
            test_id: id.into(),
            test_path: String::new(),
            title: format!("Test {id}"),
            status,
            attempt: 1,
            started_at: None,
            duration_ms: Some(2500.0),
            error_message: None,
            artifact_dir: None,
            video_path: None,
            trace_path: None,
            har_path: None,
            steps,
            attachments: vec![],
        }
    }

    #[tokio::test]
    async fn sends_a_run_with_results_and_failure_screenshots() {
        let (url, log) = fake_testrail(false).await;
        let dir = tempfile::tempdir().unwrap();
        let shot = dir.path().join("fail.png");
        std::fs::write(&shot, b"\x89PNG\r\n\x1a\n").unwrap();
        let detail = RunDetail {
            run: RunSummary {
                id: "run".into(),
                name: "Nightly".into(),
                status: Status::Failed,
                trigger: "ui".into(),
                kind: "automated".into(),
                browser: "chromium".into(),
                viewport_width: 1280,
                viewport_height: 720,
                base_url: None,
                total: 3,
                passed: 1,
                failed: 1,
                skipped: 1,
                started_at: 0.0,
                finished_at: None,
                duration_ms: None,
                created_by: "ada".into(),
                os: Some("macOS 15.2 (arm64)".into()),
                time_zone: None,
                browser_version: Some("131.0".into()),
            },
            tests: vec![
                result("TC-1", 0, Status::Passed, vec![step(0, Status::Passed, None)]),
                result(
                    "TC-2",
                    1,
                    Status::Failed,
                    vec![step(0, Status::Passed, None), step(1, Status::Failed, Some(&shot))],
                ),
                result("TC-3", 2, Status::Skipped, vec![]),
                result("TC-9", 3, Status::Passed, vec![]),
            ],
        };
        let cases: BTreeMap<String, i64> =
            [("TC-1".into(), 11), ("TC-2".into(), 12), ("TC-3".into(), 13)].into();
        let tr = TestRail::new(&cfg(&url), "key").unwrap();
        let sent = tr.send_run(&cfg(&url), &detail, &cases).await.unwrap();
        assert_eq!(sent.run_id, 9);
        assert_eq!(sent.sent, 2, "skipped tests send nothing");
        assert_eq!(sent.unlinked, ["TC-9"]);
        assert!(sent.url.ends_with("/index.php?/runs/view/9"));
        let l = log.lock().unwrap().clone();
        assert!(l[0].starts_with("POST /index.php?/api/v2/add_run/3 "), "{l:?}");
        assert!(l[0].contains("\"case_ids\":[11,12]") && l[0].contains("\"suite_id\":4"), "{l:?}");
        assert!(l[1].contains("add_results_for_cases/9"));
        assert!(l[1].contains("\"status_id\":5") && l[1].contains("Failed at step 2: Step 2"), "{l:?}");
        assert!(l[1].contains("\"elapsed\":\"3s\"") && l[1].contains("\"version\":\"chromium 131.0\""));
        assert!(l[2].starts_with("POST /index.php?/api/v2/add_attachment_to_result/502 "), "{l:?}");
        assert_eq!(l.len(), 3);

        let none: BTreeMap<String, i64> = BTreeMap::new();
        assert!(tr.send_run(&cfg(&url), &detail, &none).await.unwrap_err().to_string().contains("linked"));
    }
}
