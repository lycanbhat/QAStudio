//! HAR 1.2 export for captured network requests.

use std::collections::BTreeMap;

use serde_json::{Value, json};

use crate::store::NetworkRecord;
use crate::vars::Vars;

fn header_list(headers: &BTreeMap<String, String>, mask: Option<&Vars>) -> Vec<Value> {
    headers
        .iter()
        .map(|(name, value)| {
            let v = mask.map_or_else(|| value.clone(), |m| m.mask(value));
            json!({ "name": name, "value": v })
        })
        .collect()
}

fn query_params(url: &str, mask: Option<&Vars>) -> Vec<Value> {
    let Some((_, q)) = url.split_once('?') else { return vec![] };
    let q = q.split('#').next().unwrap_or(q);
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|pair| {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let v = mask.map_or_else(|| v.to_string(), |m| m.mask(v));
            json!({ "name": k, "value": v })
        })
        .collect()
}

fn rfc3339_ms(ms: f64) -> String {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let whole_ms = ms.max(0.0) as u64;
    let secs = whole_ms / 1000;
    let rem = whole_ms % 1000;
    let base =
        humantime::format_rfc3339_seconds(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs))
            .to_string();
    base.strip_suffix('Z').map_or(base.clone(), |s| format!("{s}.{rem:03}Z"))
}

/// Serialize `entries` into a HAR 1.2 JSON document.
pub fn to_har_json(entries: &[NetworkRecord], browser: &str, mask: Option<&Vars>) -> String {
    let har_entries: Vec<Value> = entries
        .iter()
        .map(|e| {
            let url = mask.map_or_else(|| e.url.clone(), |m| m.mask(&e.url));
            let post_data = e.post_data.as_ref().map(|p| {
                let text = mask.map_or_else(|| p.clone(), |m| m.mask(p));
                json!({
                    "mimeType": e.request_headers.get("content-type").cloned().unwrap_or_default(),
                    "text": text,
                })
            });
            let body_text = e.response_body.as_ref().map(|b| mask.map_or_else(|| b.clone(), |m| m.mask(b)));
            let time = e.duration_ms.unwrap_or(0.0);
            let mut req = json!({
                "method": e.method,
                "url": url,
                "httpVersion": "HTTP/1.1",
                "cookies": [],
                "headers": header_list(&e.request_headers, mask),
                "queryString": query_params(&url, mask),
                "headersSize": -1,
                "bodySize": e.post_data.as_ref().map_or(-1, |s| i64::try_from(s.len()).unwrap_or(-1)),
            });
            if let Some(pd) = post_data
                && let Some(obj) = req.as_object_mut()
            {
                obj.insert("postData".into(), pd);
            }
            let size = e.size_bytes.unwrap_or(-1.0);
            json!({
                "startedDateTime": rfc3339_ms(e.timestamp),
                "time": time,
                "request": req,
                "response": {
                    "status": e.status.unwrap_or(0),
                    "statusText": e.status_text.clone().unwrap_or_default(),
                    "httpVersion": "HTTP/1.1",
                    "cookies": [],
                    "headers": header_list(&e.response_headers, mask),
                    "content": {
                        "size": size.max(0.0),
                        "mimeType": e.mime_type.clone().unwrap_or_else(|| "application/octet-stream".into()),
                        "text": body_text.unwrap_or_default(),
                    },
                    "redirectURL": "",
                    "headersSize": -1,
                    "bodySize": size,
                    "_error": e.error_text,
                },
                "cache": {},
                "timings": { "send": 0, "wait": time, "receive": 0 },
                "_resourceType": e.resource_type,
                "_mocked": e.mocked,
            })
        })
        .collect();

    let doc = json!({
        "log": {
            "version": "1.2",
            "creator": { "name": "QA Studio", "version": env!("CARGO_PKG_VERSION") },
            "browser": { "name": browser, "version": "" },
            "pages": [],
            "entries": har_entries,
        }
    });
    serde_json::to_string_pretty(&doc).unwrap_or_else(|_| "{}".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_har_and_masks_secrets() {
        let mut vars = Vars::new();
        vars.set_secret("tok", "super-secret");
        let mut rh = BTreeMap::new();
        rh.insert("authorization".into(), "Bearer super-secret".into());
        let entries = vec![NetworkRecord {
            request_id: "r1".into(),
            method: "POST".into(),
            url: "http://127.0.0.1/api?k=super-secret".into(),
            resource_type: "fetch".into(),
            status: Some(200),
            status_text: Some("OK".into()),
            request_headers: rh,
            response_headers: BTreeMap::new(),
            post_data: Some("{\"token\":\"super-secret\"}".into()),
            response_body: Some("{\"ok\":true}".into()),
            response_body_truncated: false,
            mime_type: Some("application/json".into()),
            duration_ms: Some(42.0),
            size_bytes: Some(11.0),
            error_text: None,
            mocked: true,
            timestamp: 1_700_000_000_000.0,
        }];
        let har = to_har_json(&entries, "chromium", Some(&vars));
        assert!(!har.contains("super-secret"));
        let v: Value = serde_json::from_str(&har).unwrap();
        assert_eq!(v["log"]["version"], "1.2");
        assert_eq!(v["log"]["entries"][0]["response"]["status"], 200);
        assert_eq!(v["log"]["entries"][0]["_mocked"], true);
    }
}
