//! Playwright `.zip` trace parser for the built-in Trace Viewer.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;

use crate::error::CoreError;
use crate::store::{ConsoleRecord, NetworkRecord, PageErrorRecord};

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TraceFrame {
    pub timestamp_ms: f64,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TraceAction {
    pub call_id: String,
    pub api_name: String,
    pub params_json: String,
    pub start_ms: f64,
    pub end_ms: f64,
    pub duration_ms: f64,
    pub error: Option<String>,
    pub before_html: Option<String>,
    pub after_html: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TraceData {
    pub browser_name: String,
    pub playwright_version: String,
    pub wall_time_ms: f64,
    pub actions: Vec<TraceAction>,
    pub frames: Vec<TraceFrame>,
    pub console: Vec<ConsoleRecord>,
    pub errors: Vec<PageErrorRecord>,
    pub network: Vec<NetworkRecord>,
}

const VOID_TAGS: &[&str] = &[
    "AREA", "BASE", "BR", "COL", "EMBED", "HR", "IMG", "INPUT", "LINK", "META", "PARAM", "SOURCE", "TRACK",
    "WBR",
];

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn escape_attr(s: &str) -> String {
    escape_html(s).replace('"', "&quot;")
}

/// Reconstruct HTML from Playwright's compact DOM snapshot node array:
/// `["TAG", {attrs}, ...children]` or `[refSnapIndex, nodeIndex]` referencing earlier snapshots.
fn render_node(node: &Value, history: &[Value], depth: usize) -> String {
    if depth > 64 {
        return String::new();
    }
    if let Some(s) = node.as_str() {
        return escape_html(s);
    }
    let Some(arr) = node.as_array() else { return String::new() };
    if arr.len() == 2
        && let (Some(snap_idx), Some(node_idx)) = (arr[0].as_u64(), arr[1].as_u64())
        && let Some(target) = lookup_node(history, snap_idx as usize, node_idx as usize)
    {
        return render_node(target, history, depth + 1);
    }
    let Some(tag) = arr.first().and_then(Value::as_str) else { return String::new() };
    let lower = tag.to_ascii_lowercase();
    let mut out = format!("<{lower}");
    if let Some(attrs) = arr.get(1).and_then(Value::as_object) {
        for (k, v) in attrs {
            if k.starts_with("__playwright") {
                continue;
            }
            if let Some(s) = v.as_str() {
                out.push_str(&format!(" {k}=\"{}\"", escape_attr(s)));
            } else if v.as_bool() == Some(true) {
                out.push_str(&format!(" {k}"));
            }
        }
    }
    out.push('>');
    if VOID_TAGS.contains(&tag) {
        return out;
    }
    for child in arr.iter().skip(2) {
        out.push_str(&render_node(child, history, depth + 1));
    }
    out.push_str(&format!("</{lower}>"));
    out
}

fn collect_indexed(node: &Value, out: &mut Vec<Value>) {
    if let Some(arr) = node.as_array() {
        // Sub-node references are `[snapIdx, nodeIdx]`, not element arrays.
        if arr.first().and_then(Value::as_str).is_some() {
            out.push(node.clone());
            for child in arr.iter().skip(2) {
                collect_indexed(child, out);
            }
        }
    }
}

fn lookup_node(history: &[Value], snap_idx: usize, node_idx: usize) -> Option<&Value> {
    let snap = history.get(snap_idx)?;
    // `history` stores flattened pre-order element nodes for each snapshot.
    snap.as_array()?.get(node_idx)
}

fn flatten_snapshot(root: &Value) -> Value {
    let mut nodes = Vec::new();
    collect_indexed(root, &mut nodes);
    Value::Array(nodes)
}

fn map_headers(arr: Option<&Vec<Value>>) -> std::collections::BTreeMap<String, String> {
    let mut out = std::collections::BTreeMap::new();
    let Some(list) = arr else { return out };
    for item in list {
        if let (Some(n), Some(v)) = (item["name"].as_str(), item["value"].as_str()) {
            out.insert(n.to_ascii_lowercase(), v.to_string());
        }
    }
    out
}

/// Parse a Playwright `.zip` trace file into timeline actions, screenshots, console, errors and network.
pub fn parse_trace_zip(path: &Path) -> Result<TraceData, CoreError> {
    let io = |e: std::io::Error| CoreError::Protocol(e.to_string());
    let file = File::open(path).map_err(io)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| CoreError::Protocol(format!("invalid trace zip: {e}")))?;

    let mut trace_text = String::new();
    let mut network_text = String::new();
    let mut frame_blobs: Vec<(String, Vec<u8>)> = Vec::new();

    for i in 0..archive.len() {
        let mut entry =
            archive.by_index(i).map_err(|e| CoreError::Protocol(format!("zip entry error: {e}")))?;
        let name = entry.name().map_err(|e| CoreError::Protocol(format!("zip name error: {e}")))?.to_string();
        if name == "trace.trace" {
            entry.read_to_string(&mut trace_text).map_err(io)?;
        } else if name == "trace.network" {
            entry.read_to_string(&mut network_text).map_err(io)?;
        } else if name.starts_with("screencast/") && name.ends_with(".jpeg") {
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(io)?;
            frame_blobs.push((name, bytes));
        }
    }

    let mut browser_name = String::new();
    let mut playwright_version = String::new();
    let mut wall_time_ms = 0.0_f64;
    let mut monotonic_base = 0.0_f64;

    struct PendingAction {
        call_id: String,
        api_name: String,
        params_json: String,
        start_ms: f64,
        end_ms: f64,
        error: Option<String>,
    }

    let mut pending: HashMap<String, PendingAction> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut snap_history: Vec<Value> = Vec::new();
    let mut snapshots: HashMap<(String, String), String> = HashMap::new();
    let mut frames: Vec<TraceFrame> = Vec::new();
    let mut frame_by_sha1: HashMap<String, String> = HashMap::new();
    for (name, bytes) in frame_blobs {
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let url = format!("data:image/jpeg;base64,{b64}");
        let key = name.trim_start_matches("screencast/").to_string();
        frame_by_sha1.insert(key, url);
    }

    let mut console = Vec::new();
    let mut errors = Vec::new();

    for line in trace_text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v["type"].as_str().unwrap_or("") {
            "context-options" => {
                browser_name = v["browserName"].as_str().unwrap_or("").to_string();
                playwright_version = v["playwrightVersion"].as_str().unwrap_or("").to_string();
                wall_time_ms = v["wallTime"].as_f64().unwrap_or(0.0);
                monotonic_base = v["monotonicTime"].as_f64().unwrap_or(0.0);
            }
            "before" => {
                let call_id = v["callId"].as_str().unwrap_or("").to_string();
                if call_id.is_empty() {
                    continue;
                }
                let class = v["class"].as_str().unwrap_or("");
                let method = v["method"].as_str().unwrap_or("");
                let api_name =
                    if class.is_empty() { method.to_string() } else { format!("{class}.{method}") };
                let params_json = serde_json::to_string(&v["params"]).unwrap_or_else(|_| "{}".into());
                let start_ms = (v["startTime"].as_f64().unwrap_or(monotonic_base) - monotonic_base).max(0.0);
                order.push(call_id.clone());
                pending.insert(
                    call_id.clone(),
                    PendingAction { call_id, api_name, params_json, start_ms, end_ms: start_ms, error: None },
                );
            }
            "after" => {
                if let Some(call_id) = v["callId"].as_str()
                    && let Some(a) = pending.get_mut(call_id)
                {
                    a.end_ms =
                        (v["endTime"].as_f64().unwrap_or(monotonic_base) - monotonic_base).max(a.start_ms);
                    if let Some(err) = v["error"]["message"].as_str() {
                        a.error = Some(err.to_string());
                    }
                }
            }
            "frame-snapshot" => {
                let snap = &v["snapshot"];
                if snap["isMainFrame"].as_bool() == Some(true) {
                    let html_ast = &snap["html"];
                    snap_history.push(flatten_snapshot(html_ast));
                    let html = format!("<!doctype html>{}", render_node(html_ast, &snap_history, 0));
                    if let (Some(cid), Some(phase)) = (snap["callId"].as_str(), snap["phase"].as_str()) {
                        snapshots.insert((cid.to_string(), phase.to_string()), html);
                    }
                }
            }
            "screencast-frame" => {
                if let Some(sha) = v["sha1"].as_str()
                    && let Some(data_url) = frame_by_sha1.get(sha)
                {
                    let ts = (v["timestamp"].as_f64().unwrap_or(monotonic_base) - monotonic_base).max(0.0);
                    frames.push(TraceFrame { timestamp_ms: ts, data_url: data_url.clone() });
                }
            }
            "console" => {
                console.push(ConsoleRecord {
                    level: v["messageType"].as_str().unwrap_or("log").to_string(),
                    text: v["text"].as_str().unwrap_or("").to_string(),
                    url: v["location"]["url"].as_str().filter(|s| !s.is_empty()).map(String::from),
                    line: v["location"]["lineNumber"].as_u64().and_then(|n| u32::try_from(n).ok()),
                    col: v["location"]["columnNumber"].as_u64().and_then(|n| u32::try_from(n).ok()),
                    timestamp: wall_time_ms
                        + (v["time"].as_f64().unwrap_or(monotonic_base) - monotonic_base).max(0.0),
                });
            }
            "error" => {
                errors.push(PageErrorRecord {
                    name: v["error"]["name"].as_str().unwrap_or("Error").to_string(),
                    message: v["error"]["message"].as_str().unwrap_or("").to_string(),
                    stack: v["error"]["stack"].as_str().map(String::from),
                    timestamp: wall_time_ms,
                });
            }
            _ => {}
        }
    }

    let mut network = Vec::new();
    for (idx, line) in network_text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v["type"].as_str() != Some("resource-snapshot") {
            continue;
        }
        let s = &v["snapshot"];
        let req = &s["request"];
        let res = &s["response"];
        network.push(NetworkRecord {
            request_id: format!("t{}", idx + 1),
            method: req["method"].as_str().unwrap_or("GET").to_string(),
            url: req["url"].as_str().unwrap_or("").to_string(),
            resource_type: s["_resourceType"].as_str().unwrap_or("other").to_string(),
            status: res["status"].as_i64().and_then(|n| i32::try_from(n).ok()),
            status_text: res["statusText"].as_str().map(String::from),
            request_headers: map_headers(req["headers"].as_array()),
            response_headers: map_headers(res["headers"].as_array()),
            post_data: req["postData"]["text"].as_str().map(String::from),
            response_body: res["content"]["text"].as_str().map(String::from),
            response_body_truncated: false,
            mime_type: res["content"]["mimeType"].as_str().map(String::from),
            duration_ms: s["time"].as_f64(),
            size_bytes: res["content"]["size"].as_f64(),
            error_text: res["_failureText"].as_str().map(String::from),
            mocked: false,
            timestamp: wall_time_ms,
        });
    }

    let actions = order
        .into_iter()
        .filter_map(|id| pending.remove(&id))
        .map(|a| {
            let before_html = snapshots.remove(&(a.call_id.clone(), "before".into()));
            let after_html = snapshots.remove(&(a.call_id.clone(), "after".into()));
            TraceAction {
                call_id: a.call_id,
                api_name: a.api_name,
                params_json: a.params_json,
                start_ms: a.start_ms,
                end_ms: a.end_ms,
                duration_ms: (a.end_ms - a.start_ms).max(0.0),
                error: a.error,
                before_html,
                after_html,
            }
        })
        .collect();

    Ok(TraceData {
        browser_name,
        playwright_version,
        wall_time_ms,
        actions,
        frames,
        console,
        errors,
        network,
    })
}
