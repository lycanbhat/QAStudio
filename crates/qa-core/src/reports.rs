//! Run report exporters: JUnit XML, standalone HTML, and pure-Rust PDF.

use std::fmt::Write as _;
use std::path::Path;

use base64::Engine;

use crate::store::{RunDetail, Status, StepRecord, TestResultDetail};

fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
    }
    out
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// The last attempt of each test in a run (retries replace earlier attempts).
pub fn final_attempts(tests: &[TestResultDetail]) -> Vec<&TestResultDetail> {
    let mut best: Vec<(u32, usize)> = Vec::new();
    for (idx, t) in tests.iter().enumerate() {
        if let Some(slot) = best.iter_mut().find(|(ord, _)| *ord == t.ordinal) {
            if t.attempt >= tests[slot.1].attempt {
                slot.1 = idx;
            }
        } else {
            best.push((t.ordinal, idx));
        }
    }
    best.into_iter().map(|(_, idx)| &tests[idx]).collect()
}

/// Export a run as JUnit XML for CI systems.
pub fn to_junit_xml(detail: &RunDetail) -> String {
    let finals = final_attempts(&detail.tests);
    let tests_count = finals.len();
    let failures = finals.iter().filter(|t| t.status == Status::Failed).count();
    let errors = finals.iter().filter(|t| t.status == Status::Error).count();
    let skipped = finals.iter().filter(|t| matches!(t.status, Status::Skipped | Status::Stopped)).count();
    let total_secs = detail.run.duration_ms.unwrap_or(0.0) / 1000.0;

    let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    let _ = writeln!(
        xml,
        "<testsuites tests=\"{tests_count}\" failures=\"{failures}\" errors=\"{errors}\" skipped=\"{skipped}\" time=\"{total_secs:.3}\">"
    );
    let _ = writeln!(
        xml,
        "  <testsuite name=\"{}\" tests=\"{tests_count}\" failures=\"{failures}\" errors=\"{errors}\" skipped=\"{skipped}\" time=\"{total_secs:.3}\">",
        escape_xml(&detail.run.name)
    );
    xml.push_str("    <properties>\n");
    for (k, v) in environment(&detail.run) {
        let _ = writeln!(xml, "      <property name=\"{}\" value=\"{}\" />", escape_xml(k), escape_xml(&v));
    }
    xml.push_str("    </properties>\n");

    for t in finals {
        let secs = t.duration_ms.unwrap_or(0.0) / 1000.0;
        let _ = write!(
            xml,
            "    <testcase classname=\"{}\" name=\"{} ({})\" time=\"{secs:.3}\"",
            escape_xml(&t.test_path),
            escape_xml(&t.title),
            escape_xml(&t.test_id),
        );
        match t.status {
            Status::Passed => xml.push_str(" />\n"),
            Status::Failed | Status::Error | Status::Blocked => {
                xml.push_str(">\n");
                let failed_step = t.steps.iter().find(|s| s.status == Status::Failed);
                let msg = failed_step
                    .and_then(|s| s.error_message.as_deref())
                    .or(t.error_message.as_deref())
                    .unwrap_or("Test failed");
                let kind = failed_step.and_then(|s| s.error_kind.as_deref()).unwrap_or(t.status.as_str());
                let mut body = format!("{msg}\n");
                if let Some(s) = failed_step {
                    let _ = writeln!(body, "Step {}: {} ({})", s.step_index + 1, s.label, s.action);
                    if let Some(exp) = &s.expected {
                        let _ = writeln!(body, "Expected: {exp}");
                    }
                    if let Some(act) = &s.actual {
                        let _ = writeln!(body, "Actual: {act}");
                    }
                    if let Some(u) = &s.url {
                        let _ = writeln!(body, "URL: {u}");
                    }
                }
                let tag = if t.status == Status::Error { "error" } else { "failure" };
                let _ = writeln!(
                    xml,
                    "      <{tag} type=\"{}\" message=\"{}\">{}</{tag}>",
                    escape_xml(kind),
                    escape_xml(msg),
                    escape_xml(&body)
                );
                xml.push_str("    </testcase>\n");
            }
            Status::Skipped | Status::Stopped | Status::Running | Status::Interrupted | Status::Queued => {
                xml.push_str(">\n");
                let msg = t.error_message.as_deref().unwrap_or(t.status.as_str());
                let _ = writeln!(xml, "      <skipped message=\"{}\" />", escape_xml(msg));
                xml.push_str("    </testcase>\n");
            }
        }
    }

    xml.push_str("  </testsuite>\n</testsuites>\n");
    xml
}

/// Where and how a run happened, as label/value pairs (empty values left out).
pub fn environment(r: &crate::store::RunSummary) -> Vec<(&'static str, String)> {
    let browser = match &r.browser_version {
        Some(v) if !v.is_empty() => format!("{} {v}", r.browser),
        _ => r.browser.clone(),
    };
    let mut out = vec![
        ("Browser", browser),
        ("Viewport", format!("{}×{}", r.viewport_width, r.viewport_height)),
        ("OS", r.os.clone().unwrap_or_default()),
        ("Started", crate::env::local_time(r.started_at)),
        ("Time zone", r.time_zone.clone().unwrap_or_default()),
        ("Base URL", r.base_url.clone().unwrap_or_default()),
        ("Run by", r.created_by.clone()),
    ];
    out.retain(|(_, v)| !v.is_empty());
    out
}

fn png_data_uri(path_str: &str) -> Option<String> {
    let bytes = std::fs::read(Path::new(path_str)).ok()?;
    if bytes.len() > 2 * 1024 * 1024 {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:image/png;base64,{b64}"))
}

fn step_html(s: &StepRecord) -> String {
    let badge_cls = match s.status {
        Status::Passed => "pass",
        Status::Failed | Status::Error => "fail",
        _ => "skip",
    };
    let mut out = String::new();
    let _ = writeln!(
        out,
        "<li class=\"step {badge_cls}\"><div class=\"step-head\"><span class=\"idx\">#{}</span><span class=\"badge {badge_cls}\">{}</span><span class=\"lbl\">{}</span><span class=\"dur\">{:.0} ms</span></div>",
        s.step_index + 1,
        escape_html(s.status.as_str()),
        escape_html(&s.label),
        s.duration_ms
    );
    if let Some(err) = &s.error_message {
        let _ = writeln!(out, "<div class=\"err\">{}</div>", escape_html(err));
    }
    if s.expected.is_some() || s.actual.is_some() {
        out.push_str("<div class=\"kv\">");
        if let Some(e) = &s.expected {
            let _ = write!(out, "<span><b>Expected:</b> {}</span>", escape_html(e));
        }
        if let Some(a) = &s.actual {
            let _ = write!(out, "<span><b>Actual:</b> {}</span>", escape_html(a));
        }
        out.push_str("</div>");
    }
    let clock = crate::env::local_clock(s.started_at);
    if !clock.is_empty() || s.url.is_some() {
        let url = s.url.as_deref().map(|u| format!(" · {}", escape_html(u))).unwrap_or_default();
        let _ = writeln!(out, "<div class=\"when\">{clock}{url}</div>");
    }
    if let Some(pct) = s.visual_diff_percent {
        let _ = writeln!(out, "<div class=\"meta\">Visual diff: {pct:.2}%</div>");
    }
    if let Some(shot) = s.screenshot_path.as_deref().and_then(png_data_uri) {
        let _ = writeln!(out, "<img class=\"shot\" src=\"{shot}\" alt=\"Step screenshot\" />");
    }
    out.push_str("</li>");
    out
}

/// Export a standalone printable HTML report with inline failure screenshots.
pub fn to_html_report(detail: &RunDetail) -> String {
    let finals = final_attempts(&detail.tests);
    let r = &detail.run;
    let total_secs = r.duration_ms.unwrap_or(0.0) / 1000.0;
    let pass_rate = if r.total == 0 { 0.0 } else { (f64::from(r.passed) / f64::from(r.total)) * 100.0 };

    let mut tests_html = String::new();
    for t in finals {
        let open_attr = if matches!(t.status, Status::Failed | Status::Error) { " open" } else { "" };
        let cls = match t.status {
            Status::Passed => "pass",
            Status::Failed | Status::Error => "fail",
            _ => "skip",
        };
        let dur_ms = t.duration_ms.unwrap_or(0.0);
        let _ = writeln!(
            tests_html,
            "<details class=\"test\"{open_attr}><summary><span class=\"badge {cls}\">{}</span> <span class=\"tid\">{}</span> <b>{}</b> <span class=\"meta\">({:.2} s)</span></summary>",
            escape_html(t.status.as_str()),
            escape_html(&t.test_id),
            escape_html(&t.title),
            dur_ms / 1000.0
        );
        if let Some(err) = &t.error_message {
            let _ = writeln!(tests_html, "<div class=\"err\">{}</div>", escape_html(err));
        }
        tests_html.push_str("<ul class=\"steps\">");
        for s in &t.steps {
            tests_html.push_str(&step_html(s));
        }
        tests_html.push_str("</ul></details>");
    }

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>QA Studio Report — {name}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 24px auto; max-width: 1024px; padding: 0 16px; color: #0f172a; background: #f8fafc; }}
  h1 {{ margin: 0 0 6px; font-size: 22px; }}
  .sub {{ color: #475569; font-size: 13px; margin-bottom: 18px; }}
  .kpis {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 20px; }}
  .kpi {{ background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; }}
  .kpi .lbl {{ font-size: 11px; color: #64748b; text-transform: uppercase; }}
  .kpi .val {{ font-size: 22px; font-weight: 600; margin-top: 2px; }}
  .badge {{ display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; text-transform: uppercase; }}
  .badge.pass {{ background: #dcfce7; color: #166534; }}
  .badge.fail {{ background: #fee2e2; color: #991b1b; }}
  .badge.skip {{ background: #f1f5f9; color: #475569; }}
  details.test {{ background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; padding: 10px 14px; }}
  details.test > summary {{ cursor: pointer; display: flex; align-items: center; gap: 8px; list-style: none; }}
  .tid {{ font-family: ui-monospace, monospace; font-size: 12px; color: #64748b; }}
  .meta {{ color: #64748b; font-size: 12px; margin-left: auto; }}
  .steps {{ list-style: none; padding: 0; margin: 10px 0 0; border-top: 1px solid #f1f5f9; }}
  .step {{ padding: 6px 0; border-bottom: 1px solid #f8fafc; font-size: 13px; }}
  .step-head {{ display: flex; align-items: center; gap: 8px; }}
  .idx {{ font-family: ui-monospace, monospace; color: #94a3b8; font-size: 11px; min-width: 24px; }}
  .dur {{ margin-left: auto; color: #64748b; font-size: 11px; }}
  .err {{ margin: 6px 0 0 32px; background: #fef2f2; color: #991b1b; padding: 6px 10px; border-radius: 6px; font-family: ui-monospace, monospace; font-size: 12px; white-space: pre-wrap; }}
  .kv {{ margin: 4px 0 0 32px; font-size: 12px; display: flex; gap: 16px; color: #334155; }}
  .shot {{ margin: 8px 0 4px 32px; max-width: 480px; border: 1px solid #cbd5e1; border-radius: 6px; }}
  .when {{ margin: 2px 0 0 32px; color: #94a3b8; font-size: 11px; font-family: ui-monospace, monospace; word-break: break-all; }}
  .env {{ display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12px; color: #475569; margin: -8px 0 18px; }}
  .env b {{ color: #0f172a; font-weight: 600; }}
  @media print {{ body {{ background: #fff; }} details.test {{ break-inside: avoid; }} }}
</style>
</head>
<body>
  <h1>{name}</h1>
  <div class="sub">Status: <span class="badge {run_cls}">{status}</span> · Duration: {total_secs:.2}s · Trigger: {trigger}</div>
  <div class="env">{env}</div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Total</div><div class="val">{total}</div></div>
    <div class="kpi"><div class="lbl">Passed</div><div class="val" style="color:#16a34a">{passed}</div></div>
    <div class="kpi"><div class="lbl">Failed</div><div class="val" style="color:#dc2626">{failed}</div></div>
    <div class="kpi"><div class="lbl">Skipped</div><div class="val">{skipped}</div></div>
    <div class="kpi"><div class="lbl">Pass Rate</div><div class="val">{pass_rate:.1}%</div></div>
  </div>
  {tests_html}
</body>
</html>
"#,
        name = escape_html(&r.name),
        run_cls = if r.status == Status::Passed { "pass" } else { "fail" },
        status = escape_html(r.status.as_str()),
        env = environment(r)
            .iter()
            .map(|(k, v)| format!("<span>{k}: <b>{}</b></span>", escape_html(v)))
            .collect::<String>(),
        trigger = escape_html(&r.trigger),
        total = r.total,
        passed = r.passed,
        failed = r.failed,
        skipped = r.skipped,
    )
}

fn pdf_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        let ch = if c.is_ascii() && !c.is_ascii_control() { c } else { '?' };
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            _ => out.push(ch),
        }
    }
    out
}

fn push_wrapped(lines: &mut Vec<(bool, String)>, bold: bool, text: &str, max_chars: usize) {
    let mut cur = String::new();
    for word in text.split_whitespace() {
        if !cur.is_empty() && cur.len() + 1 + word.len() > max_chars {
            lines.push((bold, std::mem::take(&mut cur)));
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        cur.push_str(word);
    }
    if !cur.is_empty() || text.is_empty() {
        lines.push((bold, cur));
    }
}

/// Export a clean multi-page PDF 1.4 summary report without requiring external tools.
pub fn to_pdf_report(detail: &RunDetail) -> Vec<u8> {
    let finals = final_attempts(&detail.tests);
    let r = &detail.run;
    let pass_rate = if r.total == 0 { 0.0 } else { (f64::from(r.passed) / f64::from(r.total)) * 100.0 };

    let mut lines: Vec<(bool, String)> = Vec::new();
    push_wrapped(&mut lines, true, &format!("QA Studio Run Report: {}", r.name), 78);
    push_wrapped(
        &mut lines,
        false,
        &format!(
            "Status: {} | Browser: {} ({}x{}) | Duration: {:.2}s | Pass rate: {:.1}%",
            r.status.as_str().to_uppercase(),
            environment(r).first().map(|(_, v)| v.clone()).unwrap_or_default(),
            r.viewport_width,
            r.viewport_height,
            r.duration_ms.unwrap_or(0.0) / 1000.0,
            pass_rate
        ),
        90,
    );
    push_wrapped(
        &mut lines,
        false,
        &environment(r)
            .iter()
            .filter(|(k, _)| *k != "Browser" && *k != "Viewport")
            .map(|(k, v)| format!("{k}: {v}"))
            .collect::<Vec<_>>()
            .join(" | "),
        90,
    );
    push_wrapped(
        &mut lines,
        false,
        &format!(
            "Summary: {} total, {} passed, {} failed, {} skipped",
            r.total, r.passed, r.failed, r.skipped
        ),
        90,
    );
    lines.push((false, String::new()));

    for t in finals {
        push_wrapped(
            &mut lines,
            true,
            &format!(
                "[{}] {} - {} ({:.2}s)",
                t.status.as_str().to_uppercase(),
                t.test_id,
                t.title,
                t.duration_ms.unwrap_or(0.0) / 1000.0
            ),
            82,
        );
        for s in &t.steps {
            if s.status == Status::Failed {
                push_wrapped(
                    &mut lines,
                    false,
                    &format!(
                        "   Failed step {}: {} -> {}",
                        s.step_index + 1,
                        s.label,
                        s.error_message.as_deref().unwrap_or("failed")
                    ),
                    88,
                );
            }
        }
    }

    const LINES_PER_PAGE: usize = 46;
    let page_chunks: Vec<&[(bool, String)]> =
        if lines.is_empty() { vec![&[]] } else { lines.chunks(LINES_PER_PAGE).collect() };

    // Object numbering:
    // 1 = Catalog, 2 = Pages, 3 = Font F1 (Helvetica), 4 = Font F2 (Helvetica-Bold),
    // then for each page i: (5 + 2*i) = Page, (6 + 2*i) = Content stream.
    let mut objects: Vec<String> = Vec::new();
    let page_ids: Vec<usize> = (0..page_chunks.len()).map(|i| 5 + i * 2).collect();
    let kids = page_ids.iter().map(|id| format!("{id} 0 R")).collect::<Vec<_>>().join(" ");

    objects.push("<< /Type /Catalog /Pages 2 0 R >>".into());
    objects.push(format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", page_ids.len()));
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>".into());

    for (idx, chunk) in page_chunks.iter().enumerate() {
        let page_obj_id = 5 + idx * 2;
        let content_obj_id = page_obj_id + 1;
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {content_obj_id} 0 R >>"
        ));
        let mut stream = String::from("BT\n");
        let mut y = 748_i32;
        for (bold, text) in *chunk {
            let font = if *bold { "F2" } else { "F1" };
            let size = if *bold { 11 } else { 10 };
            let _ = writeln!(stream, "/{font} {size} Tf 48 {y} Td ({}) Tj", pdf_escape(text));
            let _ = writeln!(stream, "-48 -{y} Td");
            y -= 15;
        }
        stream.push_str("ET\n");
        objects.push(format!("<< /Length {} >>\nstream\n{stream}endstream", stream.len()));
    }

    let mut pdf = Vec::<u8>::from("%PDF-1.4\n".as_bytes());
    let mut offsets: Vec<usize> = Vec::with_capacity(objects.len());
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        let obj_num = i + 1;
        pdf.extend_from_slice(format!("{obj_num} 0 obj\n{body}\nendobj\n").as_bytes());
    }
    let xref_offset = pdf.len();
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for off in offsets {
        let _ = writeln!(xref, "{off:010} 00000 n ");
    }
    let _ = writeln!(
        xref,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF",
        objects.len() + 1
    );
    pdf.extend_from_slice(xref.as_bytes());
    pdf
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::RunSummary;

    fn sample_detail() -> RunDetail {
        RunDetail {
            run: RunSummary {
                id: "run-1".into(),
                name: "Nightly Regression".into(),
                status: Status::Failed,
                trigger: "cli".into(),
                kind: "automated".into(),
                browser: "chromium".into(),
                viewport_width: 1280,
                viewport_height: 720,
                base_url: Some("http://localhost:4400".into()),
                total: 2,
                passed: 1,
                failed: 1,
                skipped: 0,
                started_at: 1000.0,
                finished_at: Some(2500.0),
                duration_ms: Some(1500.0),
                created_by: "ci".into(),
                os: Some("macOS 15.2 (arm64)".into()),
                time_zone: Some("Asia/Kolkata (UTC+05:30)".into()),
                browser_version: Some("131.0".into()),
            },
            tests: vec![
                TestResultDetail {
                    id: "tr-1".into(),
                    ordinal: 0,
                    test_id: "TC-0001".into(),
                    test_path: "tests/login.test.yaml".into(),
                    title: "Valid login".into(),
                    status: Status::Passed,
                    attempt: 1,
                    started_at: Some(1000.0),
                    duration_ms: Some(500.0),
                    error_message: None,
                    artifact_dir: None,
                    video_path: None,
                    trace_path: None,
                    har_path: None,
                    steps: vec![],
                    attachments: vec![],
                },
                TestResultDetail {
                    id: "tr-2".into(),
                    ordinal: 1,
                    test_id: "TC-0002".into(),
                    test_path: "tests/checkout.test.yaml".into(),
                    title: "Checkout total".into(),
                    status: Status::Failed,
                    attempt: 1,
                    started_at: Some(1500.0),
                    duration_ms: Some(1000.0),
                    error_message: Some("Expected $10 but got $12".into()),
                    artifact_dir: None,
                    video_path: None,
                    trace_path: None,
                    har_path: None,
                    steps: vec![StepRecord {
                        step_index: 0,
                        step_id: "s1".into(),
                        action: "assert".into(),
                        label: "Assert total equals $10".into(),
                        status: Status::Failed,
                        started_at: 1500.0,
                        duration_ms: 800.0,
                        error_kind: Some("assertion".into()),
                        error_message: Some("Expected $10 but got $12".into()),
                        expected: Some("$10".into()),
                        actual: Some("$12".into()),
                        skip_reason: None,
                        screenshot_path: None,
                        dom_snapshot_path: None,
                        visual_baseline_path: None,
                        visual_actual_path: None,
                        visual_diff_path: None,
                        visual_diff_percent: None,
                        healed_with: None,
                        url: Some("http://localhost:4400/checkout".into()),
                        manual: false,
                        actual_result: None,
                        notes: None,
                        attachments: vec![],
                    }],
                    attachments: vec![],
                },
            ],
        }
    }

    #[test]
    fn generates_junit_html_and_pdf_reports() {
        let d = sample_detail();

        let xml = to_junit_xml(&d);
        assert!(xml.contains("<testsuites tests=\"2\" failures=\"1\""));
        assert!(xml.contains("classname=\"tests/checkout.test.yaml\""));
        assert!(xml.contains("Expected $10 but got $12"));

        assert!(xml.contains("<property name=\"Browser\" value=\"chromium 131.0\" />"), "{xml}");
        assert!(xml.contains("<property name=\"OS\" value=\"macOS 15.2 (arm64)\" />"));

        let html = to_html_report(&d);
        assert!(html.contains("<!doctype html>"));
        assert!(html.contains("Time zone: <b>Asia/Kolkata (UTC+05:30)</b>"), "{html}");
        assert!(html.contains("· http://localhost:4400/checkout</div>"));
        assert!(html.contains("Nightly Regression"));
        assert!(html.contains("50.0%"));
        assert!(html.contains("Checkout total"));

        let pdf = to_pdf_report(&d);
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.starts_with("%PDF-1.4\n"));
        assert!(text.contains("QA Studio Run Report: Nightly Regression"));
        assert!(text.trim_end().ends_with("%%EOF"));
    }
}
