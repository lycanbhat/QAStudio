//! Sidecar supervisor: spawn, handshake, health-check and restart the Node sidecar.
//!
//! Lifecycle: `Starting -> Ready <-> Degraded -> Restarting -> Ready ...`, or
//! `Failed` after too many restarts in a short window (manual `restart()` recovers),
//! and `Stopped` after `shutdown()`.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, Instant};

use qa_protocol::{
    PROTOCOL_VERSION, Request, SystemHelloParams, SystemHelloParamsClient, SystemPingParams,
    SystemShutdownParams, is_compatible,
};
use rand::Rng;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Child;
use tokio::sync::{Notify, mpsc, watch};
use tokio::task::JoinHandle;

use crate::error::CoreError;
use crate::frames::{Frame, FrameReceiver};
use crate::health::{Health, HealthTracker, RestartPolicy, RestartPolicyConfig};
use crate::rpc_client::{IncomingNotification, RpcClient};

#[derive(Debug, Clone)]
pub struct SidecarConfig {
    /// Node executable.
    pub node: PathBuf,
    /// Arguments before the environment-driven config, e.g. the entry script.
    pub args: Vec<String>,
    pub extra_env: Vec<(String, String)>,
    pub client_name: String,
    pub client_version: String,
    pub ready_timeout: Duration,
    pub ping_interval: Duration,
    pub ping_timeout: Duration,
    pub max_missed_pings: u32,
    pub request_timeout: Duration,
    pub restart: RestartPolicyConfig,
}

impl SidecarConfig {
    pub fn new(node: impl Into<PathBuf>, script: impl Into<String>) -> Self {
        Self {
            node: node.into(),
            args: vec![script.into()],
            extra_env: Vec::new(),
            client_name: "qa-core".into(),
            client_version: env!("CARGO_PKG_VERSION").into(),
            ready_timeout: Duration::from_secs(20),
            ping_interval: Duration::from_secs(2),
            ping_timeout: Duration::from_secs(2),
            max_missed_pings: 3,
            request_timeout: Duration::from_secs(60),
            restart: RestartPolicyConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SidecarStatus {
    Starting,
    Ready,
    Degraded,
    Restarting,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusInfo {
    pub status: SidecarStatus,
    pub message: Option<String>,
    pub pid: Option<u32>,
    /// Total restarts since the app started.
    pub restarts: u32,
    pub sidecar_version: Option<String>,
    pub playwright_version: Option<String>,
    pub node_version: Option<String>,
}

#[derive(Debug, Clone)]
pub enum CoreEvent {
    Status(StatusInfo),
    Notification(IncomingNotification),
}

#[derive(Debug, Deserialize)]
struct ReadyLine {
    ready: bool,
    port: u16,
}

enum RunEnd {
    Shutdown,
    ManualRestart,
    Failed(String),
}

struct Inner {
    cfg: SidecarConfig,
    client: RwLock<Option<RpcClient>>,
    status: Mutex<StatusInfo>,
    events: mpsc::UnboundedSender<CoreEvent>,
    frames: Arc<watch::Sender<Option<Arc<Frame>>>>,
    shutdown: watch::Sender<bool>,
    restart: Notify,
    supervisor: Mutex<Option<JoinHandle<()>>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Inner {
    fn update_status(&self, f: impl FnOnce(&mut StatusInfo)) {
        let snapshot = {
            let mut s = lock(&self.status);
            let before = s.clone();
            f(&mut s);
            if *s == before {
                return;
            }
            s.clone()
        };
        let _ = self.events.send(CoreEvent::Status(snapshot));
    }

    fn set_status(&self, status: SidecarStatus, message: Option<String>) {
        self.update_status(|s| {
            s.status = status;
            s.message = message;
        });
    }

    fn set_client(&self, client: Option<RpcClient>) {
        *self.client.write().unwrap_or_else(std::sync::PoisonError::into_inner) = client;
    }

    fn client(&self) -> Result<RpcClient, CoreError> {
        let guard = self.client.read().unwrap_or_else(std::sync::PoisonError::into_inner);
        match guard.as_ref() {
            Some(c) if !c.is_closed() => Ok(c.clone()),
            _ => {
                Err(CoreError::SidecarUnavailable(format!("{:?}", lock(&self.status).status).to_lowercase()))
            }
        }
    }
}

/// Handle to the supervised sidecar. Cheap to clone.
#[derive(Clone)]
pub struct Sidecar {
    inner: Arc<Inner>,
}

impl Sidecar {
    /// Start supervising on `runtime`. Events (status changes, sidecar notifications)
    /// are delivered on `events`.
    pub fn start(
        cfg: SidecarConfig,
        events: mpsc::UnboundedSender<CoreEvent>,
        runtime: &tokio::runtime::Handle,
    ) -> Self {
        let (frames, _) = watch::channel(None);
        let (shutdown, _) = watch::channel(false);
        let inner = Arc::new(Inner {
            cfg,
            client: RwLock::new(None),
            status: Mutex::new(StatusInfo {
                status: SidecarStatus::Starting,
                message: None,
                pid: None,
                restarts: 0,
                sidecar_version: None,
                playwright_version: None,
                node_version: None,
            }),
            events,
            frames: Arc::new(frames),
            shutdown,
            restart: Notify::new(),
            supervisor: Mutex::new(None),
        });
        let handle = runtime.spawn(supervise(inner.clone()));
        *lock(&inner.supervisor) = Some(handle);
        Self { inner }
    }

    pub fn status(&self) -> StatusInfo {
        lock(&self.inner.status).clone()
    }

    /// Latest screencast frame (watch channel: latest wins).
    pub fn frames(&self) -> FrameReceiver {
        self.inner.frames.subscribe()
    }

    pub async fn call<R: Request>(&self, params: &R) -> Result<R::Result, CoreError> {
        self.inner.client()?.call(params).await
    }

    pub async fn call_with_timeout<R: Request>(
        &self,
        params: &R,
        timeout: Duration,
    ) -> Result<R::Result, CoreError> {
        self.inner.client()?.call_with_timeout(params, timeout).await
    }

    pub fn notify<N: qa_protocol::Notification>(&self, params: &N) -> Result<(), CoreError> {
        self.inner.client()?.notify(params)
    }

    /// Kill and restart the sidecar now (also recovers from `Failed`).
    pub fn restart(&self) {
        self.inner.restart.notify_one();
    }

    /// Ask the sidecar to close its browsers and exit, then stop supervising.
    pub async fn shutdown(&self) {
        let _ = self.inner.shutdown.send(true);
        let handle = lock(&self.inner.supervisor).take();
        if let Some(h) = handle
            && tokio::time::timeout(Duration::from_secs(8), h).await.is_err()
        {
            tracing::warn!("sidecar supervisor did not stop in time");
        }
    }
}

async fn supervise(inner: Arc<Inner>) {
    let mut policy = RestartPolicy::new(inner.cfg.restart);
    let mut shutdown = inner.shutdown.subscribe();
    let mut first = true;
    loop {
        if *shutdown.borrow_and_update() {
            break;
        }
        let restarting = !first;
        first = false;
        inner.update_status(|s| {
            s.status = if restarting { SidecarStatus::Restarting } else { SidecarStatus::Starting };
            if restarting {
                s.restarts += 1;
            }
        });

        let end = run_once(&inner, &mut shutdown).await;
        inner.set_client(None);
        // One atomic status update for "the process is gone", so observers never see
        // a stale Ready without a pid.
        inner.update_status(|s| {
            s.pid = None;
            s.status = match &end {
                RunEnd::Shutdown => SidecarStatus::Stopped,
                RunEnd::ManualRestart | RunEnd::Failed(_) => SidecarStatus::Restarting,
            };
            s.message = match &end {
                RunEnd::Failed(reason) => Some(reason.clone()),
                _ => None,
            };
        });
        match end {
            RunEnd::Shutdown => break,
            RunEnd::ManualRestart => {
                tracing::info!("sidecar restart requested");
                policy.reset();
            }
            RunEnd::Failed(reason) => {
                tracing::warn!("sidecar failed: {reason}");
                match policy.on_failure(Instant::now()) {
                    Some(delay) => {
                        tokio::select! {
                            _ = tokio::time::sleep(delay) => {}
                            _ = inner.restart.notified() => policy.reset(),
                            _ = shutdown.changed() => break,
                        }
                    }
                    None => {
                        let msg = format!(
                            "Gave up after {} restarts in {}s. Last error: {reason}",
                            policy.recent_restarts(),
                            inner.cfg.restart.window.as_secs()
                        );
                        inner.set_status(SidecarStatus::Failed, Some(msg));
                        tokio::select! {
                            _ = inner.restart.notified() => policy.reset(),
                            _ = shutdown.changed() => break,
                        }
                    }
                }
            }
        }
    }
    inner.set_status(SidecarStatus::Stopped, None);
}

fn random_token() -> String {
    let bytes: [u8; 32] = rand::rng().random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

type Tail = Arc<Mutex<VecDeque<String>>>;
const TAIL_LINES: usize = 20;

fn with_tail(reason: String, tail: &Tail) -> String {
    let t = lock(tail);
    if t.is_empty() {
        return reason;
    }
    let last: Vec<&str> = t.iter().rev().take(5).rev().map(String::as_str).collect();
    format!("{reason}\n{}", last.join("\n"))
}

async fn kill(child: &mut Child) {
    let _ = child.kill().await;
}

async fn run_once(inner: &Arc<Inner>, shutdown: &mut watch::Receiver<bool>) -> RunEnd {
    let cfg = &inner.cfg;
    let token = random_token();
    let mut cmd = crate::process::async_command(&cfg.node);
    cmd.args(&cfg.args)
        .env("QASTUDIO_TOKEN", &token)
        .envs(cfg.extra_env.iter().cloned())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return RunEnd::Failed(format!("could not start {}: {e}", cfg.node.display())),
    };
    let pid = child.id();
    inner.update_status(|s| s.pid = pid);

    // stderr: sidecar logs. Mirror into our log and keep a tail for error messages.
    let tail: Tail = Arc::new(Mutex::new(VecDeque::with_capacity(TAIL_LINES)));
    if let Some(stderr) = child.stderr.take() {
        let tail = tail.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                tracing::debug!(target: "sidecar", "{line}");
                let mut t = lock(&tail);
                if t.len() == TAIL_LINES {
                    t.pop_front();
                }
                t.push_back(line);
            }
        });
    }

    // stdout: first JSON line is the ready handshake.
    let Some(stdout) = child.stdout.take() else {
        kill(&mut child).await;
        return RunEnd::Failed("sidecar stdout unavailable".into());
    };
    let mut lines = BufReader::new(stdout).lines();
    let ready = tokio::time::timeout(cfg.ready_timeout, async {
        while let Ok(Some(line)) = lines.next_line().await {
            match serde_json::from_str::<ReadyLine>(&line) {
                Ok(r) if r.ready => return Some(r.port),
                _ => tracing::info!(target: "sidecar", "stdout: {line}"),
            }
        }
        None
    })
    .await;
    let port = match ready {
        Ok(Some(port)) => port,
        Ok(None) => {
            kill(&mut child).await;
            return RunEnd::Failed(with_tail("sidecar exited before it was ready".into(), &tail));
        }
        Err(_) => {
            kill(&mut child).await;
            return RunEnd::Failed(with_tail(
                format!("sidecar not ready after {}s", cfg.ready_timeout.as_secs()),
                &tail,
            ));
        }
    };
    tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            tracing::info!(target: "sidecar", "stdout: {line}");
        }
    });

    let events = inner.events.clone();
    let on_notification = Arc::new(move |n: IncomingNotification| {
        let _ = events.send(CoreEvent::Notification(n));
    });
    let client =
        match RpcClient::connect(port, &token, on_notification, inner.frames.clone(), cfg.request_timeout)
            .await
        {
            Ok(c) => c,
            Err(e) => {
                kill(&mut child).await;
                return RunEnd::Failed(format!("could not connect to sidecar: {e}"));
            }
        };
    let hello = SystemHelloParams {
        protocol_version: PROTOCOL_VERSION.into(),
        client: SystemHelloParamsClient {
            name: cfg.client_name.clone(),
            version: cfg.client_version.clone(),
        },
    };
    let info = match client.call_with_timeout(&hello, Duration::from_secs(10)).await {
        Ok(info) if is_compatible(&info.protocol_version) => info,
        Ok(info) => {
            kill(&mut child).await;
            return RunEnd::Failed(format!(
                "sidecar speaks protocol {}, host speaks {PROTOCOL_VERSION}",
                info.protocol_version
            ));
        }
        Err(e) => {
            kill(&mut child).await;
            return RunEnd::Failed(format!("handshake failed: {e}"));
        }
    };

    inner.set_client(Some(client.clone()));
    inner.update_status(|s| {
        s.status = SidecarStatus::Ready;
        s.message = None;
        s.sidecar_version = Some(info.sidecar_version.clone());
        s.playwright_version = Some(info.playwright_version.clone());
        s.node_version = Some(info.node_version.clone());
    });
    tracing::info!(
        "sidecar ready (pid {:?}, port {port}, sidecar {}, playwright {})",
        pid,
        info.sidecar_version,
        info.playwright_version
    );

    // Keep stdin open: the sidecar exits when it closes (i.e. when we die).
    let stdin = child.stdin.take();
    let mut health = HealthTracker::new(cfg.max_missed_pings);
    let mut ticker = tokio::time::interval(cfg.ping_interval);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ticker.tick().await;

    let end = loop {
        tokio::select! {
            status = child.wait() => {
                let why = match status {
                    Ok(s) => format!("sidecar exited ({s})"),
                    Err(e) => format!("sidecar wait failed: {e}"),
                };
                break RunEnd::Failed(with_tail(why, &tail));
            }
            _ = client.closed() => break RunEnd::Failed("connection to sidecar lost".into()),
            _ = inner.restart.notified() => break RunEnd::ManualRestart,
            _ = shutdown.changed() => break RunEnd::Shutdown,
            _ = ticker.tick() => {
                let ok = client.call_with_timeout(&SystemPingParams {}, cfg.ping_timeout).await.is_ok();
                match health.record(ok) {
                    Health::Healthy => inner.set_status(SidecarStatus::Ready, None),
                    Health::Degraded { misses } => inner.set_status(
                        SidecarStatus::Degraded,
                        Some(format!("{misses} health check(s) missed")),
                    ),
                    Health::Dead => break RunEnd::Failed(format!(
                        "sidecar unresponsive ({} missed health checks)", cfg.max_missed_pings
                    )),
                }
            }
        }
    };
    inner.set_client(None);

    if matches!(end, RunEnd::Shutdown) {
        let _ = client.call_with_timeout(&SystemShutdownParams {}, Duration::from_secs(3)).await;
        drop(stdin);
        if tokio::time::timeout(Duration::from_secs(4), child.wait()).await.is_err() {
            kill(&mut child).await;
        }
    } else {
        drop(stdin);
        kill(&mut child).await;
        let _ = child.wait().await;
    }
    end
}
