//! Pluggable bug reporting integrations (Jira, GitHub Issues, Azure DevOps, Linear).

use std::fmt::Write as _;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;

use qa_protocol::{IssueTrackerConfig, TrackerKind};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::store::{RunDetail, StepRecord, TestEvidence, TestResultDetail};

#[derive(Debug, Error)]
pub enum BugError {
    #[error("HTTP request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("Tracker rejected request ({status}): {body}")]
    Api { status: u16, body: String },
    #[error("Tracker response missing expected field: {0}")]
    Malformed(String),
    #[error("Tracker config invalid: {0}")]
    Config(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BugDraft {
    pub title: String,
    pub environment: String,
    pub browser: String,
    pub url: Option<String>,
    pub expected: Option<String>,
    pub actual: Option<String>,
    pub error_message: Option<String>,
    pub steps_to_reproduce: Vec<String>,
    pub console_logs: Vec<String>,
    pub network_errors: Vec<String>,
    pub attachment_paths: Vec<String>,
}

impl BugDraft {
    /// Render structured Markdown suitable for GitHub, Azure DevOps, Linear, or Jira fallback.
    pub fn to_markdown(&self) -> String {
        let mut md = String::new();
        let _ = writeln!(md, "**Environment:** {}  ", self.environment);
        let _ = writeln!(md, "**Browser:** {}  ", self.browser);
        if let Some(url) = &self.url {
            let _ = writeln!(md, "**URL:** {url}");
        }
        md.push('\n');
        if let Some(err) = &self.error_message {
            let _ = writeln!(md, "### Failure\n```\n{err}\n```\n");
        }
        if self.expected.is_some() || self.actual.is_some() {
            md.push_str("### Expected vs Actual\n");
            if let Some(e) = &self.expected {
                let _ = writeln!(md, "- **Expected:** {e}");
            }
            if let Some(a) = &self.actual {
                let _ = writeln!(md, "- **Actual:** {a}");
            }
            md.push('\n');
        }
        if !self.steps_to_reproduce.is_empty() {
            md.push_str("### Steps to Reproduce\n");
            for (i, step) in self.steps_to_reproduce.iter().enumerate() {
                let _ = writeln!(md, "{}. {step}", i + 1);
            }
            md.push('\n');
        }
        if !self.console_logs.is_empty() {
            md.push_str("### Console Logs\n```\n");
            for line in &self.console_logs {
                let _ = writeln!(md, "{line}");
            }
            md.push_str("```\n\n");
        }
        if !self.network_errors.is_empty() {
            md.push_str("### Failed Network Requests\n");
            for line in &self.network_errors {
                let _ = writeln!(md, "- {line}");
            }
        }
        md
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedIssue {
    pub tracker: String,
    pub key: String,
    pub url: String,
}

/// Auto-fill a bug draft from a failing step, test result, and captured evidence.
pub fn build_bug_draft(
    detail: &RunDetail,
    test: &TestResultDetail,
    step: &StepRecord,
    evidence: Option<&TestEvidence>,
    environment_name: Option<&str>,
) -> BugDraft {
    let err_short =
        step.error_message.as_deref().unwrap_or("Step failed").lines().next().unwrap_or("Step failed");
    let title = format!("[{}] {} — {}", test.test_id, test.title, err_short);
    let env_label = match (environment_name, detail.run.base_url.as_deref()) {
        (Some(e), Some(u)) => format!("{e} ({u})"),
        (Some(e), None) => e.to_string(),
        (None, Some(u)) => u.to_string(),
        (None, None) => "Default".into(),
    };
    let steps_to_reproduce: Vec<String> =
        test.steps
            .iter()
            .take_while(|s| s.step_index <= step.step_index)
            .map(|s| {
                if s.step_index == step.step_index {
                    format!("{} [FAILED]", s.label)
                } else {
                    s.label.clone()
                }
            })
            .collect();

    let mut console_logs = Vec::new();
    let mut network_errors = Vec::new();
    let mut attachment_paths = Vec::new();
    if let Some(shot) = &step.screenshot_path {
        attachment_paths.push(shot.clone());
    }
    if let Some(diff) = &step.visual_diff_path {
        attachment_paths.push(diff.clone());
    }
    if let Some(ev) = evidence {
        for c in ev.console.iter().rev().take(20).rev() {
            console_logs.push(format!("[{}] {}", c.level, c.text));
        }
        for e in &ev.errors {
            console_logs.push(format!("[pageerror] {}: {}", e.name, e.message));
        }
        for n in &ev.network {
            if n.error_text.is_some() || n.status.is_some_and(|st| st >= 400) {
                let st = n.status.map_or_else(|| "ERR".into(), |s| s.to_string());
                network_errors.push(format!(
                    "{} {} -> {} {}",
                    n.method,
                    n.url,
                    st,
                    n.error_text.as_deref().unwrap_or("")
                ));
            }
        }
        if let Some(v) = &ev.video_path {
            attachment_paths.push(v.clone());
        }
        if let Some(h) = &ev.har_path {
            attachment_paths.push(h.clone());
        }
    }

    BugDraft {
        title,
        environment: env_label,
        browser: format!(
            "{} ({}x{})",
            detail.run.browser, detail.run.viewport_width, detail.run.viewport_height
        ),
        url: step.url.clone(),
        expected: step.expected.clone(),
        actual: step.actual.clone(),
        error_message: step.error_message.clone(),
        steps_to_reproduce,
        console_logs,
        network_errors,
        attachment_paths,
    }
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Pluggable bug tracker backend trait.
pub trait BugTracker: Send + Sync {
    fn create_issue<'a>(&'a self, draft: &'a BugDraft) -> BoxFuture<'a, Result<CreatedIssue, BugError>>;
}

pub struct JiraTracker {
    pub base_url: String,
    pub project_key: String,
    pub username: Option<String>,
    pub issue_type: String,
    pub token: String,
    pub client: reqwest::Client,
}

impl BugTracker for JiraTracker {
    fn create_issue<'a>(&'a self, draft: &'a BugDraft) -> BoxFuture<'a, Result<CreatedIssue, BugError>> {
        Box::pin(async move {
            let base = self.base_url.trim_end_matches('/');
            let endpoint = format!("{base}/rest/api/3/issue");
            let body_text = draft.to_markdown();
            let payload = serde_json::json!({
                "fields": {
                    "project": { "key": self.project_key },
                    "summary": draft.title,
                    "issuetype": { "name": self.issue_type },
                    "description": {
                        "type": "doc",
                        "version": 1,
                        "content": [{
                            "type": "paragraph",
                            "content": [{ "type": "text", "text": body_text }]
                        }]
                    }
                }
            });

            let mut req = self.client.post(&endpoint).json(&payload);
            req = match self.username.as_deref().filter(|u| !u.is_empty()) {
                Some(user) => req.basic_auth(user, Some(&self.token)),
                None => req.bearer_auth(&self.token),
            };
            let resp = req.send().await?;
            let status = resp.status().as_u16();
            let text = resp.text().await?;
            if !(200..300).contains(&status) {
                return Err(BugError::Api { status, body: text });
            }
            let json: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| BugError::Malformed(e.to_string()))?;
            let key = json
                .get("key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| BugError::Malformed("missing Jira issue key".into()))?
                .to_string();

            // Best-effort attachment upload for screenshots/logs on disk.
            for p in &draft.attachment_paths {
                let path = Path::new(p);
                if let Ok(bytes) = std::fs::read(path) {
                    let name =
                        path.file_name().and_then(|n| n.to_str()).unwrap_or("attachment.bin").to_string();
                    let part = reqwest::multipart::Part::bytes(bytes).file_name(name);
                    let form = reqwest::multipart::Form::new().part("file", part);
                    let att_url = format!("{base}/rest/api/3/issue/{key}/attachments");
                    let mut att_req = self.client.post(att_url).header("X-Atlassian-Token", "no-check");
                    att_req = match self.username.as_deref().filter(|u| !u.is_empty()) {
                        Some(user) => att_req.basic_auth(user, Some(&self.token)),
                        None => att_req.bearer_auth(&self.token),
                    };
                    let _ = att_req.multipart(form).send().await;
                }
            }

            Ok(CreatedIssue { tracker: "jira".into(), url: format!("{base}/browse/{key}"), key })
        })
    }
}

pub struct GitHubTracker {
    pub base_url: String,
    pub repo: String,
    pub token: String,
    pub client: reqwest::Client,
}

impl BugTracker for GitHubTracker {
    fn create_issue<'a>(&'a self, draft: &'a BugDraft) -> BoxFuture<'a, Result<CreatedIssue, BugError>> {
        Box::pin(async move {
            let base = if self.base_url.trim().is_empty() {
                "https://api.github.com"
            } else {
                self.base_url.trim_end_matches('/')
            };
            let endpoint = format!("{base}/repos/{}/issues", self.repo.trim_matches('/'));
            let payload = serde_json::json!({
                "title": draft.title,
                "body": draft.to_markdown(),
                "labels": ["bug", "qa-studio"],
            });
            let resp = self
                .client
                .post(endpoint)
                .header("User-Agent", "qa-studio")
                .header("Accept", "application/vnd.github+json")
                .bearer_auth(&self.token)
                .json(&payload)
                .send()
                .await?;
            let status = resp.status().as_u16();
            let text = resp.text().await?;
            if !(200..300).contains(&status) {
                return Err(BugError::Api { status, body: text });
            }
            let json: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| BugError::Malformed(e.to_string()))?;
            let num = json
                .get("number")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| BugError::Malformed("missing GitHub issue number".into()))?;
            let url = json
                .get("html_url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| BugError::Malformed("missing GitHub html_url".into()))?
                .to_string();
            Ok(CreatedIssue { tracker: "github".into(), key: format!("#{num}"), url })
        })
    }
}

pub struct AzureDevOpsTracker {
    pub base_url: String,
    pub project: String,
    pub token: String,
    pub client: reqwest::Client,
}

impl BugTracker for AzureDevOpsTracker {
    fn create_issue<'a>(&'a self, draft: &'a BugDraft) -> BoxFuture<'a, Result<CreatedIssue, BugError>> {
        Box::pin(async move {
            let base = self.base_url.trim_end_matches('/');
            let endpoint = format!("{base}/{}/_apis/wit/workitems/$Bug?api-version=7.1", self.project);
            let patch = serde_json::json!([
                { "op": "add", "path": "/fields/System.Title", "value": draft.title },
                { "op": "add", "path": "/fields/Microsoft.VSTS.TCM.ReproSteps", "value": draft.to_markdown() }
            ]);
            let resp = self
                .client
                .post(endpoint)
                .header("Content-Type", "application/json-patch+json")
                .basic_auth("", Some(&self.token))
                .json(&patch)
                .send()
                .await?;
            let status = resp.status().as_u16();
            let text = resp.text().await?;
            if !(200..300).contains(&status) {
                return Err(BugError::Api { status, body: text });
            }
            let json: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| BugError::Malformed(e.to_string()))?;
            let id = json
                .get("id")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| BugError::Malformed("missing work item id".into()))?;
            let url = json
                .get("_links")
                .and_then(|l| l.get("html"))
                .and_then(|h| h.get("href"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{base}/{}/_workitems/edit/{id}", self.project));
            Ok(CreatedIssue { tracker: "azureDevOps".into(), key: format!("AB#{id}"), url })
        })
    }
}

pub struct LinearTracker {
    pub base_url: String,
    pub team_id: String,
    pub token: String,
    pub client: reqwest::Client,
}

impl BugTracker for LinearTracker {
    fn create_issue<'a>(&'a self, draft: &'a BugDraft) -> BoxFuture<'a, Result<CreatedIssue, BugError>> {
        Box::pin(async move {
            let endpoint = if self.base_url.trim().is_empty() {
                "https://api.linear.app/graphql".into()
            } else {
                format!("{}/graphql", self.base_url.trim_end_matches('/'))
            };
            let query = serde_json::json!({
                "query": "mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }",
                "variables": {
                    "input": {
                        "teamId": self.team_id,
                        "title": draft.title,
                        "description": draft.to_markdown(),
                    }
                }
            });
            let resp =
                self.client.post(endpoint).header("Authorization", &self.token).json(&query).send().await?;
            let status = resp.status().as_u16();
            let text = resp.text().await?;
            if !(200..300).contains(&status) {
                return Err(BugError::Api { status, body: text });
            }
            let json: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| BugError::Malformed(e.to_string()))?;
            let issue = json
                .get("data")
                .and_then(|d| d.get("issueCreate"))
                .and_then(|c| c.get("issue"))
                .ok_or_else(|| BugError::Malformed("missing Linear issueCreate response".into()))?;
            let key = issue
                .get("identifier")
                .and_then(|v| v.as_str())
                .ok_or_else(|| BugError::Malformed("missing Linear identifier".into()))?
                .to_string();
            let url = issue
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| BugError::Malformed("missing Linear url".into()))?
                .to_string();
            Ok(CreatedIssue { tracker: "linear".into(), key, url })
        })
    }
}

/// Dispatch issue creation through the configured tracker implementation.
pub async fn create_tracker_issue(
    cfg: &IssueTrackerConfig,
    token: &str,
    draft: &BugDraft,
) -> Result<CreatedIssue, BugError> {
    if cfg.url.trim().is_empty() && cfg.kind != TrackerKind::Github && cfg.kind != TrackerKind::Linear {
        return Err(BugError::Config("Tracker base URL is required".into()));
    }
    if cfg.project_key.trim().is_empty() {
        return Err(BugError::Config("Project key / repository is required".into()));
    }
    let client = reqwest::Client::new();
    match cfg.kind {
        TrackerKind::Jira => {
            JiraTracker {
                base_url: cfg.url.clone(),
                project_key: cfg.project_key.clone(),
                username: cfg.username.clone(),
                issue_type: cfg.issue_type.clone().unwrap_or_else(|| "Bug".into()),
                token: token.to_string(),
                client,
            }
            .create_issue(draft)
            .await
        }
        TrackerKind::Github => {
            GitHubTracker {
                base_url: cfg.url.clone(),
                repo: cfg.project_key.clone(),
                token: token.to_string(),
                client,
            }
            .create_issue(draft)
            .await
        }
        TrackerKind::AzureDevOps => {
            AzureDevOpsTracker {
                base_url: cfg.url.clone(),
                project: cfg.project_key.clone(),
                token: token.to_string(),
                client,
            }
            .create_issue(draft)
            .await
        }
        TrackerKind::Linear => {
            LinearTracker {
                base_url: cfg.url.clone(),
                team_id: cfg.project_key.clone(),
                token: token.to_string(),
                client,
            }
            .create_issue(draft)
            .await
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    #[tokio::test]
    async fn jira_and_github_trackers_create_issues_over_http() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let dir = tempfile::tempdir().unwrap();
        let shot = dir.path().join("fail.png");
        std::fs::write(&shot, b"\x89PNG\r\n\x1a\n").unwrap();

        let srv = tokio::spawn(async move {
            for _ in 0..3 {
                let Ok((mut sock, _)) = listener.accept().await else { break };
                let mut buf = vec![0_u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let body = if first.contains("/rest/api/3/issue/QA-12/attachments") {
                    r#"[{"id":"10"}]"#.to_string()
                } else if first.contains("/rest/api/3/issue") {
                    assert!(req.to_ascii_lowercase().contains("authorization: basic "));
                    r#"{"id":"100","key":"QA-12"}"#.to_string()
                } else {
                    assert!(req.contains("/repos/acme/web/issues"));
                    assert!(req.to_ascii_lowercase().contains("authorization: bearer gh-tok"));
                    r#"{"number":77,"html_url":"https://github.com/acme/web/issues/77"}"#.to_string()
                };
                let resp = format!(
                    "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let draft = BugDraft {
            title: "[TC-1] Broken button".into(),
            environment: "qa".into(),
            browser: "chromium (1280x720)".into(),
            url: Some("http://localhost:4400".into()),
            expected: Some("visible".into()),
            actual: Some("hidden".into()),
            error_message: Some("timeout".into()),
            steps_to_reproduce: vec!["Navigate to /".into(), "Click button [FAILED]".into()],
            console_logs: vec!["[error] uncaught".into()],
            network_errors: vec!["GET /api -> 500".into()],
            attachment_paths: vec![shot.to_string_lossy().into()],
        };

        let jira_cfg = IssueTrackerConfig {
            kind: TrackerKind::Jira,
            url: format!("http://127.0.0.1:{port}"),
            project_key: "QA".into(),
            username: Some("qa@example.com".into()),
            issue_type: Some("Bug".into()),
            secret_name: None,
        };
        let jira_issue = create_tracker_issue(&jira_cfg, "api-tok", &draft).await.unwrap();
        assert_eq!(jira_issue.key, "QA-12");
        assert!(jira_issue.url.ends_with("/browse/QA-12"));

        let gh_cfg = IssueTrackerConfig {
            kind: TrackerKind::Github,
            url: format!("http://127.0.0.1:{port}"),
            project_key: "acme/web".into(),
            username: None,
            issue_type: None,
            secret_name: None,
        };
        let gh_issue = create_tracker_issue(&gh_cfg, "gh-tok", &draft).await.unwrap();
        assert_eq!(gh_issue.key, "#77");
        assert_eq!(gh_issue.url, "https://github.com/acme/web/issues/77");

        srv.abort();
    }
}
