//! Slack & Microsoft Teams webhook notifications on run/plan completion.

use qa_protocol::NotifyConfig;

use crate::store::{RunSummary, Status};

fn summary_text(s: &RunSummary) -> String {
    let icon = if s.status == Status::Passed { "PASSED" } else { "FAILED" };
    let dur = s.duration_ms.unwrap_or(0.0) / 1000.0;
    format!(
        "QA Studio [{icon}] {} — {}/{} passed ({} failed, {} skipped) on {} in {:.1}s",
        s.name, s.passed, s.total, s.failed, s.skipped, s.browser, dur
    )
}

/// Dispatch configured Slack/Teams webhooks cleanly without failing the caller on network error.
pub async fn send_run_notifications(cfg: &NotifyConfig, summary: &RunSummary) -> Vec<String> {
    if cfg.on_failure_only.unwrap_or(false) && summary.status == Status::Passed {
        return Vec::new();
    }
    let client = reqwest::Client::new();
    let msg = summary_text(summary);
    let mut warnings = Vec::new();

    if let Some(slack) = cfg.slack_webhook.as_deref().filter(|u| !u.trim().is_empty()) {
        let color = if summary.status == Status::Passed { "#16a34a" } else { "#dc2626" };
        let payload = serde_json::json!({
            "text": msg,
            "attachments": [{
                "color": color,
                "fields": [
                    { "title": "Passed", "value": summary.passed.to_string(), "short": true },
                    { "title": "Failed", "value": summary.failed.to_string(), "short": true },
                    { "title": "Browser", "value": summary.browser, "short": true }
                ]
            }]
        });
        if let Err(e) = client.post(slack).json(&payload).send().await {
            warnings.push(format!("Slack notification failed: {e}"));
        }
    }

    if let Some(teams) = cfg.teams_webhook.as_deref().filter(|u| !u.trim().is_empty()) {
        let color = if summary.status == Status::Passed { "00A36C" } else { "C62828" };
        let payload = serde_json::json!({
            "@type": "MessageCard",
            "@context": "http://schema.org/extensions",
            "themeColor": color,
            "summary": msg,
            "sections": [{
                "activityTitle": summary.name,
                "facts": [
                    { "name": "Status", "value": summary.status.as_str() },
                    { "name": "Results", "value": format!("{}/{} passed", summary.passed, summary.total) },
                    { "name": "Browser", "value": summary.browser }
                ]
            }]
        });
        if let Err(e) = client.post(teams).json(&payload).send().await {
            warnings.push(format!("Teams notification failed: {e}"));
        }
    }

    warnings
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    fn summary(status: Status) -> RunSummary {
        RunSummary {
            id: "r1".into(),
            name: "Smoke Plan".into(),
            status,
            trigger: "schedule".into(),
            kind: "automated".into(),
            browser: "chromium".into(),
            viewport_width: 1280,
            viewport_height: 720,
            base_url: None,
            total: 3,
            passed: if status == Status::Passed { 3 } else { 2 },
            failed: if status == Status::Passed { 0 } else { 1 },
            skipped: 0,
            started_at: 100.0,
            finished_at: Some(2100.0),
            duration_ms: Some(2000.0),
            created_by: "scheduler".into(),
            os: None,
            time_zone: None,
            browser_version: None,
        }
    }

    #[tokio::test]
    async fn posts_slack_and_teams_and_respects_on_failure_only() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let seen_bg = seen.clone();

        let srv = tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0_u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                seen_bg.lock().unwrap().push(req);
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                    .await;
            }
        });

        let cfg = NotifyConfig {
            desktop: Some(true),
            slack_webhook: Some(format!("http://127.0.0.1:{port}/slack")),
            teams_webhook: Some(format!("http://127.0.0.1:{port}/teams")),
            on_failure_only: Some(true),
        };

        // Passed run skipped due to on_failure_only.
        let w1 = send_run_notifications(&cfg, &summary(Status::Passed)).await;
        assert!(w1.is_empty());
        assert_eq!(seen.lock().unwrap().len(), 0);

        // Failed run fires both webhooks.
        let w2 = send_run_notifications(&cfg, &summary(Status::Failed)).await;
        assert!(w2.is_empty());
        let recorded = seen.lock().unwrap();
        assert_eq!(recorded.len(), 2);
        assert!(recorded[0].contains("Smoke Plan"));
        assert!(recorded[1].contains("MessageCard"));

        srv.abort();
    }
}
