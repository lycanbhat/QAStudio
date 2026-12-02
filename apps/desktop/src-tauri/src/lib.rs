//! QA Studio desktop shell: wires qa-core to the UI.

mod commands;
mod dto;
mod manage_cmds;
#[cfg(target_os = "macos")]
mod menu;
mod preview;
mod webserver;
mod workspace;

use std::path::PathBuf;
use std::process::{Child, ExitCode, Stdio};
use std::sync::Arc;
use std::time::Duration;

use qa_core::{CoreEvent, Sidecar, SidecarConfig, SidecarStatus};
use qa_protocol::{
    BrowserDisconnectedParams, LoadState, LogLevel, LogParams, NetworkEventParams, PageClosedParams,
    PageConsoleParams, PageCrashedParams, PageErrorParams, PageLoadStateParams, PageNavigatedParams,
    RecorderStepParams, StepHighlightParams,
};
use tauri::{AppHandle, Manager, RunEvent};
use tauri_specta::{Event, collect_commands, collect_events};
use tokio::sync::mpsc;

use crate::dto::{
    BoxRect, BrowserInstallEvent, LoadPhase, LogLevelKind, NetworkItemEvent, PageConsoleEvent,
    PageErrorEvent, PlanNotificationEvent, PreviewClosedEvent, PreviewLoadEvent, PreviewNavigatedEvent,
    PreviewOpenedEvent, RecorderStepEvent, RunProgressEvent, SidecarLogEvent, SidecarStatusEvent,
    StepHighlightEvent,
};
use crate::preview::Preview;

pub struct AppState {
    pub sidecar: Sidecar,
    pub preview: Arc<Preview>,
    pub workspace: Arc<workspace::Workspace>,
    pub manual: tokio::sync::Mutex<Option<manage_cmds::ActiveManual>>,
    pub demo_server: tokio::sync::Mutex<Option<Child>>,
}

pub fn is_demo_url(url: &str) -> bool {
    let trimmed = url.trim().trim_end_matches('/');
    trimmed == "http://127.0.0.1:4400"
        || trimmed.starts_with("http://127.0.0.1:4400/")
        || trimmed == "http://localhost:4400"
        || trimmed.starts_with("http://localhost:4400/")
}

/// A path inside the bundle's resources. Joined one component at a time, because on
/// Windows the resource dir can be a `\\?\` path in which `/` is not a separator; the
/// prefix is then dropped so Node and other child processes accept the path.
pub fn resource_path(app: &AppHandle, parts: &[&str]) -> Option<PathBuf> {
    let mut p = app.path().resource_dir().ok()?;
    for part in parts {
        p.push(part);
    }
    Some(dunce::simplified(&p).to_path_buf())
}

fn demo_server_entry(app: &AppHandle) -> Option<PathBuf> {
    if let Some(bundled) = resource_path(app, &["demo-app", "server.ts"]).filter(|p| p.is_file()) {
        return Some(bundled);
    }
    let dev = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../demo-app/server.ts"));
    dev.is_file().then_some(dev)
}

async fn demo_port_listening() -> bool {
    matches!(
        tokio::time::timeout(Duration::from_millis(120), tokio::net::TcpStream::connect("127.0.0.1:4400"))
            .await,
        Ok(Ok(_))
    )
}

/// Start the bundled demo site on `127.0.0.1:4400` if nothing is listening there yet.
pub async fn ensure_demo_server(app: &AppHandle, holder: &tokio::sync::Mutex<Option<Child>>) {
    if demo_port_listening().await {
        return;
    }
    let mut guard = holder.lock().await;
    if let Some(child) = guard.as_mut()
        && matches!(child.try_wait(), Ok(None))
    {
        return;
    }
    *guard = None;
    if demo_port_listening().await {
        return;
    }
    let Some(entry) = demo_server_entry(app) else {
        tracing::warn!("demo-app/server.ts not found; cannot auto-start demo server");
        return;
    };
    let node = node_binary(Some(app));
    match qa_core::process::command(&node)
        .arg(&entry)
        .arg("4400")
        // The server exits when this pipe closes, i.e. whenever the app goes away.
        // The pipe's write end lives in the stored `Child` until then.
        .env("QASTUDIO_WATCH_STDIN", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => {
            *guard = Some(child);
            drop(guard);
            for _ in 0..30 {
                if demo_port_listening().await {
                    tracing::info!("started bundled demo server on http://127.0.0.1:4400");
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            tracing::warn!("bundled demo server did not bind 127.0.0.1:4400 within 1.5s");
        }
        Err(e) => tracing::warn!("could not start bundled demo server: {e}"),
    }
}

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,sidecar=info"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).with_writer(std::io::stderr).try_init();
}

pub fn node_binary(app: Option<&AppHandle>) -> PathBuf {
    if let Some(p) = std::env::var_os("QASTUDIO_NODE").filter(|v| !v.is_empty()) {
        return PathBuf::from(p);
    }
    #[cfg(target_os = "windows")]
    let exe = "node.exe";
    #[cfg(not(target_os = "windows"))]
    let exe = "node";
    if let Some(bundled) = app.and_then(|a| resource_path(a, &["runtime", exe])).filter(|p| p.is_file()) {
        return bundled;
    }
    PathBuf::from("node")
}

/// Resolve bundled Node runtime + sidecar entrypoint in packaged builds, or repo dev paths.
fn sidecar_config(app: Option<&AppHandle>) -> SidecarConfig {
    let node = node_binary(app);
    let entry = std::env::var("QASTUDIO_SIDECAR_ENTRY").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| {
        if let Some(app) = app {
            for parts in [&["sidecar", "src", "index.ts"][..], &["sidecar", "index.mjs"][..]] {
                if let Some(p) = resource_path(app, parts).filter(|p| p.is_file()) {
                    return p.to_string_lossy().into_owned();
                }
            }
        }
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../../sidecar/src/index.ts").to_string()
    });
    let mut cfg = SidecarConfig::new(node, entry);
    cfg.client_name = "qa-studio-desktop".into();
    cfg.client_version = env!("CARGO_PKG_VERSION").into();
    cfg
}

fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::sidecar_status,
            commands::sidecar_restart,
            commands::preview_open,
            commands::preview_navigate,
            commands::preview_history,
            commands::preview_set_viewport,
            commands::preview_set_stream_size,
            commands::preview_close,
            commands::preview_mouse,
            commands::preview_key,
            commands::preview_insert_text,
            commands::preview_frame_ack,
            commands::project_open,
            commands::project_open_demo,
            commands::project_create,
            commands::project_settings_save,
            commands::web_server_start,
            commands::web_server_stop,
            commands::web_server_status,
            commands::project_restore,
            commands::project_reload,
            commands::test_get,
            commands::run_start,
            commands::run_stop,
            commands::runs_list,
            commands::run_detail,
            commands::test_save,
            commands::test_create,
            commands::spec_export,
            commands::spec_import,
            commands::locator_suggest,
            commands::locator_inspect,
            commands::locator_count,
            commands::locator_selectors,
            commands::recorder_start,
            commands::recorder_stop,
            manage_cmds::folder_create,
            manage_cmds::folder_rename,
            manage_cmds::folder_delete,
            manage_cmds::folder_reorder,
            manage_cmds::tests_move,
            manage_cmds::test_clone,
            manage_cmds::tests_bulk_update,
            manage_cmds::test_history,
            manage_cmds::test_file_at,
            manage_cmds::sheet_export,
            manage_cmds::sheet_import,
            manage_cmds::manual_start,
            manage_cmds::manual_verdict,
            manage_cmds::manual_execute,
            manage_cmds::manual_finish,
            manage_cmds::manual_attach_file,
            manage_cmds::screenshot_capture,
            manage_cmds::artifact_read,
            manage_cmds::variables_info,
            manage_cmds::variables_save,
            manage_cmds::secret_set,
            manage_cmds::devices_list,
            manage_cmds::run_debug,
            manage_cmds::test_evidence,
            manage_cmds::trace_load,
            manage_cmds::dom_snapshot_read,
            manage_cmds::har_export,
            manage_cmds::preview_set_mocks,
            manage_cmds::project_mocks_get,
            manage_cmds::project_mocks_save,
            manage_cmds::auth_profiles_list,
            manage_cmds::auth_profile_capture,
            manage_cmds::auth_profile_delete,
            manage_cmds::api_send,
            manage_cmds::a11y_scan,
            manage_cmds::perf_measure,
            manage_cmds::perf_lighthouse,
            manage_cmds::responsive_capture,
            manage_cmds::visual_approve,
            manage_cmds::analytics_get,
            manage_cmds::report_export,
            manage_cmds::testdoc_export,
            manage_cmds::doc_template_get,
            manage_cmds::testrail_get,
            manage_cmds::testrail_save,
            manage_cmds::testrail_send_cases,
            manage_cmds::testrail_send_run,
            manage_cmds::doc_template_save,
            manage_cmds::integrations_get,
            manage_cmds::plans_save,
            manage_cmds::notifications_save,
            manage_cmds::tracker_save,
            manage_cmds::plan_run,
            manage_cmds::bug_draft_build,
            manage_cmds::bug_report_submit,
            manage_cmds::bugs_list,
            manage_cmds::browsers_check,
            manage_cmds::browsers_install,
        ])
        .events(collect_events![
            SidecarStatusEvent,
            SidecarLogEvent,
            PreviewNavigatedEvent,
            PreviewLoadEvent,
            PreviewClosedEvent,
            PreviewOpenedEvent,
            StepHighlightEvent,
            RunProgressEvent,
            PlanNotificationEvent,
            BrowserInstallEvent,
            webserver::WebServerEvent,
            RecorderStepEvent,
            PageConsoleEvent,
            PageErrorEvent,
            NetworkItemEvent
        ])
}

/// Write `src/ipc/bindings.ts`. Runs on debug startup and via the `export_bindings` test.
pub fn export_bindings() -> Result<(), String> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/ipc/bindings.ts");
    specta_builder()
        .export(
            specta_typescript::Typescript::default().header(
                "// GENERATED by tauri-specta (apps/desktop/src-tauri). Do not edit.\n// @ts-nocheck",
            ),
            path,
        )
        .map_err(|e| e.to_string())
}

fn parse<T: serde::de::DeserializeOwned>(method: &str, params: serde_json::Value) -> Option<T> {
    serde_json::from_value(params).map_err(|e| tracing::warn!("bad {method} params: {e}")).ok()
}

async fn closed(app: &AppHandle, reason: &str) {
    let _ = PreviewClosedEvent { reason: reason.to_string() }.emit(app);
}

/// Translate core events into typed UI events.
async fn forward_events(app: AppHandle, mut rx: mpsc::UnboundedReceiver<CoreEvent>, preview: Arc<Preview>) {
    while let Some(ev) = rx.recv().await {
        match ev {
            CoreEvent::Status(s) => {
                let alive = matches!(s.status, SidecarStatus::Ready | SidecarStatus::Degraded);
                let _ = SidecarStatusEvent::from(s).emit(&app);
                if !alive && preview.forget(None, None).await {
                    closed(&app, "The automation engine restarted").await;
                }
            }
            CoreEvent::Notification(n) => match n.method.as_str() {
                "page.navigated" => {
                    if let Some(p) = parse::<PageNavigatedParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                    {
                        let _ = PreviewNavigatedEvent {
                            session_id: p.session_id,
                            url: p.url,
                            title: p.title,
                            can_go_back: p.can_go_back,
                            can_go_forward: p.can_go_forward,
                        }
                        .emit(&app);
                    }
                }
                "page.loadState" => {
                    if let Some(p) = parse::<PageLoadStateParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                    {
                        let phase = match p.state {
                            LoadState::Loading => LoadPhase::Loading,
                            LoadState::Domcontentloaded => LoadPhase::Domcontentloaded,
                            LoadState::Load => LoadPhase::Load,
                        };
                        let _ = PreviewLoadEvent { session_id: p.session_id, phase }.emit(&app);
                    }
                }
                "page.crashed" => {
                    if let Some(p) = parse::<PageCrashedParams>(&n.method, n.params)
                        && preview.forget(None, Some(&p.session_id)).await
                    {
                        closed(&app, "The page crashed").await;
                    }
                }
                "page.closed" => {
                    if let Some(p) = parse::<PageClosedParams>(&n.method, n.params)
                        && preview.forget(None, Some(&p.session_id)).await
                    {
                        closed(&app, "The page was closed").await;
                    }
                }
                "page.console" => {
                    if let Some(p) = parse::<PageConsoleParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                    {
                        let _ = PageConsoleEvent {
                            session_id: p.session_id,
                            level: p.entry.level,
                            text: p.entry.text,
                            url: p.entry.url,
                            line: p.entry.line.and_then(|v| u32::try_from(v).ok()),
                            column: p.entry.column.and_then(|v| u32::try_from(v).ok()),
                            timestamp: p.entry.timestamp,
                        }
                        .emit(&app);
                    }
                }
                "page.error" => {
                    if let Some(p) = parse::<PageErrorParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                    {
                        let _ = PageErrorEvent {
                            session_id: p.session_id,
                            name: p.entry.name,
                            message: p.entry.message,
                            stack: p.entry.stack,
                            timestamp: p.entry.timestamp,
                        }
                        .emit(&app);
                    }
                }
                "network.event" => {
                    if let Some(p) = parse::<NetworkEventParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                    {
                        let e = p.entry;
                        let _ = NetworkItemEvent {
                            session_id: p.session_id,
                            request_id: e.request_id,
                            phase: qa_core::model::wire_name(&e.phase),
                            method: e.method,
                            url: e.url,
                            resource_type: e.resource_type,
                            status: e.status.and_then(|v| i32::try_from(v).ok()),
                            status_text: e.status_text,
                            request_headers: e.request_headers.into_iter().collect(),
                            response_headers: e.response_headers.into_iter().collect(),
                            post_data: e.post_data,
                            response_body: e.response_body,
                            response_body_truncated: e.response_body_truncated.unwrap_or(false),
                            mime_type: e.mime_type,
                            duration_ms: e.duration_ms,
                            size_bytes: e.size_bytes.map(|v| {
                                #[allow(clippy::cast_precision_loss)]
                                {
                                    v as f64
                                }
                            }),
                            error_text: e.error_text,
                            mocked: e.mocked.unwrap_or(false),
                            timestamp: e.timestamp,
                        }
                        .emit(&app);
                    }
                }
                "browser.disconnected" => {
                    if let Some(p) = parse::<BrowserDisconnectedParams>(&n.method, n.params)
                        && preview.forget(Some(&p.browser_id), None).await
                    {
                        closed(&app, "The browser closed").await;
                    }
                }
                "step.highlight" => {
                    if let Some(p) = parse::<StepHighlightParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                    {
                        let _ = StepHighlightEvent {
                            session_id: p.session_id,
                            step_index: u32::try_from(p.step_index).unwrap_or(u32::MAX),
                            action: qa_core::model::wire_name(&p.action),
                            rect: BoxRect {
                                x: p.box_.x,
                                y: p.box_.y,
                                width: p.box_.width,
                                height: p.box_.height,
                            },
                        }
                        .emit(&app);
                    }
                }
                "recorder.step" => {
                    if let Some(p) = parse::<RecorderStepParams>(&n.method, n.params)
                        && preview.is_session(&p.session_id)
                        && let Ok(step_json) = serde_json::to_string(&p.step)
                    {
                        let _ = RecorderStepEvent {
                            session_id: p.session_id,
                            step_json,
                            replace_count: u32::try_from(p.replace_count).unwrap_or(0),
                        }
                        .emit(&app);
                    }
                }
                "log" => {
                    if let Some(p) = parse::<LogParams>(&n.method, n.params) {
                        let _ = SidecarLogEvent {
                            level: match p.level {
                                LogLevel::Debug => LogLevelKind::Debug,
                                LogLevel::Info => LogLevelKind::Info,
                                LogLevel::Warn => LogLevelKind::Warn,
                                LogLevel::Error => LogLevelKind::Error,
                            },
                            message: p.message,
                            timestamp: p.timestamp,
                            source: p.source,
                        }
                        .emit(&app);
                    }
                }
                other => tracing::debug!("unhandled sidecar notification {other}"),
            },
        }
    }
}

/// Commands that bypass tauri-specta (raw binary channel payloads).
fn raw_handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![commands::preview_subscribe, manage_cmds::attachment_upload]
}

pub fn run() -> ExitCode {
    init_tracing();
    let builder = specta_builder();
    #[cfg(debug_assertions)]
    if let Err(e) = export_bindings() {
        tracing::warn!("could not export TS bindings: {e}");
    }

    let specta_handler = builder.invoke_handler();
    let raw_handler = raw_handler();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(move |invoke| {
            if invoke.message.command() == "preview_subscribe" {
                raw_handler(invoke)
            } else {
                specta_handler(invoke)
            }
        })
        .setup(move |app| {
            builder.mount_events(app);
            #[cfg(target_os = "macos")]
            menu::install(app.handle())?;
            let (tx, rx) = mpsc::unbounded_channel();
            let runtime = tauri::async_runtime::handle();
            let sidecar = Sidecar::start(sidecar_config(Some(app.handle())), tx, runtime.inner());
            let preview = Arc::new(Preview::new(sidecar.clone()));
            tauri::async_runtime::spawn(forward_events(app.handle().clone(), rx, preview.clone()));
            let workspace =
                Arc::new(workspace::Workspace::new(app.handle().clone(), sidecar.clone(), preview.clone()));
            let sched_ws = workspace.clone();
            tauri::async_runtime::spawn(async move {
                let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
                loop {
                    tick.tick().await;
                    sched_ws.scheduler_tick().await;
                }
            });
            app.manage(AppState {
                sidecar,
                preview,
                workspace,
                manual: tokio::sync::Mutex::new(None),
                demo_server: tokio::sync::Mutex::new(None),
            });
            Ok(())
        })
        .build(tauri::generate_context!());

    let app = match app {
        Ok(app) => app,
        Err(e) => {
            tracing::error!("failed to start QA Studio: {e}");
            return ExitCode::FAILURE;
        }
    };
    app.run(|handle, event| {
        if let RunEvent::Exit = event
            && let Some(state) = handle.try_state::<AppState>()
        {
            state.workspace.web.stop_blocking();
            if let Some(mut child) = state.demo_server.blocking_lock().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            tauri::async_runtime::block_on(state.sidecar.shutdown());
        }
    });
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    /// `cargo test -p qa-studio export_bindings` regenerates src/ipc/bindings.ts.
    #[test]
    fn export_bindings() {
        super::export_bindings().unwrap();
    }

    #[test]
    fn recognizes_demo_urls() {
        assert!(super::is_demo_url("http://127.0.0.1:4400"));
        assert!(super::is_demo_url("http://127.0.0.1:4400/login.html"));
        assert!(super::is_demo_url("http://localhost:4400/"));
        assert!(!super::is_demo_url("http://127.0.0.1:3000"));
        assert!(!super::is_demo_url("https://example.com"));
    }
}
