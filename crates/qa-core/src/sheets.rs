//! Test cases <-> CSV / Excel.
//!
//! Layout (common in test-management tools): one row per step; the test's own
//! columns are filled on its first row only. Import accepts the same layout and
//! tolerates other tools' column names.

use std::collections::BTreeMap;
use std::path::Path;

use qa_protocol::{CustomFieldDef, Step, TestCase};
use serde::Serialize;

use crate::model::{step_label, wire_name};
use crate::project::{ProjectError, TestEntry, invalid};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SheetFormat {
    Csv,
    Xlsx,
}

impl SheetFormat {
    pub fn from_path(p: &Path) -> Option<Self> {
        match p.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "csv" => Some(Self::Csv),
            "xlsx" | "xlsm" | "xls" | "ods" => Some(Self::Xlsx),
            _ => None,
        }
    }
}

const FIXED: &[&str] = &[
    "ID",
    "Title",
    "Folder",
    "Type",
    "Priority",
    "Tags",
    "Requirements",
    "Owner",
    "Description",
    "Preconditions",
    "Archived",
];
const STEP_COLS: &[&str] = &["Step", "Action", "Step Description", "Expected Result"];

fn header(defs: &[CustomFieldDef]) -> Vec<String> {
    FIXED
        .iter()
        .map(|s| (*s).to_string())
        .chain(defs.iter().map(|d| d.label.clone()))
        .chain(STEP_COLS.iter().map(|s| (*s).to_string()))
        .collect()
}

fn custom_text(case: &TestCase, key: &str) -> String {
    case.custom
        .get(key)
        .map(|v| match serde_json::to_value(v).unwrap_or(serde_json::Value::Null) {
            serde_json::Value::String(s) => s,
            serde_json::Value::Number(n) => match n.as_f64() {
                #[allow(clippy::cast_possible_truncation)]
                Some(f) if f.fract() == 0.0 => (f as i64).to_string(),
                _ => n.to_string(),
            },
            other => other.to_string(),
        })
        .unwrap_or_default()
}

fn step_text(s: &Step) -> String {
    if matches!(s.action, qa_protocol::StepAction::Manual) {
        s.description.clone().unwrap_or_default()
    } else {
        step_label(s)
    }
}

/// Rows (including the header) for the given tests.
pub fn rows(tests: &[(TestEntry, TestCase)], defs: &[CustomFieldDef]) -> Vec<Vec<String>> {
    let mut out = vec![header(defs)];
    for (e, t) in tests {
        let test_cols: Vec<String> = [
            t.id.clone(),
            t.title.clone(),
            e.folders.join("/"),
            t.type_.as_ref().map_or_else(|| "automated".into(), wire_name),
            t.priority.as_ref().map(wire_name).unwrap_or_default(),
            t.tags.join(", "),
            t.requirements.join(", "),
            t.owner.clone().unwrap_or_default(),
            t.description.clone().unwrap_or_default(),
            t.preconditions.clone().unwrap_or_default(),
            if t.archived == Some(true) { "yes".into() } else { String::new() },
        ]
        .into_iter()
        .chain(defs.iter().map(|d| custom_text(t, &d.key)))
        .collect();
        if t.steps.is_empty() {
            out.push(test_cols.into_iter().chain(STEP_COLS.iter().map(|_| String::new())).collect());
            continue;
        }
        for (i, s) in t.steps.iter().enumerate() {
            let lead = if i == 0 { test_cols.clone() } else { vec![String::new(); test_cols.len()] };
            out.push(
                lead.into_iter()
                    .chain([
                        (i + 1).to_string(),
                        wire_name(&s.action),
                        step_text(s),
                        s.expected.clone().unwrap_or_default(),
                    ])
                    .collect(),
            );
        }
    }
    out
}

pub fn export(
    path: &Path,
    tests: &[(TestEntry, TestCase)],
    defs: &[CustomFieldDef],
) -> Result<(), ProjectError> {
    let data = rows(tests, defs);
    let err = |e: String| invalid(path, e);
    match SheetFormat::from_path(path) {
        Some(SheetFormat::Csv) => {
            let mut w = csv::Writer::from_path(path).map_err(|e| err(e.to_string()))?;
            for r in &data {
                w.write_record(r).map_err(|e| err(e.to_string()))?;
            }
            w.flush().map_err(|e| err(e.to_string()))
        }
        Some(SheetFormat::Xlsx) => {
            use rust_xlsxwriter::{Format, Workbook};
            let mut wb = Workbook::new();
            let ws = wb.add_worksheet();
            ws.set_name("Test cases").map_err(|e| err(e.to_string()))?;
            let bold = Format::new().set_bold().set_background_color(0x00E4_E6F0);
            let wrap = Format::new().set_text_wrap();
            for (r, row) in data.iter().enumerate() {
                let r = u32::try_from(r).unwrap_or(u32::MAX);
                for (c, v) in row.iter().enumerate() {
                    let c = u16::try_from(c).unwrap_or(u16::MAX);
                    let res = if r == 0 {
                        ws.write_with_format(r, c, v, &bold)
                    } else {
                        ws.write_with_format(r, c, v, &wrap)
                    };
                    res.map_err(|e| err(e.to_string()))?;
                }
            }
            let widths: Vec<f64> = data[0]
                .iter()
                .map(|h| match h.as_str() {
                    "Title" | "Step Description" | "Expected Result" | "Description" => 40.0,
                    "ID" | "Step" | "Archived" => 10.0,
                    _ => 16.0,
                })
                .collect();
            for (c, w) in widths.iter().enumerate() {
                ws.set_column_width(u16::try_from(c).unwrap_or(u16::MAX), *w)
                    .map_err(|e| err(e.to_string()))?;
            }
            ws.set_freeze_panes(1, 0).map_err(|e| err(e.to_string()))?;
            ws.autofilter(
                0,
                0,
                u32::try_from(data.len().saturating_sub(1)).unwrap_or(0),
                u16::try_from(data[0].len().saturating_sub(1)).unwrap_or(0),
            )
            .map_err(|e| err(e.to_string()))?;
            wb.save(path).map_err(|e| err(e.to_string()))
        }
        None => Err(err("use a .csv or .xlsx file name".into())),
    }
}

// ---------------------------------------------------------------- import

/// A test read from a sheet.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SheetTest {
    pub id: Option<String>,
    pub title: String,
    pub folders: Vec<String>,
    pub kind: Option<String>,
    pub priority: Option<String>,
    pub tags: Vec<String>,
    pub requirements: Vec<String>,
    pub owner: Option<String>,
    pub description: Option<String>,
    pub preconditions: Option<String>,
    pub custom: BTreeMap<String, String>,
    pub steps: Vec<SheetStep>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SheetStep {
    pub text: String,
    pub expected: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Col {
    Id,
    Title,
    Folder,
    Kind,
    Priority,
    Tags,
    Requirements,
    Owner,
    Description,
    Preconditions,
    Step,
    StepText,
    /// "Action": step text in some tools; our own exports use it for the action name.
    Action,
    Expected,
    Custom(usize),
    Ignore,
}

fn classify(h: &str, defs: &[CustomFieldDef]) -> Col {
    let k: String = h.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    if let Some(i) = defs.iter().position(|d| {
        d.label.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>() == k
            || d.key.to_lowercase() == k
    }) {
        return Col::Custom(i);
    }
    match k.as_str() {
        "id" | "testid" | "caseid" | "testcaseid" | "key" => Col::Id,
        "title" | "name" | "summary" | "testcase" | "testname" | "testcasetitle" => Col::Title,
        "folder" | "section" | "suite" | "path" | "module" | "component" => Col::Folder,
        "type" | "testtype" | "kind" => Col::Kind,
        "priority" | "severity" => Col::Priority,
        "tags" | "labels" | "tag" | "label" => Col::Tags,
        "requirements" | "requirement" | "references" | "refs" | "stories" | "story" | "jira" => {
            Col::Requirements
        }
        "owner" | "assignee" | "author" => Col::Owner,
        "description" | "objective" => Col::Description,
        "preconditions" | "precondition" | "prerequisites" => Col::Preconditions,
        "step" | "stepno" | "stepnumber" | "step#" => Col::Step,
        "stepdescription" | "steps" | "steptext" | "stepaction" | "teststep" | "teststeps" => Col::StepText,
        "action" => Col::Action,
        "expected" | "expectedresult" | "expectedresults" | "stepexpectedresult" => Col::Expected,
        _ => Col::Ignore,
    }
}

fn list(s: &str) -> Vec<String> {
    s.split([',', ';', '\n']).map(str::trim).filter(|t| !t.is_empty()).map(String::from).collect()
}

fn priority(s: &str) -> Option<String> {
    let p = match s.trim().to_lowercase().as_str() {
        "" => return None,
        "critical" | "blocker" | "highest" | "p0" | "p1" | "1" | "urgent" => "critical",
        "high" | "major" | "p2" | "2" => "high",
        "medium" | "normal" | "p3" | "3" => "medium",
        "low" | "minor" | "lowest" | "trivial" | "p4" | "p5" | "4" | "5" => "low",
        _ => return None,
    };
    Some(p.into())
}

fn read_rows(path: &Path) -> Result<Vec<Vec<String>>, ProjectError> {
    let err = |e: String| invalid(path, e);
    match SheetFormat::from_path(path) {
        Some(SheetFormat::Csv) => {
            let mut r = csv::ReaderBuilder::new()
                .has_headers(false)
                .flexible(true)
                .from_path(path)
                .map_err(|e| err(e.to_string()))?;
            r.records()
                .map(|rec| rec.map(|x| x.iter().map(String::from).collect()).map_err(|e| err(e.to_string())))
                .collect()
        }
        Some(SheetFormat::Xlsx) => {
            use calamine::{Data, Reader, open_workbook_auto};
            let mut wb = open_workbook_auto(path).map_err(|e| err(e.to_string()))?;
            let name =
                wb.sheet_names().first().cloned().ok_or_else(|| err("workbook has no sheets".into()))?;
            let range = wb.worksheet_range(&name).map_err(|e| err(e.to_string()))?;
            Ok(range
                .rows()
                .map(|r| {
                    r.iter()
                        .map(|c| match c {
                            Data::Empty => String::new(),
                            Data::Float(f) if f.fract() == 0.0 => format!("{f:.0}"),
                            other => other.to_string(),
                        })
                        .collect()
                })
                .collect())
        }
        None => Err(err("use a .csv or .xlsx file".into())),
    }
}

/// Parse a sheet into tests. Rows with a title (or id) start a test; following rows
/// with only step columns add steps to it.
pub fn import(path: &Path, defs: &[CustomFieldDef]) -> Result<(Vec<SheetTest>, Vec<String>), ProjectError> {
    let rows = read_rows(path)?;
    let mut warnings = vec![];
    let Some(head_idx) = rows.iter().position(|r| r.iter().any(|c| !c.trim().is_empty())) else {
        return Ok((vec![], vec!["the file is empty".into()]));
    };
    let cols: Vec<Col> = rows[head_idx].iter().map(|h| classify(h, defs)).collect();
    if !cols.contains(&Col::Title) {
        return Err(invalid(path, "no Title column (also accepted: Name, Summary, Test Case)"));
    }
    let mut tests: Vec<SheetTest> = vec![];
    for (n, row) in rows.iter().enumerate().skip(head_idx + 1) {
        let get = |c: Col| {
            cols.iter()
                .position(|x| *x == c)
                .and_then(|i| row.get(i))
                .map(|s| s.trim().to_string())
                .unwrap_or_default()
        };
        if row.iter().all(|c| c.trim().is_empty()) {
            continue;
        }
        let title = get(Col::Title);
        let id = get(Col::Id);
        if !title.is_empty() || !id.is_empty() {
            if title.is_empty() {
                warnings.push(format!("Row {}: test {id} has no title; using the id", n + 1));
            }
            let mut t = SheetTest {
                id: Some(id.clone()).filter(|s| !s.is_empty()),
                title: if title.is_empty() { id } else { title },
                folders: get(Col::Folder)
                    .split(['/', '>', '\\'])
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect(),
                kind: Some(get(Col::Kind).to_lowercase())
                    .filter(|k| ["manual", "automated", "hybrid"].contains(&k.as_str())),
                priority: priority(&get(Col::Priority)),
                tags: list(&get(Col::Tags)),
                requirements: list(&get(Col::Requirements)),
                owner: Some(get(Col::Owner)).filter(|s| !s.is_empty()),
                description: Some(get(Col::Description)).filter(|s| !s.is_empty()),
                preconditions: Some(get(Col::Preconditions)).filter(|s| !s.is_empty()),
                ..Default::default()
            };
            if !get(Col::Priority).is_empty() && t.priority.is_none() {
                warnings.push(format!("Row {}: unknown priority {:?} ignored", n + 1, get(Col::Priority)));
            }
            for (i, c) in cols.iter().enumerate() {
                if let (Col::Custom(d), Some(v)) = (c, row.get(i))
                    && !v.trim().is_empty()
                {
                    t.custom.insert(defs[*d].key.clone(), v.trim().to_string());
                }
            }
            tests.push(t);
        }
        let text = if cols.contains(&Col::StepText) { get(Col::StepText) } else { get(Col::Action) };
        let expected = get(Col::Expected);
        if text.is_empty() && expected.is_empty() {
            continue;
        }
        match tests.last_mut() {
            Some(t) => t.steps.push(SheetStep { text, expected: Some(expected).filter(|s| !s.is_empty()) }),
            None => warnings.push(format!("Row {}: step before any test; skipped", n + 1)),
        }
    }
    Ok((tests, warnings))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn defs() -> Vec<CustomFieldDef> {
        serde_json::from_value(serde_json::json!([{"key": "team", "label": "Team", "type": "text"}])).unwrap()
    }

    fn case() -> (TestEntry, TestCase) {
        let t: TestCase = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1, "id": "TC-1", "title": "Login", "priority": "high", "tags": ["smoke", "auth"],
            "requirements": ["REQ-1"], "type": "hybrid", "custom": {"team": "payments"},
            "steps": [
                {"id": "a", "action": "navigate", "value": "/login"},
                {"id": "b", "action": "manual", "description": "Check the logo", "expected": "Logo is indigo"}
            ]
        }))
        .unwrap();
        let e = TestEntry {
            id: "TC-1".into(),
            title: "Login".into(),
            path: "tests/auth/login.test.yaml".into(),
            folders: vec!["auth".into()],
            tags: vec![],
            priority: None,
            kind: "hybrid".into(),
            step_count: 2,
            requirements: vec![],
            owner: None,
            archived: false,
            custom: Default::default(),
            error: None,
        };
        (e, t)
    }

    #[test]
    fn rows_have_one_line_per_step() {
        let r = rows(&[case()], &defs());
        assert_eq!(r[0].iter().rev().take(4).rev().cloned().collect::<Vec<_>>(), STEP_COLS);
        assert_eq!(r.len(), 3);
        assert_eq!(&r[1][..6], &["TC-1", "Login", "auth", "hybrid", "high", "smoke, auth"]);
        assert_eq!(r[1][11], "payments");
        assert_eq!(&r[1][12..], &["1", "navigate", "Navigate to /login", ""]);
        assert!(r[2][..12].iter().all(String::is_empty));
        assert_eq!(&r[2][12..], &["2", "manual", "Check the logo", "Logo is indigo"]);
    }

    #[test]
    fn csv_and_xlsx_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["t.csv", "t.xlsx"] {
            let p = dir.path().join(name);
            export(&p, &[case()], &defs()).unwrap();
            let (tests, warnings) = import(&p, &defs()).unwrap();
            assert!(warnings.is_empty(), "{warnings:?}");
            assert_eq!(tests.len(), 1, "{name}");
            let t = &tests[0];
            assert_eq!(
                (t.id.as_deref(), t.title.as_str(), t.folders.clone()),
                (Some("TC-1"), "Login", vec!["auth".to_string()])
            );
            assert_eq!((t.kind.as_deref(), t.priority.as_deref()), (Some("hybrid"), Some("high")));
            assert_eq!(t.tags, vec!["smoke", "auth"]);
            assert_eq!(t.custom.get("team").map(String::as_str), Some("payments"));
            assert_eq!(
                t.steps[1],
                SheetStep { text: "Check the logo".into(), expected: Some("Logo is indigo".into()) }
            );
        }
        assert!(export(&dir.path().join("t.txt"), &[case()], &[]).is_err());
    }

    #[test]
    fn imports_other_tools_headers() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("x.csv");
        std::fs::write(
            &p,
            "Case ID,Summary,Section,Severity,Labels,References,Steps,Expected Results\n\
             ,Checkout works,Shop > Cart,P1,\"cart; pay\",JIRA-9,Add item,Item in cart\n\
             ,,,,,,Pay,Receipt shown\n\
             C2,,,,,,,\n\
             ,Refund,Shop,weird,,,,\n",
        )
        .unwrap();
        let (tests, warnings) = import(&p, &[]).unwrap();
        assert_eq!(tests.len(), 3);
        let t = &tests[0];
        assert_eq!(
            (t.title.as_str(), t.folders.clone(), t.priority.as_deref()),
            ("Checkout works", vec!["Shop".to_string(), "Cart".to_string()], Some("critical"))
        );
        assert_eq!(
            (t.tags.clone(), t.requirements.clone()),
            (vec!["cart".to_string(), "pay".to_string()], vec!["JIRA-9".to_string()])
        );
        assert_eq!(t.steps.len(), 2);
        assert_eq!(tests[1].title, "C2");
        assert_eq!(warnings.len(), 2, "{warnings:?}"); // missing title + unknown priority
        std::fs::write(&p, "Foo,Bar\n1,2\n").unwrap();
        assert!(import(&p, &[]).is_err());
        // Xray-style: "Action" holds the step text when there is no step-text column.
        std::fs::write(&p, "Summary,Action,Expected Result\nA,Open app,Home\n").unwrap();
        assert_eq!(import(&p, &[]).unwrap().0[0].steps[0].text, "Open app");
    }
}
