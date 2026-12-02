//! Test case documents: the steps of one or more test cases as a table, optionally with the
//! actual results and a screenshot per step from a run. Exported as Word (.docx), Excel
//! (.xlsx) or standalone HTML (which the sidecar prints to PDF), plus a ZIP of screenshots.
//!
//! The layout comes from the project's `document` template (`qastudio.yaml`): the title,
//! which columns the step table has and in what order, and whether test details and the
//! run environment are shown.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use base64::Engine;
use qa_protocol::{DocField, DocTemplate, Step, StepAction, TestCase};

use crate::model::{describe_assertion, describe_locator, step_label, wire_name};
use crate::project::TestEntry;
use crate::reports::environment;
use crate::store::{RunSummary, Status, StepRecord, TestResultDetail};

/// One test case in the document, with its result from a run when there is one.
#[derive(Debug, Clone)]
pub struct DocTest {
    pub entry: TestEntry,
    pub case: TestCase,
    pub result: Option<TestResultDetail>,
    pub run: Option<RunSummary>,
}

#[derive(Debug, Clone, PartialEq)]
enum Cell {
    Text(String),
    Status(Status),
    Image(Option<PathBuf>),
}

/// A test case, ready to render.
#[derive(Debug, Clone)]
struct Section {
    heading: String,
    details: Vec<(String, String)>,
    description: Option<String>,
    preconditions: Option<String>,
    environment: Vec<(String, String)>,
    status: Option<Status>,
    rows: Vec<Vec<Cell>>,
    /// Screenshots of the rows, for the ZIP: (row number, path).
    shots: Vec<(usize, PathBuf)>,
    id: String,
}

/// The whole document, independent of the output format.
#[derive(Debug, Clone)]
struct Document {
    title: String,
    subtitle: String,
    columns: Vec<(DocField, String)>,
    sections: Vec<Section>,
}

const DEFAULT_COLUMNS: &[DocField] = &[
    DocField::Step,
    DocField::Description,
    DocField::Data,
    DocField::Expected,
    DocField::Actual,
    DocField::Status,
    DocField::Screenshot,
];

/// The heading a column gets when the template doesn't name it.
pub fn default_label(f: DocField) -> &'static str {
    match f {
        DocField::Step => "#",
        DocField::Action => "Action",
        DocField::Description => "Step",
        DocField::Data => "Test data",
        DocField::Target => "Element",
        DocField::Expected => "Expected result",
        DocField::Actual => "Actual result",
        DocField::Status => "Status",
        DocField::Screenshot => "Screenshot",
        DocField::Url => "Page URL",
        DocField::Time => "Time",
        DocField::Duration => "Duration",
        DocField::Notes => "Notes",
        DocField::Custom => "Comments",
    }
}

/// Columns from the template, or the defaults.
fn columns(tpl: Option<&DocTemplate>) -> Vec<(DocField, String)> {
    let cols: Vec<(DocField, String)> = tpl
        .map(|t| {
            t.columns
                .iter()
                .map(|c| {
                    let label = c
                        .label
                        .as_deref()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .unwrap_or_else(|| default_label(c.field));
                    (c.field, label.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    if cols.is_empty() {
        DEFAULT_COLUMNS.iter().map(|f| (*f, default_label(*f).to_string())).collect()
    } else {
        cols
    }
}

fn status_text(s: Status) -> &'static str {
    match s {
        Status::Passed => "Passed",
        Status::Failed => "Failed",
        Status::Error => "Error",
        Status::Blocked => "Blocked",
        Status::Skipped => "Skipped",
        Status::Stopped => "Stopped",
        Status::Interrupted => "Interrupted",
        Status::Running => "Running",
        Status::Queued => "Not run",
    }
}

/// (background, text) colours for a status, as hex without '#'.
fn status_colors(s: Status) -> (&'static str, &'static str) {
    match s {
        Status::Passed => ("DCFCE7", "166534"),
        Status::Failed | Status::Error => ("FEE2E2", "991B1B"),
        Status::Blocked => ("FEF3C7", "92400E"),
        _ => ("F1F5F9", "475569"),
    }
}

fn is_secret_step(step: &Step) -> bool {
    let probe = |l: &qa_protocol::Locator| {
        let s = describe_locator(l).to_ascii_lowercase();
        ["password", "secret", "token"].iter().any(|w| s.contains(w))
    };
    step.target.as_ref().is_some_and(probe)
}

/// Input data typed or chosen by the step.
fn data_of(step: &Step) -> String {
    match step.action {
        StepAction::Fill | StepAction::Type | StepAction::SelectOption | StepAction::Press => {
            let v = step.value.clone().unwrap_or_default();
            if is_secret_step(step) && !v.is_empty() { "••••••".into() } else { v }
        }
        _ => String::new(),
    }
}

fn target_of(step: &Step) -> String {
    let Some(t) = step.target.as_ref() else { return String::new() };
    let mut s = describe_locator(t);
    if !step.frame.is_empty() {
        let _ = write!(s, " (in iframe {})", step.frame.join(" › "));
    }
    s
}

/// What a locator points at, in words (same wording as the recorder's expected results).
fn name_of(l: Option<&qa_protocol::Locator>) -> String {
    use qa_protocol::Locator as L;
    match l {
        None => "the page".into(),
        Some(L::Role { name: Some(n), .. }) => format!("\"{n}\""),
        Some(L::Role { role, .. }) => format!("the {role}"),
        Some(L::TestId { test_id, .. }) => format!("\"{test_id}\""),
        Some(L::Css { .. } | L::Xpath { .. }) => "the element".into(),
        Some(
            L::Text { text, .. }
            | L::Label { text, .. }
            | L::Placeholder { text, .. }
            | L::AltText { text, .. }
            | L::Title { text, .. },
        ) => format!("\"{text}\""),
    }
}

/// A sensible expected result for common actions, when the step has none. Mirrors
/// `expectedFor` in sidecar/src/authoring.ts.
fn rule_expected(step: &Step) -> String {
    let t = name_of(step.target.as_ref());
    let v = step.value.clone().unwrap_or_default();
    let page = |url: &str| {
        let path = url.split(['?', '#']).next().unwrap_or(url);
        let path =
            path.split_once("://").map_or(path, |(_, rest)| rest.find('/').map_or("/", |i| &rest[i..]));
        format!("The {path} page opens")
    };
    match step.action {
        StepAction::Navigate | StepAction::WaitForUrl if !v.is_empty() => page(&v),
        StepAction::Fill | StepAction::Type if v.is_empty() => format!("{t} is empty"),
        StepAction::Fill | StepAction::Type if is_secret_step(step) => format!("{t} is filled in (hidden)"),
        StepAction::Fill | StepAction::Type => format!("{t} contains \"{v}\""),
        StepAction::SelectOption => format!("{t} shows \"{v}\""),
        StepAction::Check => format!("{t} is checked"),
        StepAction::Uncheck => format!("{t} is not checked"),
        _ => String::new(),
    }
}

/// The expected result in words: the step's own, else what its check verifies, else a rule.
fn expected_of(step: Option<&Step>, record: Option<&StepRecord>) -> String {
    if let Some(e) = step.and_then(|s| s.expected.as_deref()).filter(|e| !e.trim().is_empty()) {
        return e.to_string();
    }
    if let Some(a) = step.and_then(|s| s.assert.as_ref()) {
        return describe_assertion(a, step.and_then(|s| s.target.as_ref()));
    }
    if let Some(e) = record.and_then(|r| r.expected.clone()).filter(|e| !e.is_empty()) {
        return e;
    }
    step.map(rule_expected).unwrap_or_default()
}

fn actual_of(r: &StepRecord) -> String {
    if let Some(a) = r.actual_result.as_deref().filter(|a| !a.trim().is_empty()) {
        return a.to_string();
    }
    match r.status {
        Status::Passed => {
            r.actual.clone().map_or_else(|| "As expected".into(), |a| format!("As expected ({a})"))
        }
        Status::Failed | Status::Error => match (&r.actual, r.error_message.as_deref()) {
            (Some(a), _) => format!("Got {a}"),
            (None, Some(m)) => m.lines().next().unwrap_or(m).to_string(),
            (None, None) => "Failed".into(),
        },
        Status::Skipped => {
            r.skip_reason.clone().map(|why| format!("Not run: {why}")).unwrap_or_else(|| "Not run".into())
        }
        _ => String::new(),
    }
}

fn cell_for(field: DocField, n: usize, step: Option<&Step>, record: Option<&StepRecord>) -> Cell {
    let text = |s: String| Cell::Text(s);
    match field {
        DocField::Step => text(n.to_string()),
        DocField::Action => text(
            record
                .map(|r| r.action.clone())
                .or_else(|| step.map(|s| wire_name(&s.action)))
                .unwrap_or_default(),
        ),
        DocField::Description => text(match (record, step) {
            (Some(r), _) => r.label.clone(),
            (None, Some(s)) if matches!(s.action, StepAction::Manual) => {
                s.description.clone().unwrap_or_else(|| step_label(s))
            }
            (None, Some(s)) => step_label(s),
            (None, None) => String::new(),
        }),
        DocField::Data => text(step.map(data_of).unwrap_or_default()),
        DocField::Target => text(step.map(target_of).unwrap_or_default()),
        DocField::Expected => text(expected_of(step, record)),
        DocField::Actual => text(record.map(actual_of).unwrap_or_default()),
        DocField::Status => record.map_or_else(|| text(String::new()), |r| Cell::Status(r.status)),
        DocField::Screenshot => Cell::Image(
            record.and_then(|r| r.screenshot_path.as_deref()).map(PathBuf::from).filter(|p| p.is_file()),
        ),
        DocField::Url => text(record.and_then(|r| r.url.clone()).unwrap_or_default()),
        DocField::Time => text(record.map(|r| crate::env::local_clock(r.started_at)).unwrap_or_default()),
        DocField::Duration => text(record.map(|r| format!("{:.0} ms", r.duration_ms)).unwrap_or_default()),
        DocField::Notes => text(record.and_then(|r| r.notes.clone()).unwrap_or_default()),
        DocField::Custom => text(String::new()),
    }
}

fn section(t: &DocTest, cols: &[(DocField, String)], tpl: Option<&DocTemplate>) -> Section {
    let case = &t.case;
    let show_details = tpl.and_then(|t| t.details).unwrap_or(true);
    let show_env = tpl.and_then(|t| t.environment).unwrap_or(true);
    let title = t.result.as_ref().map_or_else(|| case.title.clone(), |r| r.title.clone());

    let mut details: Vec<(String, String)> = Vec::new();
    if show_details {
        let mut add = |k: &str, v: String| {
            if !v.trim().is_empty() {
                details.push((k.into(), v));
            }
        };
        add("ID", case.id.clone());
        add("Priority", case.priority.as_ref().map(wire_name).unwrap_or_default());
        add("Type", case.type_.as_ref().map(wire_name).unwrap_or_else(|| "automated".into()));
        add("Tags", case.tags.join(", "));
        add("Requirements", case.requirements.join(", "));
        add("Owner", case.owner.clone().unwrap_or_default());
        add("Folder", t.entry.folders.join(" / "));
    }
    let mut environment_rows: Vec<(String, String)> = Vec::new();
    if let (Some(run), Some(r)) = (t.run.as_ref(), t.result.as_ref()) {
        details.push(("Result".into(), status_text(r.status).into()));
        details.push(("Run".into(), run.name.clone()));
        if show_env {
            let started = r.started_at.unwrap_or(run.started_at);
            environment_rows = environment(run)
                .into_iter()
                .map(|(k, v)| {
                    (k.to_string(), if k == "Started" { crate::env::local_time(started) } else { v })
                })
                .collect();
        }
    }

    let by_id: HashMap<&str, &Step> = case.steps.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut rows = Vec::new();
    let mut shots = Vec::new();
    match &t.result {
        Some(r) if !r.steps.is_empty() => {
            for (i, rec) in r.steps.iter().enumerate() {
                let step = by_id.get(rec.step_id.as_str()).copied();
                rows.push(cols.iter().map(|(f, _)| cell_for(*f, i + 1, step, Some(rec))).collect());
                if let Some(p) = rec.screenshot_path.as_deref().map(PathBuf::from).filter(|p| p.is_file()) {
                    shots.push((i + 1, p));
                }
            }
        }
        _ => {
            for (i, step) in case.steps.iter().filter(|s| s.enabled != Some(false)).enumerate() {
                rows.push(cols.iter().map(|(f, _)| cell_for(*f, i + 1, Some(step), None)).collect());
            }
        }
    }
    Section {
        heading: format!("{} · {}", case.id, title),
        details,
        description: case.description.clone().filter(|d| !d.trim().is_empty()).filter(|_| show_details),
        preconditions: case.preconditions.clone().filter(|d| !d.trim().is_empty()).filter(|_| show_details),
        environment: environment_rows,
        status: t.result.as_ref().map(|r| r.status),
        rows,
        shots,
        id: case.id.clone(),
    }
}

fn build(tests: &[DocTest], tpl: Option<&DocTemplate>, project: &str) -> Document {
    let cols = columns(tpl);
    let title = tpl
        .and_then(|t| t.title.as_deref())
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("Test case document")
        .to_string();
    #[allow(clippy::cast_precision_loss)]
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or_default();
    let mut subtitle = format!(
        "{project} · {} test case{} · generated {}",
        tests.len(),
        if tests.len() == 1 { "" } else { "s" },
        crate::env::local_time(now)
    );
    let with_results = tests.iter().filter(|t| t.result.is_some()).count();
    if with_results > 0 {
        let passed =
            tests.iter().filter(|t| t.result.as_ref().is_some_and(|r| r.status == Status::Passed)).count();
        let _ = write!(subtitle, " · {passed} of {with_results} passed");
    }
    Document {
        title,
        subtitle,
        sections: tests.iter().map(|t| section(t, &cols, tpl)).collect(),
        columns: cols,
    }
}

/// Where the results in a document come from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocSource {
    /// Steps only: actual results and status left empty, to fill in by hand.
    StepsOnly,
    /// Each test's most recent run.
    LatestRun,
    /// One run: every test in it.
    Run(String),
}

impl DocSource {
    /// "none", "latest" or "run:<id>".
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "none" => Some(Self::StepsOnly),
            "latest" => Some(Self::LatestRun),
            _ => s.strip_prefix("run:").filter(|id| !id.is_empty()).map(|id| Self::Run(id.into())),
        }
    }
}

/// Gather the tests for a document. `load` reads a test case from the project; tests that no
/// longer exist are skipped (their ids are returned). Data-driven tests give one entry per row.
pub async fn collect(
    store: &crate::store::Store,
    source: &DocSource,
    ids: &[String],
    load: impl Fn(&str) -> Option<(TestEntry, TestCase)>,
) -> Result<(Vec<DocTest>, Vec<String>), crate::store::StoreError> {
    let mut out = Vec::new();
    let mut missing = Vec::new();
    let mut details: HashMap<String, crate::store::RunDetail> = HashMap::new();
    let ids: Vec<String> = match source {
        DocSource::Run(run_id) => {
            let d = store.run_detail(run_id).await?;
            let mut seen: Vec<String> = Vec::new();
            for t in &d.tests {
                if !seen.contains(&t.test_id) {
                    seen.push(t.test_id.clone());
                }
            }
            details.insert(run_id.clone(), d);
            seen
        }
        _ => ids.to_vec(),
    };
    for id in &ids {
        let Some((entry, case)) = load(id) else {
            missing.push(id.clone());
            continue;
        };
        let run_id = match source {
            DocSource::StepsOnly => None,
            DocSource::Run(r) => Some(r.clone()),
            DocSource::LatestRun => store.latest_run_with(id).await?,
        };
        let Some(run_id) = run_id else {
            out.push(DocTest { entry, case, result: None, run: None });
            continue;
        };
        if !details.contains_key(&run_id) {
            let d = store.run_detail(&run_id).await?;
            details.insert(run_id.clone(), d);
        }
        let Some(d) = details.get(&run_id) else { continue };
        let finals: Vec<&TestResultDetail> =
            crate::reports::final_attempts(&d.tests).into_iter().filter(|t| &t.test_id == id).collect();
        if finals.is_empty() {
            out.push(DocTest { entry, case, result: None, run: None });
            continue;
        }
        for r in finals {
            out.push(DocTest {
                entry: entry.clone(),
                case: case.clone(),
                result: Some(r.clone()),
                run: Some(d.run.clone()),
            });
        }
    }
    Ok((out, missing))
}

/// File name for a step's screenshot in the ZIP and the Excel sheet.
fn shot_name(test_id: &str, row: usize) -> String {
    format!("{test_id}/step-{row:02}.png")
}

// ---------------------------------------------------------------- HTML (and PDF)

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
    out
}

fn data_uri(p: &Path) -> Option<String> {
    let bytes = std::fs::read(p).ok()?;
    if bytes.len() > 8 * 1024 * 1024 {
        return None;
    }
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Relative widths of the step table columns.
fn weight(f: DocField) -> u32 {
    match f {
        DocField::Step => 4,
        DocField::Status | DocField::Time | DocField::Duration => 8,
        DocField::Action => 9,
        DocField::Data | DocField::Notes | DocField::Custom => 14,
        DocField::Target | DocField::Url => 16,
        DocField::Expected | DocField::Actual => 19,
        DocField::Description => 24,
        DocField::Screenshot => 26,
    }
}

/// A standalone HTML document (screenshots inline). Print it to get the PDF.
pub fn to_html(tests: &[DocTest], tpl: Option<&DocTemplate>, project: &str) -> String {
    render_html(&build(tests, tpl, project))
}

fn render_html(doc: &Document) -> String {
    let total: u32 = doc.columns.iter().map(|(f, _)| weight(*f)).sum::<u32>().max(1);
    let mut body = String::new();
    for (i, s) in doc.sections.iter().enumerate() {
        let _ = write!(body, "<section class=\"test{}\">", if i > 0 { " brk" } else { "" });
        let badge = s
            .status
            .map(|st| {
                let (bg, fg) = status_colors(st);
                format!(
                    "<span class=\"badge\" style=\"background:#{bg};color:#{fg}\">{}</span>",
                    status_text(st)
                )
            })
            .unwrap_or_default();
        let _ = write!(body, "<h2>{}{badge}</h2>", esc(&s.heading));
        if !s.details.is_empty() {
            body.push_str("<div class=\"meta\">");
            for (k, v) in &s.details {
                let _ = write!(body, "<span>{}: <b>{}</b></span>", esc(k), esc(v));
            }
            body.push_str("</div>");
        }
        if !s.environment.is_empty() {
            body.push_str("<div class=\"meta env\">");
            for (k, v) in &s.environment {
                let _ = write!(body, "<span>{}: <b>{}</b></span>", esc(k), esc(v));
            }
            body.push_str("</div>");
        }
        for (label, text) in [("Description", &s.description), ("Preconditions", &s.preconditions)] {
            if let Some(t) = text {
                let _ =
                    write!(body, "<p class=\"para\"><b>{label}:</b> {}</p>", esc(t).replace('\n', "<br>"));
            }
        }
        body.push_str("<table><colgroup>");
        for (f, _) in &doc.columns {
            let _ = write!(
                body,
                "<col style=\"width:{:.1}%\">",
                f64::from(weight(*f)) * 100.0 / f64::from(total)
            );
        }
        body.push_str("</colgroup><thead><tr>");
        for (_, label) in &doc.columns {
            let _ = write!(body, "<th>{}</th>", esc(label));
        }
        body.push_str("</tr></thead><tbody>");
        if s.rows.is_empty() {
            let _ =
                write!(body, "<tr><td colspan=\"{}\" class=\"none\">No steps</td></tr>", doc.columns.len());
        }
        for row in &s.rows {
            body.push_str("<tr>");
            for cell in row {
                match cell {
                    Cell::Text(t) => {
                        let _ = write!(body, "<td>{}</td>", esc(t).replace('\n', "<br>"));
                    }
                    Cell::Status(st) => {
                        let (bg, fg) = status_colors(*st);
                        let _ = write!(
                            body,
                            "<td><span class=\"badge\" style=\"background:#{bg};color:#{fg}\">{}</span></td>",
                            status_text(*st)
                        );
                    }
                    Cell::Image(p) => match p.as_deref().and_then(data_uri) {
                        Some(uri) => {
                            let _ = write!(body, "<td><img src=\"{uri}\" alt=\"Screenshot\"></td>");
                        }
                        None => body.push_str("<td></td>"),
                    },
                }
            }
            body.push_str("</tr>");
        }
        body.push_str("</tbody></table></section>");
    }
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
  @page {{ size: A4 landscape; }}
  * {{ box-sizing: border-box; }}
  body {{ font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", Arial, sans-serif; color: #0f172a; margin: 24px auto; max-width: 1400px; padding: 0 16px; }}
  h1 {{ font-size: 22px; margin: 0 0 4px; }}
  .sub {{ color: #64748b; margin-bottom: 20px; }}
  h2 {{ font-size: 15px; margin: 0 0 6px; display: flex; align-items: center; gap: 10px; }}
  .test {{ margin-bottom: 28px; }}
  .meta {{ display: flex; flex-wrap: wrap; gap: 2px 16px; color: #475569; margin-bottom: 4px; }}
  .meta b {{ color: #0f172a; font-weight: 600; }}
  .env {{ font-size: 11px; }}
  .para {{ margin: 4px 0; }}
  table {{ width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 8px; }}
  th, td {{ border: 1px solid #cbd5e1; padding: 5px 6px; vertical-align: top; text-align: left; overflow-wrap: anywhere; }}
  th {{ background: #f1f5f9; font-weight: 600; }}
  thead {{ display: table-header-group; }}
  tr {{ break-inside: avoid; }}
  td img {{ width: 100%; height: auto; border: 1px solid #e2e8f0; border-radius: 3px; }}
  .badge {{ display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }}
  .none {{ color: #94a3b8; text-align: center; }}
  @media print {{ body {{ margin: 0; max-width: none; padding: 0; }} .brk {{ break-before: page; }} }}
</style>
</head>
<body>
<h1>{title}</h1>
<div class="sub">{subtitle}</div>
{body}
</body>
</html>
"#,
        title = esc(&doc.title),
        subtitle = esc(&doc.subtitle),
    )
}

// ---------------------------------------------------------------- Word (.docx)

fn xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' => {}
            _ => out.push(c),
        }
    }
    out
}

/// Runs for text with line breaks.
fn w_runs(text: &str, rpr: &str) -> String {
    let mut out = String::new();
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            let _ = write!(out, "<w:r>{rpr}<w:br/></w:r>");
        }
        let _ = write!(out, "<w:r>{rpr}<w:t xml:space=\"preserve\">{}</w:t></w:r>", xml(line));
    }
    out
}

fn w_para(style: Option<&str>, runs: &str) -> String {
    let ppr = style.map(|s| format!("<w:pPr><w:pStyle w:val=\"{s}\"/></w:pPr>")).unwrap_or_default();
    format!("<w:p>{ppr}{runs}</w:p>")
}

/// "Label: value · Label: value" with bold values.
fn w_pairs(pairs: &[(String, String)], style: &str) -> String {
    let mut runs = String::new();
    for (i, (k, v)) in pairs.iter().enumerate() {
        if i > 0 {
            runs.push_str(&w_runs("   ", ""));
        }
        runs.push_str(&w_runs(&format!("{k}: "), "<w:rPr><w:color w:val=\"64748B\"/></w:rPr>"));
        runs.push_str(&w_runs(v, "<w:rPr><w:b/></w:rPr>"));
    }
    w_para(Some(style), &runs)
}

/// Width and height of a PNG from its header.
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[1..4] != b"PNG" {
        return None;
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    (w > 0 && h > 0).then_some((w, h))
}

const TWIP_EMU: i64 = 635;
/// A4 landscape, 0.5" margins.
const PAGE_W: u32 = 16838;
const PAGE_H: u32 = 11906;
const MARGIN: u32 = 720;

struct Media {
    name: String,
    bytes: Vec<u8>,
}

/// A Word document. Screenshots are embedded in the table.
pub fn to_docx(tests: &[DocTest], tpl: Option<&DocTemplate>, project: &str) -> Result<Vec<u8>, String> {
    let doc = build(tests, tpl, project);
    let usable = PAGE_W - 2 * MARGIN;
    let total: u32 = doc.columns.iter().map(|(f, _)| weight(*f)).sum::<u32>().max(1);
    let widths: Vec<u32> = doc.columns.iter().map(|(f, _)| usable * weight(*f) / total).collect();

    let mut media: Vec<Media> = Vec::new();
    let mut body = String::new();
    body.push_str(&w_para(Some("Title"), &w_runs(&doc.title, "")));
    body.push_str(&w_para(Some("Subtle"), &w_runs(&doc.subtitle, "")));

    let border =
        |side: &str| format!("<w:{side} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"CBD5E1\"/>");
    let borders: String =
        ["top", "left", "bottom", "right", "insideH", "insideV"].iter().map(|s| border(s)).collect();

    for (si, s) in doc.sections.iter().enumerate() {
        if si > 0 {
            body.push_str("<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>");
        }
        let mut heading = w_runs(&s.heading, "");
        if let Some(st) = s.status {
            let (_, fg) = status_colors(st);
            heading.push_str(&w_runs(
                &format!("   {}", status_text(st)),
                &format!("<w:rPr><w:color w:val=\"{fg}\"/></w:rPr>"),
            ));
        }
        body.push_str(&w_para(Some("Heading1"), &heading));
        if !s.details.is_empty() {
            body.push_str(&w_pairs(&s.details, "Meta"));
        }
        if !s.environment.is_empty() {
            body.push_str(&w_pairs(&s.environment, "Meta"));
        }
        for (label, text) in [("Description", &s.description), ("Preconditions", &s.preconditions)] {
            if let Some(t) = text {
                let runs =
                    format!("{}{}", w_runs(&format!("{label}: "), "<w:rPr><w:b/></w:rPr>"), w_runs(t, ""));
                body.push_str(&w_para(None, &runs));
            }
        }

        let _ = write!(
            body,
            "<w:tbl><w:tblPr><w:tblW w:w=\"{usable}\" w:type=\"dxa\"/><w:tblBorders>{borders}</w:tblBorders><w:tblLayout w:type=\"fixed\"/><w:tblCellMar><w:top w:w=\"40\" w:type=\"dxa\"/><w:left w:w=\"80\" w:type=\"dxa\"/><w:bottom w:w=\"40\" w:type=\"dxa\"/><w:right w:w=\"80\" w:type=\"dxa\"/></w:tblCellMar></w:tblPr><w:tblGrid>"
        );
        for w in &widths {
            let _ = write!(body, "<w:gridCol w:w=\"{w}\"/>");
        }
        body.push_str("</w:tblGrid><w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>");
        for ((_, label), w) in doc.columns.iter().zip(&widths) {
            let _ = write!(
                body,
                "<w:tc><w:tcPr><w:tcW w:w=\"{w}\" w:type=\"dxa\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"F1F5F9\"/></w:tcPr>{}</w:tc>",
                w_para(Some("Cell"), &w_runs(label, "<w:rPr><w:b/></w:rPr>"))
            );
        }
        body.push_str("</w:tr>");
        for row in &s.rows {
            body.push_str("<w:tr><w:trPr><w:cantSplit/></w:trPr>");
            for (cell, w) in row.iter().zip(&widths) {
                let content = match cell {
                    Cell::Text(t) => w_para(Some("Cell"), &w_runs(t, "")),
                    Cell::Status(st) => {
                        let (_, fg) = status_colors(*st);
                        w_para(
                            Some("Cell"),
                            &w_runs(
                                status_text(*st),
                                &format!("<w:rPr><w:b/><w:color w:val=\"{fg}\"/></w:rPr>"),
                            ),
                        )
                    }
                    Cell::Image(p) => {
                        let picture = p.as_ref().and_then(|p| std::fs::read(p).ok()).and_then(|bytes| {
                            let (pw, ph) = png_size(&bytes)?;
                            Some((bytes, pw, ph))
                        });
                        match picture {
                            Some((bytes, pw, ph)) => {
                                let n = media.len() + 1;
                                let cx = i64::from(w.saturating_sub(200)) * TWIP_EMU;
                                let cy = cx * i64::from(ph) / i64::from(pw);
                                media.push(Media { name: format!("image{n}.png"), bytes });
                                w_para(
                                    Some("Cell"),
                                    &format!(
                                        "<w:r><w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"><wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:docPr id=\"{n}\" name=\"Screenshot {n}\"/><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:pic><pic:nvPicPr><pic:cNvPr id=\"{n}\" name=\"image{n}.png\"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"rImg{n}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
                                    ),
                                )
                            }
                            None => w_para(Some("Cell"), ""),
                        }
                    }
                };
                let _ = write!(
                    body,
                    "<w:tc><w:tcPr><w:tcW w:w=\"{w}\" w:type=\"dxa\"/></w:tcPr>{content}</w:tc>"
                );
            }
            body.push_str("</w:tr>");
        }
        if s.rows.is_empty() {
            let _ = write!(
                body,
                "<w:tr><w:tc><w:tcPr><w:tcW w:w=\"{usable}\" w:type=\"dxa\"/><w:gridSpan w:val=\"{}\"/></w:tcPr>{}</w:tc></w:tr>",
                widths.len(),
                w_para(Some("Cell"), &w_runs("No steps", ""))
            );
        }
        body.push_str("</w:tbl>");
    }

    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>{body}<w:sectPr><w:pgSz w:w="{PAGE_W}" w:h="{PAGE_H}" w:orient="landscape"/><w:pgMar w:top="{MARGIN}" w:right="{MARGIN}" w:bottom="{MARGIN}" w:left="{MARGIN}" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>"#
    );
    let mut rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#,
    );
    for (i, m) in media.iter().enumerate() {
        let _ = write!(
            rels,
            r#"<Relationship Id="rImg{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/{}"/>"#,
            i + 1,
            m.name
        );
    }
    rels.push_str("</Relationships>");

    let mut out = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut out);
        let opts =
            zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let mut put = |name: &str, data: &[u8]| -> Result<(), String> {
            zip.start_file(name, opts).map_err(|e| e.to_string())?;
            zip.write_all(data).map_err(|e| e.to_string())
        };
        put("[Content_Types].xml", CONTENT_TYPES.as_bytes())?;
        put("_rels/.rels", ROOT_RELS.as_bytes())?;
        put("word/document.xml", document.as_bytes())?;
        put("word/styles.xml", STYLES.as_bytes())?;
        put("word/_rels/document.xml.rels", rels.as_bytes())?;
        for m in &media {
            put(&format!("word/media/{}", m.name), &m.bytes)?;
        }
        zip.finish().map_err(|e| e.to_string())?;
    }
    Ok(out.into_inner())
}

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="19"/><w:szCs w:val="19"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="40"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/><w:color w:val="0F172A"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtle"><w:name w:val="Subtle"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:color w:val="64748B"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="80"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/><w:color w:val="0F172A"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Meta"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="40"/></w:pPr><w:rPr><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Cell"><w:name w:val="Table cell"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr></w:style>
</w:styles>"#;

// ---------------------------------------------------------------- Excel (.xlsx)

fn sheet_name(id: &str, used: &mut Vec<String>) -> String {
    let base: String = id
        .chars()
        .map(|c| if matches!(c, '[' | ']' | ':' | '*' | '?' | '/' | '\\') { '_' } else { c })
        .take(28)
        .collect();
    let base = if base.trim().is_empty() { "Test".to_string() } else { base };
    let mut name = base.clone();
    let mut n = 2;
    while used.iter().any(|u| u.eq_ignore_ascii_case(&name)) {
        name = format!("{base} {n}");
        n += 1;
    }
    used.push(name.clone());
    name
}

/// An Excel workbook: a summary sheet, then one sheet per test case.
pub fn to_xlsx(
    path: &Path,
    tests: &[DocTest],
    tpl: Option<&DocTemplate>,
    project: &str,
) -> Result<(), String> {
    use rust_xlsxwriter::{Format, FormatAlign, FormatBorder, Image, Workbook};
    let doc = build(tests, tpl, project);
    let e = |e: rust_xlsxwriter::XlsxError| e.to_string();
    let mut wb = Workbook::new();
    let title = Format::new().set_bold().set_font_size(16);
    let muted = Format::new().set_font_color(0x0064_748B);
    let head = Format::new()
        .set_bold()
        .set_background_color(0x00F1_F5F9)
        .set_border(FormatBorder::Thin)
        .set_border_color(0x00CB_D5E1)
        .set_text_wrap()
        .set_align(FormatAlign::Top);
    let cell = Format::new()
        .set_text_wrap()
        .set_align(FormatAlign::Top)
        .set_border(FormatBorder::Thin)
        .set_border_color(0x00CB_D5E1);
    let label = Format::new().set_font_color(0x0064_748B);
    let value = Format::new().set_bold();
    let status_fmt = |s: Status| {
        let (bg, fg) = status_colors(s);
        let hex = |h: &str| u32::from_str_radix(h, 16).unwrap_or(0);
        cell.clone().set_bold().set_background_color(hex(bg)).set_font_color(hex(fg))
    };

    let mut used = vec!["Summary".to_string()];
    let names: Vec<String> = doc.sections.iter().map(|s| sheet_name(&s.id, &mut used)).collect();

    // Summary
    {
        let ws = wb.add_worksheet();
        ws.set_name("Summary").map_err(e)?;
        ws.write_with_format(0, 0, &doc.title, &title).map_err(e)?;
        ws.write_with_format(1, 0, &doc.subtitle, &muted).map_err(e)?;
        for (c, h) in ["ID", "Title", "Steps", "Result", "Sheet"].iter().enumerate() {
            ws.write_with_format(3, u16::try_from(c).unwrap_or(0), *h, &head).map_err(e)?;
        }
        for (i, (s, name)) in doc.sections.iter().zip(&names).enumerate() {
            let r = u32::try_from(i + 4).unwrap_or(u32::MAX);
            ws.write_with_format(r, 0, &s.id, &cell).map_err(e)?;
            let title_only = s.heading.split_once(" · ").map_or(s.heading.as_str(), |(_, t)| t);
            ws.write_with_format(r, 1, title_only, &cell).map_err(e)?;
            ws.write_with_format(r, 2, u32::try_from(s.rows.len()).unwrap_or(0), &cell).map_err(e)?;
            match s.status {
                Some(st) => ws.write_with_format(r, 3, status_text(st), &status_fmt(st)).map_err(e)?,
                None => ws.write_with_format(r, 3, "", &cell).map_err(e)?,
            };
            ws.write_url_with_text(r, 4, format!("internal:'{name}'!A1").as_str(), name.as_str())
                .map_err(e)?;
        }
        for (c, w) in [12.0, 50.0, 8.0, 12.0, 14.0].iter().enumerate() {
            ws.set_column_width(u16::try_from(c).unwrap_or(0), *w).map_err(e)?;
        }
    }

    for (s, name) in doc.sections.iter().zip(&names) {
        let ws = wb.add_worksheet();
        ws.set_name(name).map_err(e)?;
        ws.set_landscape();
        ws.write_with_format(0, 0, &s.heading, &title).map_err(e)?;
        let mut r: u32 = 1;
        for pairs in [&s.details, &s.environment] {
            for (k, v) in pairs.iter() {
                ws.write_with_format(r, 0, k, &label).map_err(e)?;
                ws.write_with_format(r, 1, v, &value).map_err(e)?;
                r += 1;
            }
        }
        for (k, v) in [("Description", &s.description), ("Preconditions", &s.preconditions)] {
            if let Some(v) = v {
                ws.write_with_format(r, 0, k, &label).map_err(e)?;
                ws.write(r, 1, v).map_err(e)?;
                r += 1;
            }
        }
        r += 1;
        let header_row = r;
        for (c, (_, l)) in doc.columns.iter().enumerate() {
            ws.write_with_format(r, u16::try_from(c).unwrap_or(0), l, &head).map_err(e)?;
        }
        for row in &s.rows {
            r += 1;
            let mut has_image = false;
            for (c, item) in row.iter().enumerate() {
                let c = u16::try_from(c).unwrap_or(0);
                match item {
                    Cell::Text(t) => {
                        ws.write_with_format(r, c, t, &cell).map_err(e)?;
                    }
                    Cell::Status(st) => {
                        ws.write_with_format(r, c, status_text(*st), &status_fmt(*st)).map_err(e)?;
                    }
                    Cell::Image(p) => {
                        ws.write_with_format(r, c, "", &cell).map_err(e)?;
                        if let Some(img) = p.as_ref().and_then(|p| Image::new(p).ok()) {
                            ws.insert_image_fit_to_cell(r, c, &img, true).map_err(e)?;
                            has_image = true;
                        }
                    }
                }
            }
            if has_image {
                ws.set_row_height(r, 120).map_err(e)?;
            }
        }
        for (c, (f, _)) in doc.columns.iter().enumerate() {
            let w = match f {
                DocField::Screenshot => 36.0,
                f => f64::from(weight(*f)) * 1.6,
            };
            ws.set_column_width(u16::try_from(c).unwrap_or(0), w.max(6.0)).map_err(e)?;
        }
        ws.set_column_width(0, 12.0_f64.max(f64::from(weight(doc.columns[0].0)) * 1.6)).map_err(e)?;
        ws.set_repeat_rows(header_row, header_row).map_err(e)?;
    }
    wb.save(path).map_err(e)
}

// ---------------------------------------------------------------- screenshots ZIP

/// All step screenshots, as `<test id>/step-NN.png`. `None` when there are none.
pub fn screenshots_zip(tests: &[DocTest]) -> Result<Option<Vec<u8>>, String> {
    let doc = build(tests, None, "");
    let mut used: Vec<String> = Vec::new();
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for s in &doc.sections {
        for (row, p) in &s.shots {
            let mut name = shot_name(&s.id, *row);
            let mut n = 2;
            while used.contains(&name) {
                name = format!("{}/step-{row:02}-{n}.png", s.id);
                n += 1;
            }
            used.push(name.clone());
            files.push((name, p.clone()));
        }
    }
    if files.is_empty() {
        return Ok(None);
    }
    let mut out = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut out);
        let opts =
            zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, p) in files {
            let bytes = std::fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            zip.start_file(name, opts).map_err(|e| e.to_string())?;
            zip.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        zip.finish().map_err(|e| e.to_string())?;
    }
    Ok(Some(out.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read as _;

    fn png(dir: &Path, name: &str) -> PathBuf {
        let p = dir.join(name);
        let mut bytes = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut bytes, 4, 2);
            enc.set_color(png::ColorType::Rgb);
            let mut w = enc.write_header().unwrap();
            w.write_image_data(&[200; 24]).unwrap();
        }
        std::fs::write(&p, bytes).unwrap();
        p
    }

    fn case() -> TestCase {
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 1,
            "id": "TC-0001",
            "title": "Sign in <works> & shows the dashboard",
            "priority": "high",
            "tags": ["smoke"],
            "preconditions": "A user account exists",
            "steps": [
                { "id": "open", "action": "navigate", "value": "/login" },
                { "id": "email", "action": "fill", "target": { "by": "label", "text": "Email" }, "value": "ada@example.com" },
                { "id": "pw", "action": "fill", "target": { "by": "label", "text": "Password" }, "value": "lovelace" },
                { "id": "card", "action": "fill", "frame": ["#payment"], "target": { "by": "label", "text": "Card" }, "value": "4111" },
                { "id": "check", "action": "assert", "target": { "by": "role", "role": "heading" }, "assert": { "type": "textEquals", "value": "Welcome" } },
                { "id": "off", "action": "click", "enabled": false, "target": { "by": "text", "text": "x" } }
            ]
        }))
        .unwrap()
    }

    fn entry() -> TestEntry {
        TestEntry {
            id: "TC-0001".into(),
            title: "Sign in".into(),
            path: "tests/auth/login.test.yaml".into(),
            folders: vec!["auth".into()],
            tags: vec![],
            priority: None,
            kind: "automated".into(),
            step_count: 6,
            requirements: vec![],
            owner: None,
            archived: false,
            custom: Default::default(),
            error: None,
        }
    }

    fn record(i: u32, id: &str, label: &str, status: Status, shot: Option<&Path>) -> StepRecord {
        StepRecord {
            step_index: i,
            step_id: id.into(),
            action: "fill".into(),
            label: label.into(),
            status,
            started_at: 1_764_680_645_000.0,
            duration_ms: 120.0,
            error_kind: None,
            error_message: (status == Status::Failed).then(|| "Expected \"Welcome\"".into()),
            expected: None,
            actual: (status == Status::Failed).then(|| "\"Hello\"".into()),
            skip_reason: None,
            screenshot_path: shot.map(|p| p.to_string_lossy().into_owned()),
            dom_snapshot_path: None,
            visual_baseline_path: None,
            visual_actual_path: None,
            visual_diff_path: None,
            visual_diff_percent: None,
            healed_with: None,
            url: Some("http://localhost/login".into()),
            manual: false,
            actual_result: None,
            notes: None,
            attachments: vec![],
        }
    }

    fn with_run(dir: &Path) -> DocTest {
        let shot = png(dir, "s1.png");
        let run = RunSummary {
            id: "r1".into(),
            name: "Smoke".into(),
            status: Status::Failed,
            trigger: "ui".into(),
            kind: "automated".into(),
            browser: "chromium".into(),
            viewport_width: 1280,
            viewport_height: 720,
            base_url: None,
            total: 1,
            passed: 0,
            failed: 1,
            skipped: 0,
            started_at: 1_764_680_645_000.0,
            finished_at: None,
            duration_ms: None,
            created_by: "ada".into(),
            os: Some("macOS 15.2 (arm64)".into()),
            time_zone: Some("Asia/Kolkata (UTC+05:30)".into()),
            browser_version: Some("131.0".into()),
        };
        let result = TestResultDetail {
            id: "tr1".into(),
            ordinal: 0,
            test_id: "TC-0001".into(),
            test_path: "tests/auth/login.test.yaml".into(),
            title: "Sign in <works> & shows the dashboard".into(),
            status: Status::Failed,
            attempt: 1,
            started_at: Some(1_764_680_645_000.0),
            duration_ms: Some(900.0),
            error_message: None,
            artifact_dir: None,
            video_path: None,
            trace_path: None,
            har_path: None,
            steps: vec![
                record(0, "email", "Fill field \"Email\"", Status::Passed, Some(&shot)),
                record(1, "check", "Assert heading text equals \"Welcome\"", Status::Failed, Some(&shot)),
            ],
            attachments: vec![],
        };
        DocTest { entry: entry(), case: case(), result: Some(result), run: Some(run) }
    }

    fn names_in<R: std::io::Read + std::io::Seek>(z: &mut zip::ZipArchive<R>) -> Vec<String> {
        (0..z.len()).map(|i| z.by_index(i).unwrap().name().unwrap().to_string()).collect()
    }

    fn unzip(bytes: &[u8], name: &str) -> String {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let mut f = z.by_name(name).unwrap();
        let mut s = String::new();
        f.read_to_string(&mut s).unwrap();
        s
    }

    #[test]
    fn steps_only_document_lists_enabled_steps_and_hides_secrets() {
        let t = DocTest { entry: entry(), case: case(), result: None, run: None };
        let html = to_html(&[t], None, "Demo");
        assert!(html.contains("<h1>Test case document</h1>"));
        assert!(html.contains("TC-0001 · Sign in &lt;works&gt; &amp; shows the dashboard"));
        assert!(html.contains("<b>Preconditions:</b> A user account exists"));
        assert!(html.contains("<td>ada@example.com</td>"));
        assert!(!html.contains("lovelace"), "password must be masked");
        assert!(
            html.contains("<td>heading text equals &quot;Welcome&quot;</td>"),
            "assertion as expected result"
        );
        assert!(!html.contains("Click &quot;x&quot;"), "disabled step left out");
        assert_eq!(html.matches("<tr><td>").count(), 5);
    }

    #[test]
    fn custom_template_controls_columns_and_title() {
        let tpl: DocTemplate = serde_json::from_value(serde_json::json!({
            "title": "Acme UAT",
            "details": false,
            "columns": [
                { "field": "step", "label": "No." },
                { "field": "description" },
                { "field": "target" },
                { "field": "custom", "label": "Tester sign-off" }
            ]
        }))
        .unwrap();
        let t = DocTest { entry: entry(), case: case(), result: None, run: None };
        let html = to_html(&[t], Some(&tpl), "Demo");
        assert!(html.contains("<h1>Acme UAT</h1>"));
        assert!(html.contains("<th>No.</th><th>Step</th><th>Element</th><th>Tester sign-off</th>"));
        assert!(html.contains("field &quot;Card&quot; (in iframe #payment)"), "{html}");
        assert!(!html.contains("Priority:"), "details off");
        assert!(!html.contains("Expected result"));
    }

    #[test]
    fn run_results_fill_actuals_status_environment_and_screenshots() {
        let dir = tempfile::tempdir().unwrap();
        let t = with_run(dir.path());
        let html = to_html(std::slice::from_ref(&t), None, "Demo");
        assert!(html.contains("As expected"));
        assert!(html.contains("<td>Got &quot;Hello&quot;</td>"));
        assert!(
            html.contains("<td>&quot;Email&quot; contains &quot;ada@example.com&quot;</td>"),
            "rule-based expected"
        );
        assert!(html.contains("OS: <b>macOS 15.2 (arm64)</b>"));
        assert!(html.contains("Browser: <b>chromium 131.0</b>"));
        assert!(html.contains("Time zone: <b>Asia/Kolkata (UTC+05:30)</b>"));
        assert_eq!(html.matches("data:image/png;base64,").count(), 2);
        assert!(html.contains(">Failed</span>"));
        assert!(html.contains("0 of 1 passed"));

        let docx = to_docx(std::slice::from_ref(&t), None, "Demo").unwrap();
        let body = unzip(&docx, "word/document.xml");
        assert!(body.contains("Sign in &lt;works&gt; &amp; shows the dashboard"));
        assert!(body.contains("r:embed=\"rImg2\""));
        assert!(body.contains("<w:tblHeader/>"));
        assert!(unzip(&docx, "word/_rels/document.xml.rels").contains("media/image2.png"));
        assert!(unzip(&docx, "[Content_Types].xml").contains("image/png"));

        let xlsx = dir.path().join("doc.xlsx");
        to_xlsx(&xlsx, std::slice::from_ref(&t), None, "Demo").unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&xlsx).unwrap()).unwrap();
        let names = names_in(&mut z);
        assert!(names.iter().any(|n| n.starts_with("xl/media/")), "{names:?}");
        let mut wb = String::new();
        z.by_name("xl/workbook.xml").unwrap().read_to_string(&mut wb).unwrap();
        assert!(wb.contains("name=\"Summary\"") && wb.contains("name=\"TC-0001\""), "{wb}");

        let zip = screenshots_zip(std::slice::from_ref(&t)).unwrap().unwrap();
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(zip)).unwrap();
        let mut names = names_in(&mut z);
        names.sort_unstable();
        assert_eq!(names, ["TC-0001/step-01.png", "TC-0001/step-02.png"]);
        assert!(screenshots_zip(&[DocTest { result: None, ..t }]).unwrap().is_none());
    }

    #[test]
    fn sheet_names_are_valid_and_unique() {
        let mut used = vec!["Summary".to_string()];
        assert_eq!(sheet_name("TC/1:2", &mut used), "TC_1_2");
        assert_eq!(sheet_name("TC/1:2", &mut used), "TC_1_2 2");
        assert_eq!(sheet_name("summary", &mut used), "summary 2");
    }
}
