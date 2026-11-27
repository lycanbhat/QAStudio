//! Tauri commands. Thin wrappers; logic lives in `preview` and `qa-core`.

use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::AppState;
use crate::dto::{
    CmdResult, HistoryAction, KeyInput, MouseInput, OpenRequest, PreviewInfo, SidecarStatusEvent,
    ViewportSize,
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
