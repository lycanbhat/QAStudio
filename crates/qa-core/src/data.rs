//! Data-driven tests: rows from inline data or a CSV / XLSX / JSON file.

use std::collections::BTreeMap;
use std::path::Path;

use qa_protocol::DataSource;

use crate::project::{ProjectError, invalid};

pub type Row = BTreeMap<String, String>;

fn json_text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Load rows for a test. Inline `rows` win over `file`.
pub fn load_rows(project_root: &Path, ds: &DataSource) -> Result<Vec<Row>, ProjectError> {
    if !ds.rows.is_empty() {
        return Ok(ds.rows.iter().map(|r| r.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).collect());
    }
    let Some(file) = &ds.file else { return Ok(vec![]) };
    let path = project_root.join(file);
    let canon_root = project_root
        .canonicalize()
        .map_err(|source| ProjectError::Io { path: project_root.to_path_buf(), source })?;
    let canon = path.canonicalize().map_err(|source| ProjectError::Io { path: path.clone(), source })?;
    if !canon.starts_with(&canon_root) {
        return Err(invalid(&path, "data files must be inside the project folder"));
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let err = |e: String| invalid(&path, e);
    match ext.as_str() {
        "json" => {
            let text = std::fs::read_to_string(&path)
                .map_err(|source| ProjectError::Io { path: path.clone(), source })?;
            let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| err(e.to_string()))?;
            let arr = v.as_array().ok_or_else(|| err("expected a JSON array of objects".into()))?;
            arr.iter()
                .map(|item| {
                    item.as_object()
                        .map(|o| o.iter().map(|(k, v)| (k.clone(), json_text(v))).collect())
                        .ok_or_else(|| err("every item must be an object".into()))
                })
                .collect()
        }
        "csv" => {
            let mut r = csv::Reader::from_path(&path).map_err(|e| err(e.to_string()))?;
            let headers: Vec<String> =
                r.headers().map_err(|e| err(e.to_string()))?.iter().map(|h| h.trim().to_string()).collect();
            r.records()
                .map(|rec| {
                    let rec = rec.map_err(|e| err(e.to_string()))?;
                    Ok(headers.iter().cloned().zip(rec.iter().map(String::from)).collect())
                })
                .collect()
        }
        "xlsx" | "xls" | "ods" => {
            use calamine::{Data, Reader, open_workbook_auto};
            let mut wb = open_workbook_auto(&path).map_err(|e| err(e.to_string()))?;
            let name =
                wb.sheet_names().first().cloned().ok_or_else(|| err("workbook has no sheets".into()))?;
            let range = wb.worksheet_range(&name).map_err(|e| err(e.to_string()))?;
            let mut rows = range.rows();
            let headers: Vec<String> = rows
                .next()
                .map(|h| h.iter().map(|c| c.to_string().trim().to_string()).collect())
                .unwrap_or_default();
            Ok(rows
                .filter(|r| r.iter().any(|c| !matches!(c, Data::Empty)))
                .map(|r| {
                    headers
                        .iter()
                        .cloned()
                        .zip(r.iter().map(|c| match c {
                            Data::Empty => String::new(),
                            Data::Float(f) if f.fract() == 0.0 => format!("{f:.0}"),
                            other => other.to_string(),
                        }))
                        .collect()
                })
                .collect())
        }
        _ => Err(err("data files must be .csv, .xlsx or .json".into())),
    }
}

/// Short label for an iteration, e.g. `#2 email=ada@…`.
pub fn row_label(index: usize, row: &Row) -> String {
    let first = row.iter().next().map(|(k, v)| {
        let v: String = v.chars().take(24).collect();
        format!(" {k}={v}")
    });
    format!("#{}{}", index + 1, first.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ds(json: serde_json::Value) -> DataSource {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn loads_inline_csv_json_and_xlsx() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("data")).unwrap();
        std::fs::write(root.join("data/u.csv"), "email,pw\na@x.io,1\nb@x.io,2\n").unwrap();
        std::fs::write(root.join("data/u.json"), r#"[{"email":"a@x.io","n":3},{"email":"b@x.io","n":null}]"#)
            .unwrap();

        let inline = load_rows(root, &ds(serde_json::json!({"rows": [{"a": "1"}]}))).unwrap();
        assert_eq!(inline[0]["a"], "1");
        let csv = load_rows(root, &ds(serde_json::json!({"file": "data/u.csv"}))).unwrap();
        assert_eq!((csv.len(), csv[1]["pw"].as_str()), (2, "2"));
        let json = load_rows(root, &ds(serde_json::json!({"file": "data/u.json"}))).unwrap();
        assert_eq!((json[0]["n"].as_str(), json[1]["n"].as_str()), ("3", ""));

        // XLSX via the export writer.
        let mut wb = rust_xlsxwriter::Workbook::new();
        let ws = wb.add_worksheet();
        ws.write(0, 0, "email").unwrap();
        ws.write(0, 1, "age").unwrap();
        ws.write(1, 0, "c@x.io").unwrap();
        ws.write(1, 1, 42).unwrap();
        wb.save(root.join("data/u.xlsx")).unwrap();
        let x = load_rows(root, &ds(serde_json::json!({"file": "data/u.xlsx"}))).unwrap();
        assert_eq!((x[0]["email"].as_str(), x[0]["age"].as_str()), ("c@x.io", "42"));

        assert!(load_rows(root, &ds(serde_json::json!({"file": "../etc/passwd"}))).is_err());
        assert!(load_rows(root, &ds(serde_json::json!({"file": "data/missing.csv"}))).is_err());
        assert_eq!(row_label(1, &csv[1]), "#2 email=b@x.io");
    }
}
