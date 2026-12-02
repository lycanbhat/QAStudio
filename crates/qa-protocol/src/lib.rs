//! QA Studio host <-> sidecar protocol types.
//!
//! Message types are generated at compile time from
//! `packages/protocol/schema/v1.json` (itself generated from the TypeBox source of
//! truth in `packages/protocol/src/schema.ts`). Never edit them by hand. A unit test
//! checks that the method table below matches the schema.

mod generated {
    #![allow(clippy::all, clippy::pedantic, clippy::unwrap_used, clippy::expect_used, clippy::panic)]
    #![allow(missing_docs, unused)]
    typify::import_types!(schema = "../../packages/protocol/schema/v1.json");
}
pub use generated::*;

pub mod frame;
pub mod rpc;

use serde::Serialize;
use serde::de::DeserializeOwned;

/// Protocol version spoken by this build. Must match `PROTOCOL_VERSION` in schema.ts.
pub const PROTOCOL_VERSION: &str = "1.7";

/// A request (host -> sidecar) with a typed result.
pub trait Request: Serialize {
    const METHOD: &'static str;
    type Result: DeserializeOwned;
}

/// A fire-and-forget notification (either direction).
pub trait Notification: Serialize + DeserializeOwned {
    const METHOD: &'static str;
}

macro_rules! requests {
    ($($method:literal => $params:ident -> $result:ident),* $(,)?) => {
        $(impl Request for $params { const METHOD: &'static str = $method; type Result = $result; })*
        /// Every request method with its params/result definition names.
        pub const REQUESTS: &[(&str, &str, &str)] = &[$(($method, stringify!($params), stringify!($result))),*];
    };
}

macro_rules! notifications {
    ($($method:literal => $params:ident),* $(,)?) => {
        $(impl Notification for $params { const METHOD: &'static str = $method; })*
        /// Every notification method with its params definition name.
        pub const NOTIFICATIONS: &[(&str, &str)] = &[$(($method, stringify!($params))),*];
    };
}

requests! {
    "system.hello" => SystemHelloParams -> SystemHelloResult,
    "system.ping" => SystemPingParams -> SystemPingResult,
    "system.shutdown" => SystemShutdownParams -> SystemShutdownResult,
    "system.devices" => SystemDevicesParams -> SystemDevicesResult,
    "browser.launch" => BrowserLaunchParams -> BrowserLaunchResult,
    "browser.close" => BrowserCloseParams -> BrowserCloseResult,
    "session.create" => SessionCreateParams -> SessionCreateResult,
    "session.info" => SessionInfoParams -> SessionInfoResult,
    "session.close" => SessionCloseParams -> SessionCloseResult,
    "session.traceStart" => SessionTraceStartParams -> SessionTraceStartResult,
    "session.traceStop" => SessionTraceStopParams -> SessionTraceStopResult,
    "session.storageState" => SessionStorageStateParams -> SessionStorageStateResult,
    "session.videoPath" => SessionVideoPathParams -> SessionVideoPathResult,
    "session.setMocks" => SessionSetMocksParams -> SessionSetMocksResult,
    "session.domSnapshot" => SessionDomSnapshotParams -> SessionDomSnapshotResult,
    "session.collectEvidence" => SessionCollectEvidenceParams -> SessionCollectEvidenceResult,
    "page.navigate" => PageNavigateParams -> PageNavigateResult,
    "page.reload" => PageReloadParams -> PageReloadResult,
    "page.goBack" => PageGoBackParams -> PageGoBackResult,
    "page.goForward" => PageGoForwardParams -> PageGoForwardResult,
    "page.setViewport" => PageSetViewportParams -> PageSetViewportResult,
    "page.screenshot" => PageScreenshotParams -> PageScreenshotResult,
    "screencast.start" => ScreencastStartParams -> ScreencastStartResult,
    "screencast.stop" => ScreencastStopParams -> ScreencastStopResult,
    "step.execute" => StepExecuteParams -> StepResult,
    "locator.suggest" => LocatorSuggestParams -> LocatorSuggestResult,
    "locator.inspect" => LocatorInspectParams -> LocatorInspectResult,
    "locator.count" => LocatorCountParams -> LocatorCountResult,
    "locator.selectors" => LocatorSelectorsParams -> LocatorSelectorsResult,
    "recorder.start" => RecorderStartParams -> RecorderStartResult,
    "recorder.stop" => RecorderStopParams -> RecorderStopResult,
    "doc.pdf" => DocPdfParams -> DocPdfResult,
    "spec.export" => SpecExportParams -> SpecExportResult,
    "spec.import" => SpecImportParams -> SpecImportResult,
    "api.request" => ApiRequestParams -> ApiResponse,
    "a11y.scan" => A11yScanParams -> A11yResult,
    "perf.measure" => PerfMeasureParams -> PerfMetrics,
    "perf.lighthouse" => PerfLighthouseParams -> LighthouseResult,
    "responsive.capture" => ResponsiveCaptureParams -> ResponsiveCaptureResult,
}

notifications! {
    "input.mouse" => InputMouseParams,
    "input.key" => InputKeyParams,
    "input.insertText" => InputInsertTextParams,
    "page.navigated" => PageNavigatedParams,
    "page.loadState" => PageLoadStateParams,
    "page.crashed" => PageCrashedParams,
    "page.closed" => PageClosedParams,
    "page.console" => PageConsoleParams,
    "page.error" => PageErrorParams,
    "network.event" => NetworkEventParams,
    "browser.disconnected" => BrowserDisconnectedParams,
    "step.highlight" => StepHighlightParams,
    "recorder.step" => RecorderStepParams,
    "log" => LogParams,
}

/// Application error codes (JSON-RPC `error.code`). Mirrors `ErrorCode` in schema.ts.
pub mod error_code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    pub const PROTOCOL_MISMATCH: i64 = -32001;
    pub const BROWSER_NOT_FOUND: i64 = -32002;
    pub const SESSION_NOT_FOUND: i64 = -32003;
    pub const STREAM_NOT_FOUND: i64 = -32004;
    pub const BROWSER_LAUNCH_FAILED: i64 = -32005;
    pub const NAVIGATION_FAILED: i64 = -32006;
    pub const TIMEOUT: i64 = -32007;
    pub const UNSUPPORTED: i64 = -32008;

    pub const ALL: &[(&str, i64)] = &[
        ("ParseError", PARSE_ERROR),
        ("InvalidRequest", INVALID_REQUEST),
        ("MethodNotFound", METHOD_NOT_FOUND),
        ("InvalidParams", INVALID_PARAMS),
        ("Internal", INTERNAL),
        ("ProtocolMismatch", PROTOCOL_MISMATCH),
        ("BrowserNotFound", BROWSER_NOT_FOUND),
        ("SessionNotFound", SESSION_NOT_FOUND),
        ("StreamNotFound", STREAM_NOT_FOUND),
        ("BrowserLaunchFailed", BROWSER_LAUNCH_FAILED),
        ("NavigationFailed", NAVIGATION_FAILED),
        ("Timeout", TIMEOUT),
        ("Unsupported", UNSUPPORTED),
    ];
}

/// True if a peer speaking `other` is compatible with us (same MAJOR version).
pub fn is_compatible(other: &str) -> bool {
    fn major(v: &str) -> Option<&str> {
        v.split('.').next().filter(|m| !m.is_empty())
    }
    major(other).is_some() && major(other) == major(PROTOCOL_VERSION)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::collections::BTreeSet;

    fn schema() -> Value {
        let text = include_str!("../../../packages/protocol/schema/v1.json");
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn method_table_matches_schema() {
        let s = schema();
        let methods = s["x-protocol"]["methods"].as_object().unwrap();
        let def = |r: &Value| r.as_str().unwrap().trim_start_matches("#/definitions/").to_string();

        let mut expected = BTreeSet::new();
        for (name, m) in methods {
            let mut entry = vec![name.clone(), def(&m["params"])];
            if m["kind"] == "request" {
                entry.push(def(&m["result"]));
            }
            expected.insert(entry);
        }
        let mut actual = BTreeSet::new();
        for (m, p, r) in REQUESTS {
            actual.insert(vec![m.to_string(), p.to_string(), r.to_string()]);
        }
        for (m, p) in NOTIFICATIONS {
            actual.insert(vec![m.to_string(), p.to_string()]);
        }
        assert_eq!(actual, expected, "Rust method table out of sync with schema/v1.json");
    }

    #[test]
    fn version_and_errors_match_schema() {
        let s = schema();
        assert_eq!(s["x-protocol"]["version"], PROTOCOL_VERSION);
        let errors = s["x-protocol"]["errors"].as_object().unwrap();
        assert_eq!(errors.len(), error_code::ALL.len());
        for (name, code) in error_code::ALL {
            assert_eq!(errors[*name], *code, "error code {name}");
        }
    }

    #[test]
    fn compatibility() {
        assert!(is_compatible("1.0"));
        assert!(is_compatible("1.1"));
        assert!(is_compatible("1.7"));
        assert!(!is_compatible("2.0"));
        assert!(!is_compatible(""));
    }

    #[test]
    fn test_case_round_trips_through_generated_types() {
        let json = serde_json::json!({
            "schemaVersion": 1, "id": "TC-1", "title": "Login", "tags": ["smoke"], "priority": "high",
            "steps": [
                {"id": "s1", "action": "navigate", "value": "/login"},
                {"id": "s2", "action": "fill", "target": {"by": "label", "text": "Email"}, "value": "a@b.c"},
                {"id": "s3", "action": "click", "target": {"by": "role", "role": "button", "name": "Sign in"},
                 "fallbacks": [{"by": "testId", "testId": "login"}, {"by": "css", "selector": "#login", "nth": 0}],
                 "options": {"modifiers": ["Shift"], "clickCount": 2}},
                {"id": "s4", "action": "assert",
                 "assert": {"type": "textContains", "target": {"by": "text", "text": "Welcome"}, "value": "Ada"}}
            ]
        });
        let tc: TestCase = serde_json::from_value(json.clone()).unwrap();
        assert!(matches!(tc.steps[2].target, Some(Locator::Role { .. })));
        assert_eq!(serde_json::to_value(&tc).unwrap(), json);
        let bad = serde_json::json!({"schemaVersion": 1, "id": "x", "title": "x",
            "steps": [{"id": "s", "action": "click", "target": {"by": "role"}}]});
        assert!(serde_json::from_value::<TestCase>(bad).is_err(), "role locator requires `role`");
    }

    #[test]
    fn custom_fields_and_archived_round_trip() {
        let json = serde_json::json!({"schemaVersion": 1, "id": "T", "title": "t", "archived": true,
            "custom": {"team": "payments", "points": 3, "flaky": false}, "steps": []});
        let tc: TestCase = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(tc.archived, Some(true));
        // Numbers are f64 here; the YAML writer in qa-core prints whole numbers without ".0".
        assert_eq!(serde_json::to_value(&tc).unwrap()["custom"]["team"], "payments");
    }

    #[test]
    fn generated_types_round_trip_camel_case() {
        let json = serde_json::json!({
            "sessionId": "s1", "type": "down", "x": 10.5, "y": 20.0,
            "button": "left", "clickCount": 1, "modifiers": 8
        });
        let p: InputMouseParams = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(p.session_id, "s1");
        assert_eq!(serde_json::to_value(&p).unwrap(), json);
    }
}
