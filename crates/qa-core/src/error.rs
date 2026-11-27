use qa_protocol::rpc::RpcErrorObject;

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("sidecar is not running ({0})")]
    SidecarUnavailable(String),
    #[error("connection to sidecar lost")]
    Disconnected,
    #[error("request {method} timed out after {ms} ms")]
    Timeout { method: String, ms: u128 },
    #[error(transparent)]
    Rpc(#[from] RpcErrorObject),
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("failed to spawn sidecar: {0}")]
    Spawn(#[source] std::io::Error),
    #[error("websocket error: {0}")]
    WebSocket(#[from] tokio_tungstenite::tungstenite::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Store(#[from] crate::store::StoreError),
    #[error(transparent)]
    Project(#[from] crate::project::ProjectError),
}

impl CoreError {
    /// JSON-RPC error code if this is an error returned by the sidecar.
    pub fn rpc_code(&self) -> Option<i64> {
        match self {
            CoreError::Rpc(e) => Some(e.code),
            _ => None,
        }
    }
}
