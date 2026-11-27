//! JSON-RPC 2.0 envelopes.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Serialize)]
pub struct OutgoingRequest<'a, P: Serialize> {
    pub jsonrpc: &'static str,
    pub id: u64,
    pub method: &'a str,
    pub params: &'a P,
}

#[derive(Debug, Serialize)]
pub struct OutgoingNotification<'a, P: Serialize> {
    pub jsonrpc: &'static str,
    pub method: &'a str,
    pub params: &'a P,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, thiserror::Error)]
#[error("rpc error {code}: {message}")]
pub struct RpcErrorObject {
    pub code: i64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, PartialEq)]
pub enum Incoming {
    Response { id: u64, outcome: Result<Value, RpcErrorObject> },
    Notification { method: String, params: Value },
}

#[derive(Debug, thiserror::Error)]
pub enum IncomingError {
    #[error("invalid JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("message is neither a response nor a notification")]
    Unrecognized,
}

#[derive(Deserialize)]
struct Raw {
    #[serde(default)]
    id: Option<Value>,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    params: Option<Value>,
    #[serde(default)]
    result: Option<Value>,
    #[serde(default)]
    error: Option<RpcErrorObject>,
}

/// Classify a text message received from the sidecar.
pub fn parse_incoming(text: &str) -> Result<Incoming, IncomingError> {
    let raw: Raw = serde_json::from_str(text)?;
    match (raw.method, raw.id.as_ref().and_then(Value::as_u64)) {
        (Some(method), None) => {
            Ok(Incoming::Notification { method, params: raw.params.unwrap_or(Value::Null) })
        }
        (None, Some(id)) => {
            let outcome = match raw.error {
                Some(e) => Err(e),
                None => Ok(raw.result.unwrap_or(Value::Null)),
            };
            Ok(Incoming::Response { id, outcome })
        }
        _ => Err(IncomingError::Unrecognized),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_result_error_and_notification() {
        assert_eq!(
            parse_incoming(r#"{"jsonrpc":"2.0","id":3,"result":{"a":1}}"#).unwrap(),
            Incoming::Response { id: 3, outcome: Ok(json!({"a":1})) }
        );
        let err =
            parse_incoming(r#"{"jsonrpc":"2.0","id":4,"error":{"code":-32003,"message":"nope"}}"#).unwrap();
        assert!(matches!(
            err,
            Incoming::Response { id: 4, outcome: Err(RpcErrorObject { code: -32003, .. }) }
        ));
        assert_eq!(
            parse_incoming(r#"{"jsonrpc":"2.0","method":"log","params":{"x":1}}"#).unwrap(),
            Incoming::Notification { method: "log".into(), params: json!({"x":1}) }
        );
        assert!(parse_incoming(r#"{"jsonrpc":"2.0"}"#).is_err());
        assert!(parse_incoming("nope").is_err());
    }

    #[test]
    fn serializes_request() {
        let p = json!({"k": 1});
        let r = OutgoingRequest { jsonrpc: "2.0", id: 9, method: "system.ping", params: &p };
        assert_eq!(
            serde_json::to_value(&r).unwrap(),
            json!({"jsonrpc":"2.0","id":9,"method":"system.ping","params":{"k":1}})
        );
    }
}
