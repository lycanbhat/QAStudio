//! Tauri commands. Thin wrappers; logic lives in `preview` and `qa-core`.

use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use qa_core::store::{RunDetail, RunSummary};

use crate::AppState;
use crate::dto::{
    CmdResult, CommandError, HistoryAction, KeyInput, MouseInput, OpenRequest, PreviewInfo, ProjectInfo,
    RunStartRequest, SidecarStatusEvent, TestDetail, ViewportSize,
};

#[tauri::command]
#[specta::specta]
pub fn sidecar_status(state: State<'_, AppState>) -> SidecarStatusEvent {
    state.sidecar.status().into()
}

#[tauri::command]
#[specta::specta]
pub fn sidecar_restart(state: State<'_, AppState>) {
    state.sidecar.restart();
}

#[tauri::command]
#[specta::specta]
pub async fn preview_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    req: OpenRequest,
) -> CmdResult<PreviewInfo> {
    if crate::is_demo_url(&req.url) {
        crate::ensure_demo_server(&app, &state.demo_server).await;
    }
    let auth = match req.auth_profile.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(name) => state.workspace.auth_profile_path(name).await?,
        None => None,
    };
    state.preview.open(req, auth).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_navigate(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> CmdResult<()> {
    if crate::is_demo_url(&url) {
        crate::ensure_demo_server(&app, &state.demo_server).await;
    }
    state.preview.navigate(url).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_history(state: State<'_, AppState>, action: HistoryAction) -> CmdResult<()> {
    state.preview.history(action).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_set_viewport(state: State<'_, AppState>, size: ViewportSize) -> CmdResult<()> {
    state.preview.set_viewport(size).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_set_stream_size(state: State<'_, AppState>, width: u32, height: u32) -> CmdResult<()> {
    state.preview.set_stream_size(width, height).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_close(state: State<'_, AppState>) -> CmdResult<()> {
    state.preview.close().await
}

#[tauri::command]
#[specta::specta]
pub fn preview_mouse(state: State<'_, AppState>, input: MouseInput) -> CmdResult<()> {
    state.preview.mouse(input)
}

#[tauri::command]
#[specta::specta]
pub fn preview_key(state: State<'_, AppState>, input: KeyInput) -> CmdResult<()> {
    state.preview.key(input)
}

#[tauri::command]
#[specta::specta]
pub fn preview_insert_text(state: State<'_, AppState>, text: String) -> CmdResult<()> {
    state.preview.insert_text(text)
}

#[tauri::command]
#[specta::specta]
pub fn preview_frame_ack(state: State<'_, AppState>) {
    state.preview.ack();
}

/// Raw-bytes frame stream. Registered outside tauri-specta (its channel payload is
/// raw binary); the TS side is hand-written in `src/ipc/frames.ts`.
#[tauri::command]
pub fn preview_subscribe(state: State<'_, AppState>, channel: Channel<InvokeResponseBody>) {
    state.preview.subscribe(channel);
}

// ---------------------------------------------------------------- projects & runs

#[tauri::command]
#[specta::specta]
pub async fn project_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> CmdResult<ProjectInfo> {
    let info = state.workspace.open(std::path::PathBuf::from(path)).await?;
    if info.base_url.as_deref().is_some_and(crate::is_demo_url) {
        crate::ensure_demo_server(&app, &state.demo_server).await;
    }
    Ok(info)
}

/// Open the sample project that ships with QA Studio.
#[tauri::command]
#[specta::specta]
pub async fn project_open_demo(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<ProjectInfo> {
    crate::ensure_demo_server(&app, &state.demo_server).await;
    let path = crate::workspace::demo_project_copy(&app).map_err(CommandError::msg)?;
    state.workspace.open(path).await
}

/// Re-open the last project, if it still exists.
#[tauri::command]
#[specta::specta]
pub async fn project_restore(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<Option<ProjectInfo>> {
    let restored = state.workspace.restore().await;
    if restored.as_ref().and_then(|i| i.base_url.as_deref()).is_some_and(crate::is_demo_url) {
        crate::ensure_demo_server(&app, &state.demo_server).await;
    }
    Ok(restored)
}

#[tauri::command]
#[specta::specta]
pub async fn project_reload(state: State<'_, AppState>) -> CmdResult<ProjectInfo> {
    state.workspace.reload().await
}

#[tauri::command]
#[specta::specta]
pub async fn test_get(state: State<'_, AppState>, id: String) -> CmdResult<TestDetail> {
    state.workspace.test_detail(&id).await
}

#[tauri::command]
#[specta::specta]
pub async fn run_start(state: State<'_, AppState>, req: RunStartRequest) -> CmdResult<String> {
    state.workspace.start_run(req).await
}

#[tauri::command]
#[specta::specta]
pub fn run_stop(state: State<'_, AppState>) {
    state.workspace.stop_run();
}

#[tauri::command]
#[specta::specta]
pub async fn runs_list(state: State<'_, AppState>, limit: u32) -> CmdResult<Vec<RunSummary>> {
    let store = state.workspace.store().await?;
    store.list_runs(limit).await.map_err(|e| CommandError::msg(e.to_string()))
}

#[tauri::command]
#[specta::specta]
pub async fn run_detail(state: State<'_, AppState>, run_id: String) -> CmdResult<RunDetail> {
    let store = state.workspace.store().await?;
    store.run_detail(&run_id).await.map_err(|e| CommandError::msg(e.to_string()))
}

// ---------------------------------------------------------------- authoring

#[tauri::command]
#[specta::specta]
pub async fn test_save(
    state: State<'_, AppState>,
    id: String,
    document_json: String,
    revision: Option<String>,
) -> CmdResult<TestDetail> {
    state.workspace.save_test(&id, &document_json, revision.as_deref()).await
}

#[tauri::command]
#[specta::specta]
pub async fn test_create(
    state: State<'_, AppState>,
    folders: Vec<String>,
    title: String,
) -> CmdResult<qa_core::project::TestEntry> {
    state.workspace.create_test(folders, &title).await
}

#[tauri::command]
#[specta::specta]
pub async fn spec_export(
    state: State<'_, AppState>,
    test_ids: Vec<String>,
    path: String,
    format: Option<String>,
) -> CmdResult<()> {
    state.workspace.export_spec(&test_ids, std::path::Path::new(&path), format.as_deref()).await
}

#[tauri::command]
#[specta::specta]
pub async fn spec_import(
    state: State<'_, AppState>,
    path: String,
    folders: Vec<String>,
) -> CmdResult<crate::dto::ImportSummary> {
    state.workspace.import_spec(std::path::Path::new(&path), folders).await
}

fn json<T: serde::Serialize>(v: &T) -> CmdResult<String> {
    serde_json::to_string(v).map_err(|e| CommandError::msg(e.to_string()))
}

/// Ranked locator suggestions for the element at a page point (JSON: `{ element?, suggestions }`).
#[tauri::command]
#[specta::specta]
pub async fn locator_suggest(state: State<'_, AppState>, x: f64, y: f64) -> CmdResult<String> {
    let session_id = state.workspace.preview_session()?;
    json(&state.workspace.sidecar().call(&qa_protocol::LocatorSuggestParams { session_id, x, y }).await?)
}

/// Hover probe for the picker (JSON: `{ element?, best? }`).
#[tauri::command]
#[specta::specta]
pub async fn locator_inspect(state: State<'_, AppState>, x: f64, y: f64) -> CmdResult<String> {
    let session_id = state.workspace.preview_session()?;
    json(&state.workspace.sidecar().call(&qa_protocol::LocatorInspectParams { session_id, x, y }).await?)
}

/// Live count + boxes for a locator given as JSON (returns `{ count, boxes }` as JSON).
#[tauri::command]
#[specta::specta]
pub async fn locator_count(
    state: State<'_, AppState>,
    locator_json: String,
    frame: Option<Vec<String>>,
) -> CmdResult<String> {
    let session_id = state.workspace.preview_session()?;
    let locator: qa_protocol::Locator = serde_json::from_str(&locator_json)
        .map_err(|e| CommandError::msg(format!("Invalid locator: {e}")))?;
    let frame = frame.unwrap_or_default();
    json(
        &state
            .workspace
            .sidecar()
            .call(&qa_protocol::LocatorCountParams { session_id, locator, frame })
            .await?,
    )
}

/// Unique CSS and XPath of the element a locator matches in the preview (JSON).
#[tauri::command]
#[specta::specta]
pub async fn locator_selectors(
    state: State<'_, AppState>,
    locator_json: String,
    frame: Option<Vec<String>>,
) -> CmdResult<String> {
    let session_id = state.workspace.preview_session()?;
    let locator: qa_protocol::Locator = serde_json::from_str(&locator_json)
        .map_err(|e| CommandError::msg(format!("Invalid locator: {e}")))?;
    let frame = frame.unwrap_or_default();
    json(
        &state
            .workspace
            .sidecar()
            .call(&qa_protocol::LocatorSelectorsParams { session_id, locator, frame })
            .await?,
    )
}

#[tauri::command]
#[specta::specta]
pub async fn recorder_start(state: State<'_, AppState>, expected_results: bool) -> CmdResult<()> {
    let session_id = state.workspace.preview_session()?;
    state
        .workspace
        .sidecar()
        .call(&qa_protocol::RecorderStartParams { session_id, expected_results: Some(expected_results) })
        .await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn recorder_stop(state: State<'_, AppState>) -> CmdResult<()> {
    if let Ok(session_id) = state.workspace.preview_session() {
        let _ = state.workspace.sidecar().call(&qa_protocol::RecorderStopParams { session_id }).await;
    }
    Ok(())
}

/// Turn a folder into a QA Studio project and open it.
#[tauri::command]
#[specta::specta]
pub async fn project_create(
    state: State<'_, AppState>,
    path: String,
    name: String,
    base_url: Option<String>,
    command: Option<String>,
) -> CmdResult<ProjectInfo> {
    state.workspace.create_project(std::path::PathBuf::from(path), name, base_url, command).await
}

/// Save the project's name, app URL and start command.
#[tauri::command]
#[specta::specta]
pub async fn project_settings_save(
    state: State<'_, AppState>,
    name: String,
    base_url: Option<String>,
    command: Option<String>,
) -> CmdResult<ProjectInfo> {
    state.workspace.save_project_settings(name, base_url, command).await
}

/// Start the app under test (the project's `webServer` command) and wait until it answers.
#[tauri::command]
#[specta::specta]
pub async fn web_server_start(state: State<'_, AppState>) -> CmdResult<crate::webserver::WebServerStatus> {
    let spec = state
        .workspace
        .web_server_spec(None)
        .await?
        .ok_or_else(|| CommandError::msg("Set a start command for this project first"))?;
    state.workspace.web.ensure(&spec).await.map_err(CommandError::msg)?;
    Ok(state.workspace.web.status())
}

#[tauri::command]
#[specta::specta]
pub async fn web_server_stop(state: State<'_, AppState>) -> CmdResult<crate::webserver::WebServerStatus> {
    state.workspace.web.stop().await;
    Ok(state.workspace.web.status())
}

#[tauri::command]
#[specta::specta]
pub fn web_server_status(state: State<'_, AppState>) -> crate::webserver::WebServerStatus {
    state.workspace.web.status()
}
