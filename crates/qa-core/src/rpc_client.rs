//! JSON-RPC client over the sidecar WebSocket.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use qa_protocol::frame::decode_header;
use qa_protocol::rpc::{Incoming, OutgoingNotification, OutgoingRequest, RpcErrorObject, parse_incoming};
use qa_protocol::{Notification, Request};
use serde_json::Value;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

use crate::error::CoreError;
use crate::frames::Frame;

pub const TOKEN_HEADER: &str = "x-qastudio-token";

type Reply = Result<Value, RpcErrorObject>;
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A notification received from the sidecar, still untyped (dispatch by `method`).
#[derive(Debug, Clone)]
pub struct IncomingNotification {
    pub method: String,
    pub params: Value,
}

pub type NotificationHandler = Arc<dyn Fn(IncomingNotification) + Send + Sync>;

/// Cheap-to-clone handle to one live connection.
#[derive(Clone)]
pub struct RpcClient {
    out: mpsc::UnboundedSender<Message>,
    pending: Pending,
    next_id: Arc<AtomicU64>,
    closed: watch::Receiver<bool>,
    default_timeout: Duration,
}

impl std::fmt::Debug for RpcClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RpcClient").field("closed", &*self.closed.borrow()).finish()
    }
}

impl RpcClient {
    /// Connect to `ws://127.0.0.1:{port}` with the auth token.
    ///
    /// Notifications go to `on_notification`; frames replace the value in `frames`.
    pub async fn connect(
        port: u16,
        token: &str,
        on_notification: NotificationHandler,
        frames: Arc<watch::Sender<Option<Arc<Frame>>>>,
        default_timeout: Duration,
    ) -> Result<Self, CoreError> {
        let mut req = format!("ws://127.0.0.1:{port}").into_client_request()?;
        let value = HeaderValue::from_str(token).map_err(|e| CoreError::Protocol(e.to_string()))?;
        req.headers_mut().insert(TOKEN_HEADER, value);
        let (ws, _) = tokio_tungstenite::connect_async(req).await?;
        let (mut sink, mut stream) = ws.split();

        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let (closed_tx, closed_rx) = watch::channel(false);

        tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                if sink.send(msg).await.is_err() {
                    break;
                }
            }
            let _ = sink.close().await;
        });

        let pending_r = pending.clone();
        tokio::spawn(async move {
            while let Some(msg) = stream.next().await {
                match msg {
                    Ok(Message::Text(text)) => match parse_incoming(text.as_str()) {
                        Ok(Incoming::Response { id, outcome }) => {
                            if let Some(tx) = lock(&pending_r).remove(&id) {
                                let _ = tx.send(outcome);
                            }
                        }
                        Ok(Incoming::Notification { method, params }) => {
                            on_notification(IncomingNotification { method, params });
                        }
                        Err(e) => tracing::warn!("bad message from sidecar: {e}"),
                    },
                    Ok(Message::Binary(data)) => match decode_header(&data) {
                        Ok((header, _)) => {
                            frames.send_replace(Some(Arc::new(Frame { header, data: data.to_vec() })));
                        }
                        Err(e) => tracing::warn!("bad frame from sidecar: {e}"),
                    },
                    Ok(Message::Close(_)) | Err(_) => break,
                    Ok(_) => {}
                }
            }
            // Fail every in-flight request: dropping the senders yields Disconnected.
            lock(&pending_r).clear();
            let _ = closed_tx.send(true);
        });

        Ok(Self {
            out: out_tx,
            pending,
            next_id: Arc::new(AtomicU64::new(1)),
            closed: closed_rx,
            default_timeout,
        })
    }

    /// Typed request with the default timeout.
    pub async fn call<R: Request>(&self, params: &R) -> Result<R::Result, CoreError> {
        self.call_with_timeout(params, self.default_timeout).await
    }

    pub async fn call_with_timeout<R: Request>(
        &self,
        params: &R,
        timeout: Duration,
    ) -> Result<R::Result, CoreError> {
        let value = self.call_raw(R::METHOD, params, timeout).await?;
        Ok(serde_json::from_value(value)?)
    }

    async fn call_raw<P: serde::Serialize>(
        &self,
        method: &str,
        params: &P,
        timeout: Duration,
    ) -> Result<Value, CoreError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let text = serde_json::to_string(&OutgoingRequest { jsonrpc: "2.0", id, method, params })?;
        let (tx, rx) = oneshot::channel();
        lock(&self.pending).insert(id, tx);
        if self.out.send(Message::text(text)).is_err() {
            lock(&self.pending).remove(&id);
            return Err(CoreError::Disconnected);
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(Ok(v))) => Ok(v),
            Ok(Ok(Err(e))) => Err(CoreError::Rpc(e)),
            Ok(Err(_)) => Err(CoreError::Disconnected),
            Err(_) => {
                lock(&self.pending).remove(&id);
                Err(CoreError::Timeout { method: method.to_string(), ms: timeout.as_millis() })
            }
        }
    }

    /// Fire-and-forget notification.
    pub fn notify<N: Notification>(&self, params: &N) -> Result<(), CoreError> {
        let text =
            serde_json::to_string(&OutgoingNotification { jsonrpc: "2.0", method: N::METHOD, params })?;
        self.out.send(Message::text(text)).map_err(|_| CoreError::Disconnected)
    }

    pub fn is_closed(&self) -> bool {
        *self.closed.borrow()
    }

    /// Resolves when the connection closes.
    pub async fn closed(&self) {
        let mut rx = self.closed.clone();
        let _ = rx.wait_for(|c| *c).await;
    }
}
