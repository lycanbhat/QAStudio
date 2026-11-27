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
pub async fn preview_open(state: State<'_, AppState>, req: OpenRequest) -> CmdResult<PreviewInfo> {
    state.preview.open(req).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_navigate(state: State<'_, AppState>, url: String) -> CmdResult<()> {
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
pub async fn project_open(state: State<'_, AppState>, path: String) -> CmdResult<ProjectInfo> {
    state.workspace.open(std::path::PathBuf::from(path)).await
}

/// Open the sample project that ships with QA Studio.
#[tauri::command]
#[specta::specta]
pub async fn project_open_demo(state: State<'_, AppState>) -> CmdResult<ProjectInfo> {
    state.workspace.open(crate::workspace::demo_project_path()).await
}

/// Re-open the last project, if it still exists.
#[tauri::command]
#[specta::specta]
pub async fn project_restore(state: State<'_, AppState>) -> CmdResult<Option<ProjectInfo>> {
    Ok(state.workspace.restore().await)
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
