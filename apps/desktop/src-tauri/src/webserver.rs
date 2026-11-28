//! Starts the app under test from the project's `webServer` command (like Playwright's
//! `webServer`): runs it through the user's shell in the project folder, streams its
//! output to the UI, waits until the URL accepts connections, and stops the whole
//! process tree again.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Child;
use tokio::sync::Mutex;

const LOG_LINES: usize = 2000;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WebServerState {
    Stopped,
    Starting,
    /// Started by QA Studio and answering.
    Running,
    /// Something else (e.g. your own terminal) is already serving the URL.
    External,
    Failed,
}

/// Output lines and state changes of the project's web server.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct WebServerEvent {
    pub state: WebServerState,
    pub line: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WebServerStatus {
    pub state: WebServerState,
    pub url: Option<String>,
    pub log: Vec<String>,
}

/// What to start, resolved from the manifest.
#[derive(Debug, Clone)]
pub struct WebServerSpec {
    pub command: String,
    pub cwd: PathBuf,
    pub url: String,
    pub timeout: Duration,
    pub env: Vec<(String, String)>,
}

impl WebServerSpec {
    pub fn from_manifest(root: &Path, m: &qa_protocol::ProjectManifest) -> Result<Option<Self>, String> {
        let Some(ws) = &m.web_server else { return Ok(None) };
        let url = ws
            .url
            .clone()
            .or_else(|| m.base_url.clone())
            .filter(|u| !u.trim().is_empty())
            .ok_or("Set the app's URL (baseUrl) so QA Studio knows when the server is up".to_string())?;
        let cwd = match ws.cwd.as_deref().filter(|c| !c.is_empty()) {
            Some(c) => root.join(c),
            None => root.to_path_buf(),
        };
        Ok(Some(Self {
            command: ws.command.clone(),
            cwd,
            url,
            timeout: ws.timeout_ms.map_or(DEFAULT_TIMEOUT, |ms| Duration::from_millis(ms.max(1000) as u64)),
            env: ws.env.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        }))
    }
}

struct Running {
    child: Child,
    url: String,
}

type Emit = Arc<dyn Fn(WebServerEvent) + Send + Sync>;

pub struct WebServerManager {
    emit: Emit,
    running: Mutex<Option<Running>>,
    state: Arc<StdMutex<(WebServerState, Option<String>)>>,
    log: Arc<StdMutex<VecDeque<String>>>,
}

fn lock<T>(m: &StdMutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl WebServerManager {
    pub fn new(app: AppHandle) -> Self {
        Self::with_emitter(Arc::new(move |e: WebServerEvent| {
            let _ = e.emit(&app);
        }))
    }

    pub fn with_emitter(emit: Emit) -> Self {
        Self {
            emit,
            running: Mutex::new(None),
            state: Arc::new(StdMutex::new((WebServerState::Stopped, None))),
            log: Arc::new(StdMutex::new(VecDeque::new())),
        }
    }

    pub fn status(&self) -> WebServerStatus {
        let (state, url) = lock(&self.state).clone();
        WebServerStatus { state, url, log: lock(&self.log).iter().cloned().collect() }
    }

    fn set_state(&self, state: WebServerState, url: Option<String>) {
        *lock(&self.state) = (state, url);
        (self.emit)(WebServerEvent { state, line: None });
    }

    fn push_line(emit: &Emit, log: &StdMutex<VecDeque<String>>, state: WebServerState, line: String) {
        {
            let mut l = lock(log);
            if l.len() >= LOG_LINES {
                l.pop_front();
            }
            l.push_back(line.clone());
        }
        emit(WebServerEvent { state, line: Some(line) });
    }

    fn note(&self, line: String) {
        let state = lock(&self.state).0;
        Self::push_line(&self.emit, &self.log, state, line);
    }

    /// Make sure the app answers at its URL: reuse a server that is already up
    /// (ours or one started in a terminal), otherwise start the command and wait.
    pub async fn ensure(&self, spec: &WebServerSpec) -> Result<(), String> {
        let mut guard = self.running.lock().await;
        if let Some(r) = guard.as_mut() {
            if matches!(r.child.try_wait(), Ok(None)) && r.url == spec.url {
                drop(guard);
                return self.wait_ready(spec, None).await;
            }
            // Exited, or a different project's server: replace it.
            if let Some(old) = guard.take() {
                stop_tree(old.child).await;
            }
        }
        if reachable(&spec.url).await {
            self.set_state(WebServerState::External, Some(spec.url.clone()));
            return Ok(());
        }
        if !spec.cwd.is_dir() {
            let msg = format!("Working directory not found: {}", spec.cwd.display());
            self.set_state(WebServerState::Failed, Some(spec.url.clone()));
            self.note(msg.clone());
            return Err(msg);
        }
        lock(&self.log).clear();
        self.set_state(WebServerState::Starting, Some(spec.url.clone()));
        self.note(format!("$ {}    (in {})", spec.command, spec.cwd.display()));
        let mut child = match shell_command(&spec.command)
            .current_dir(&spec.cwd)
            .envs(spec.env.iter().cloned())
            // Keep dev servers from opening a browser tab or colouring output.
            .env("BROWSER", "none")
            .env("FORCE_COLOR", "0")
            .env("NO_COLOR", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                let msg = format!("Could not start the command: {e}");
                self.set_state(WebServerState::Failed, Some(spec.url.clone()));
                self.note(msg.clone());
                return Err(msg);
            }
        };
        if let Some(out) = child.stdout.take() {
            self.pipe(out);
        }
        if let Some(err) = child.stderr.take() {
            self.pipe(err);
        }
        *guard = Some(Running { child, url: spec.url.clone() });
        drop(guard);
        self.wait_ready(spec, Some(Instant::now())).await
    }

    fn pipe(&self, stream: impl AsyncRead + Unpin + Send + 'static) {
        let emit = self.emit.clone();
        let log = self.log.clone();
        let state = self.state.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let current = lock(&state).0;
                Self::push_line(&emit, &log, current, strip_ansi(&line));
            }
        });
    }

    async fn wait_ready(&self, spec: &WebServerSpec, started: Option<Instant>) -> Result<(), String> {
        let deadline = Instant::now() + spec.timeout;
        loop {
            if reachable(&spec.url).await {
                if let Some(t) = started {
                    self.note(format!("Ready at {} after {:.1}s", spec.url, t.elapsed().as_secs_f32()));
                }
                self.set_state(WebServerState::Running, Some(spec.url.clone()));
                return Ok(());
            }
            {
                let mut guard = self.running.lock().await;
                let exited = match guard.as_mut() {
                    Some(r) => r.child.try_wait().ok().flatten(),
                    None => return Err("The web server was stopped".into()),
                };
                if let Some(status) = exited {
                    guard.take();
                    let msg = format!("The command exited ({status}) before {} answered", spec.url);
                    self.note(msg.clone());
                    self.set_state(WebServerState::Failed, Some(spec.url.clone()));
                    return Err(msg);
                }
            }
            if Instant::now() >= deadline {
                let msg = format!(
                    "{} did not answer within {}s; check the Server tab output",
                    spec.url,
                    spec.timeout.as_secs()
                );
                self.note(msg.clone());
                self.set_state(WebServerState::Failed, Some(spec.url.clone()));
                return Err(msg);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }

    pub async fn stop(&self) {
        let taken = self.running.lock().await.take();
        if let Some(r) = taken {
            self.note("Stopping…".into());
            stop_tree(r.child).await;
            self.note("Stopped".into());
        }
        self.set_state(WebServerState::Stopped, None);
    }

    /// For app exit: stop without async callers.
    pub fn stop_blocking(&self) {
        if let Some(r) = self.running.blocking_lock().take() {
            tauri::async_runtime::block_on(stop_tree(r.child));
        }
    }
}

/// The command through the user's shell, so `npm`, `pnpm`, nvm and friends are on PATH
/// even when the app was started from the Dock or Start menu.
fn shell_command(command: &str) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut c = qa_core::process::async_command("cmd");
        c.args(["/D", "/S", "/C"]).raw_arg(format!("\"{command}\""));
        c
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
        let mut c = qa_core::process::async_command(&shell);
        // -i loads ~/.zshrc / ~/.bashrc (where nvm usually lives), -l the login profile.
        let flags = if shell.ends_with("/sh") { "-lc" } else { "-ilc" };
        c.arg(flags).arg(command);
        // Own process group, so stopping also stops the dev server the shell started.
        c.process_group(0);
        c
    }
}

async fn stop_tree(mut child: Child) {
    let Some(pid) = child.id() else { return };
    #[cfg(windows)]
    {
        let _ = qa_core::process::async_command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
    }
    #[cfg(not(windows))]
    {
        let group = format!("-{pid}");
        let _ = qa_core::process::async_command("kill").args(["-TERM", "--", &group]).status().await;
        if tokio::time::timeout(Duration::from_secs(3), child.wait()).await.is_err() {
            let _ = qa_core::process::async_command("kill").args(["-KILL", "--", &group]).status().await;
        }
    }
    let _ = child.kill().await;
}

/// Host and port of an http(s) URL (`localhost:3000`, `[::1]:8080`, default ports).
fn host_port(url: &str) -> Option<(String, u16)> {
    let (scheme, rest) = url.trim().split_once("://").unwrap_or(("http", url.trim()));
    let authority = rest.split(['/', '?', '#']).next()?.rsplit('@').next()?;
    let default = if scheme.eq_ignore_ascii_case("https") { 443 } else { 80 };
    if let Some(v6) = authority.strip_prefix('[') {
        let (host, after) = v6.split_once(']')?;
        let port = after.strip_prefix(':').map_or(Some(default), |p| p.parse().ok())?;
        return Some((host.to_string(), port));
    }
    match authority.rsplit_once(':') {
        Some((h, p)) => Some((h.to_string(), p.parse().ok()?)),
        None if !authority.is_empty() => Some((authority.to_string(), default)),
        None => None,
    }
}

/// Whether something accepts TCP connections at the URL's host and port.
pub async fn reachable(url: &str) -> bool {
    let Some((host, port)) = host_port(url) else { return false };
    matches!(
        tokio::time::timeout(
            Duration::from_millis(500),
            tokio::net::TcpStream::connect((host.as_str(), port))
        )
        .await,
        Ok(Ok(_))
    )
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else if c != '\r' {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_host_and_port() {
        assert_eq!(host_port("http://localhost:3000/app"), Some(("localhost".into(), 3000)));
        assert_eq!(host_port("https://example.com"), Some(("example.com".into(), 443)));
        assert_eq!(host_port("http://[::1]:5173/"), Some(("::1".into(), 5173)));
        assert_eq!(host_port("127.0.0.1:8080"), Some(("127.0.0.1".into(), 8080)));
        assert_eq!(host_port("http://user:pw@host:81"), Some(("host".into(), 81)));
        assert_eq!(host_port("http://"), None);
    }

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    fn spec(command: &str, port: u16, timeout: Duration) -> WebServerSpec {
        WebServerSpec {
            command: command.into(),
            cwd: std::env::temp_dir(),
            url: format!("http://127.0.0.1:{port}"),
            timeout,
            env: vec![("QAS_TEST_PORT".into(), port.to_string())],
        }
    }

    fn manager() -> (WebServerManager, Arc<StdMutex<Vec<WebServerEvent>>>) {
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let sink = seen.clone();
        (WebServerManager::with_emitter(Arc::new(move |e| lock(&sink).push(e))), seen)
    }

    // A tiny server like `npm run dev`: a shell that starts node, which prints and listens.
    const SERVER: &str = "echo starting && node -e \"const p=+process.env.QAS_TEST_PORT; \
        require('http').createServer((q,r)=>r.end('ok')).listen(p,'127.0.0.1',()=>console.log('listening on '+p))\"";

    #[tokio::test]
    async fn starts_streams_output_and_stops_the_whole_tree() {
        if std::process::Command::new("node").arg("-v").output().is_err() {
            return;
        }
        let (m, seen) = manager();
        let port = free_port();
        let s = spec(SERVER, port, Duration::from_secs(20));
        m.ensure(&s).await.unwrap();
        assert_eq!(m.status().state, WebServerState::Running);
        // Output arrives asynchronously.
        for _ in 0..50 {
            if m.status().log.iter().any(|l| l.contains("listening on")) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let log = m.status().log;
        assert!(log.iter().any(|l| l == "starting"), "{log:?}");
        assert!(log.iter().any(|l| l == &format!("listening on {port}")), "{log:?}");
        assert!(lock(&seen).iter().any(|e| e.state == WebServerState::Running && e.line.is_none()));

        // A second ensure reuses the running server.
        m.ensure(&s).await.unwrap();

        m.stop().await;
        assert_eq!(m.status().state, WebServerState::Stopped);
        // node (a grandchild of the app) must be gone too, not just the shell.
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!reachable(&s.url).await, "server still answering after stop");
    }

    #[tokio::test]
    async fn reports_a_command_that_exits_and_reuses_an_external_server() {
        let (m, _) = manager();
        let port = free_port();
        let err = m.ensure(&spec("echo boom && exit 3", port, Duration::from_secs(20))).await.unwrap_err();
        assert!(err.contains("exited"), "{err}");
        assert_eq!(m.status().state, WebServerState::Failed);
        assert!(m.status().log.iter().any(|l| l == "boom"));

        // Something else already serves the URL: use it, start nothing.
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        m.ensure(&spec("exit 1", port, Duration::from_secs(5))).await.unwrap();
        assert_eq!(m.status().state, WebServerState::External);
        drop(listener);
    }

    #[test]
    fn strips_colours() {
        assert_eq!(
            strip_ansi("\u{1b}[32m  ➜  \u{1b}[1mLocal\u{1b}[22m:\u{1b}[39m http://x\r"),
            "  ➜  Local: http://x"
        );
    }
}
