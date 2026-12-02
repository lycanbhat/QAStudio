//! Commands for test management, manual runs, screenshots and spreadsheets.

use std::path::{Path, PathBuf};

use qa_core::manage::{BulkPatch, Revision};
use qa_core::manual::{ExecContext, ManualSession, Verdict};
use qa_core::store::{Status, StepRecord};
use tauri::State;

use crate::AppState;
use crate::dto::{CmdResult, CommandError, PreviewBrowser, ProjectInfo, SheetImportSummary, ViewportSize};

fn err(e: impl std::fmt::Display) -> CommandError {
    CommandError::msg(e.to_string())
}

// ---------------------------------------------------------------- folders & tests

#[tauri::command]
#[specta::specta]
pub async fn folder_create(
    state: State<'_, AppState>,
    parent: Vec<String>,
    name: String,
) -> CmdResult<ProjectInfo> {
    Ok(state.workspace.with_project(|p| p.create_folder(&parent, name.trim())).await?.1)
}

#[tauri::command]
#[specta::specta]
pub async fn folder_rename(
    state: State<'_, AppState>,
    folders: Vec<String>,
    name: String,
) -> CmdResult<ProjectInfo> {
    Ok(state.workspace.with_project(|p| p.rename_folder(&folders, name.trim())).await?.1)
}

#[tauri::command]
#[specta::specta]
pub async fn folder_delete(state: State<'_, AppState>, folders: Vec<String>) -> CmdResult<ProjectInfo> {
    Ok(state.workspace.with_project(|p| p.delete_folder(&folders)).await?.1)
}

#[tauri::command]
#[specta::specta]
pub async fn folder_reorder(
    state: State<'_, AppState>,
    folders: Vec<String>,
    order: Vec<String>,
) -> CmdResult<ProjectInfo> {
    Ok(state.workspace.with_project(|p| p.reorder(&folders, order)).await?.1)
}

#[tauri::command]
#[specta::specta]
pub async fn tests_move(
    state: State<'_, AppState>,
    ids: Vec<String>,
    folders: Vec<String>,
) -> CmdResult<ProjectInfo> {
    Ok(state.workspace.with_project(|p| p.move_tests(&ids, &folders)).await?.1)
}

#[tauri::command]
#[specta::specta]
pub async fn test_clone(state: State<'_, AppState>, id: String) -> CmdResult<String> {
    let user = qa_core::runner::current_user();
    Ok(state.workspace.with_project(|p| p.clone_test(&id, &user)).await?.0)
}

#[tauri::command]
#[specta::specta]
pub async fn tests_bulk_update(
    state: State<'_, AppState>,
    ids: Vec<String>,
    patch: BulkPatch,
) -> CmdResult<ProjectInfo> {
    let user = qa_core::runner::current_user();
    Ok(state.workspace.with_project(|p| p.bulk_update(&ids, &patch, &user)).await?.1)
}

#[tauri::command]
#[specta::specta]
pub async fn test_history(state: State<'_, AppState>, id: String) -> CmdResult<Vec<Revision>> {
    Ok(state.workspace.with_project(|p| p.history(&id)).await?.0)
}

#[tauri::command]
#[specta::specta]
pub async fn test_file_at(state: State<'_, AppState>, id: String, revision: String) -> CmdResult<String> {
    Ok(state.workspace.with_project(|p| p.file_at(&id, &revision)).await?.0)
}

#[tauri::command]
#[specta::specta]
pub async fn sheet_export(state: State<'_, AppState>, ids: Vec<String>, path: String) -> CmdResult<()> {
    state
        .workspace
        .with_project(|p| {
            let tests = ids.iter().map(|id| p.load_test(id)).collect::<Result<Vec<_>, _>>()?;
            qa_core::sheets::export(Path::new(&path), &tests, &p.manifest.custom_fields)
        })
        .await?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn sheet_import(
    state: State<'_, AppState>,
    path: String,
    folders: Vec<String>,
) -> CmdResult<SheetImportSummary> {
    let user = qa_core::runner::current_user();
    let (report, project) = state
        .workspace
        .with_project(|p| {
            let (items, mut warnings) = qa_core::sheets::import(Path::new(&path), &p.manifest.custom_fields)?;
            let mut report = p.apply_sheet(items, &folders, &user)?;
            warnings.append(&mut report.warnings);
            report.warnings = warnings;
            Ok(report)
        })
        .await?;
    Ok(SheetImportSummary { report, project })
}

// ---------------------------------------------------------------- manual runs

pub struct ActiveManual {
    pub session: ManualSession,
    pub case: qa_protocol::TestCase,
    pub records: Vec<StepRecord>,
    pub environment: Option<String>,
}

fn upsert(records: &mut Vec<StepRecord>, r: StepRecord) {
    records.retain(|x| x.step_index != r.step_index);
    records.push(r);
}

#[tauri::command]
#[specta::specta]
pub async fn manual_start(
    state: State<'_, AppState>,
    test_id: String,
    browser: PreviewBrowser,
    viewport: ViewportSize,
    environment: Option<String>,
) -> CmdResult<ManualSession> {
    let user = qa_core::runner::current_user();
    let active = state
        .workspace
        .project_and_store(async |p, store| {
            let (entry, case) = p.load_test(&test_id).map_err(err)?;
            let session = ManualSession::start(
                p,
                store,
                &entry,
                &case,
                browser.into(),
                (viewport.width, viewport.height),
                &user,
            )
            .await
            .map_err(err)?;
            Ok(ActiveManual { session, case, records: vec![], environment: environment.clone() })
        })
        .await?;
    let info = active.session.clone();
    *state.manual.lock().await = Some(active);
    Ok(info)
}

#[tauri::command]
#[specta::specta]
pub async fn manual_verdict(
    state: State<'_, AppState>,
    step_index: u32,
    verdict: Verdict,
) -> CmdResult<StepRecord> {
    let mut guard = state.manual.lock().await;
    let m = guard.as_mut().ok_or_else(|| CommandError::msg("No manual run in progress"))?;
    let step =
        m.case.steps.get(step_index as usize).cloned().ok_or_else(|| CommandError::msg("No such step"))?;
    let rec = state
        .workspace
        .project_and_store(async |_, store| {
            m.session.record(store, &step, step_index, verdict).await.map_err(err)
        })
        .await?;
    upsert(&mut m.records, rec.clone());
    Ok(rec)
}

/// Execute an automated step of the manual run in the previewed page.
#[tauri::command]
#[specta::specta]
pub async fn manual_execute(state: State<'_, AppState>, step_index: u32) -> CmdResult<StepRecord> {
    let session_id = state.workspace.preview_session()?;
    let mut guard = state.manual.lock().await;
    let m = guard.as_mut().ok_or_else(|| CommandError::msg("No manual run in progress"))?;
    let step =
        m.case.steps.get(step_index as usize).cloned().ok_or_else(|| CommandError::msg("No such step"))?;
    let sidecar = state.sidecar.clone();
    let workspace = state.workspace.clone();
    let env = m.environment.clone();
    let rec = state
        .workspace
        .project_and_store(async |p, store| {
            let (vars, env_base) = workspace.build_vars(p, env.as_deref())?;
            let ctx = ExecContext {
                vars,
                base_url: env_base.or_else(|| p.manifest.base_url.clone()),
                default_timeout_ms: p.manifest.defaults.as_ref().and_then(|d| d.timeout_ms).unwrap_or(10_000),
            };
            m.session.execute(store, &sidecar, &session_id, &step, step_index, &ctx).await.map_err(err)
        })
        .await?;
    upsert(&mut m.records, rec.clone());
    Ok(rec)
}

/// Finish (or abandon) the manual run. Returns the final status.
#[tauri::command]
#[specta::specta]
pub async fn manual_finish(state: State<'_, AppState>, abandon: bool) -> CmdResult<Status> {
    let Some(m) = state.manual.lock().await.take() else {
        return Err(CommandError::msg("No manual run in progress"));
    };
    state
        .workspace
        .project_and_store(async |_, store| m.session.finish(store, &m.records, abandon).await.map_err(err))
        .await
}

/// Attach an existing image file to the current manual run (copied into its artifacts).
#[tauri::command]
#[specta::specta]
pub async fn manual_attach_file(
    state: State<'_, AppState>,
    step_index: Option<u32>,
    source: String,
) -> CmdResult<String> {
    let guard = state.manual.lock().await;
    let m = guard.as_ref().ok_or_else(|| CommandError::msg("No manual run in progress"))?;
    let src = PathBuf::from(&source);
    let name =
        src.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "attachment".into());
    let dir = PathBuf::from(&m.session.artifact_dir);
    std::fs::create_dir_all(&dir).map_err(err)?;
    let dest = dir.join(format!("{}-{name}", qa_core::store::now_ms()));
    std::fs::copy(&src, &dest).map_err(err)?;
    let dest_s = dest.to_string_lossy().to_string();
    state
        .workspace
        .project_and_store(async |_, store| m.session.attach(store, step_index, &dest_s).await.map_err(err))
        .await?;
    Ok(dest_s)
}

// ---------------------------------------------------------------- screenshots

/// Screenshot of the previewed page into the project's artifacts. Returns its path.
#[tauri::command]
#[specta::specta]
pub async fn screenshot_capture(state: State<'_, AppState>, full_page: bool) -> CmdResult<String> {
    let session_id = state.workspace.preview_session()?;
    let dir = state.workspace.with_project(|p| Ok(p.artifacts_dir().join("screenshots"))).await?.0;
    let path = dir.join(format!("shot-{}.png", qa_core::store::now_ms()));
    let r = state
        .sidecar
        .call(&qa_protocol::PageScreenshotParams {
            session_id,
            path: path.to_string_lossy().to_string(),
            full_page: Some(full_page),
        })
        .await?;
    Ok(r.path)
}

/// Save an annotated PNG (raw request body). Header `x-step-index` attaches it to that
/// step of the current manual run; without a manual run it goes to artifacts/screenshots.
#[tauri::command]
pub async fn attachment_upload(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> CmdResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::msg("expected raw PNG bytes"));
    };
    if !bytes.starts_with(b"\x89PNG") {
        return Err(CommandError::msg("not a PNG image"));
    }
    let step_index: Option<u32> =
        request.headers().get("x-step-index").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok());
    let guard = state.manual.lock().await;
    let dir = match guard.as_ref() {
        Some(m) => PathBuf::from(&m.session.artifact_dir),
        None => state.workspace.with_project(|p| Ok(p.artifacts_dir().join("screenshots"))).await?.0,
    };
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(format!("annotated-{}.png", qa_core::store::now_ms()));
    std::fs::write(&path, bytes).map_err(err)?;
    let path_s = path.to_string_lossy().to_string();
    if let Some(m) = guard.as_ref() {
        state
            .workspace
            .project_and_store(async |_, store| {
                m.session.attach(store, step_index, &path_s).await.map_err(err)
            })
            .await?;
    }
    Ok(path_s)
}

/// Read an image from the project's `.qastudio/` folder as base64 (for the annotator;
/// a data URL keeps the canvas exportable). Paths outside that folder are refused.
#[tauri::command]
#[specta::specta]
pub async fn artifact_read(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    use base64::Engine;
    let data_dir = state.workspace.with_project(|p| Ok(p.data_dir())).await?.0;
    let canon = std::fs::canonicalize(&path).map_err(err)?;
    let root = std::fs::canonicalize(&data_dir).map_err(err)?;
    if !canon.starts_with(&root) {
        return Err(CommandError::msg("Only files in the project's .qastudio folder can be read"));
    }
    let bytes = std::fs::read(&canon).map_err(err)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

// ---------------------------------------------------------------- variables & environments

#[tauri::command]
#[specta::specta]
pub async fn variables_info(state: State<'_, AppState>) -> CmdResult<crate::dto::VariablesInfo> {
    state.workspace.variables_info().await
}

#[tauri::command]
#[specta::specta]
pub async fn variables_save(
    state: State<'_, AppState>,
    global: std::collections::BTreeMap<String, String>,
    project: std::collections::BTreeMap<String, String>,
    environments: Vec<crate::dto::EnvironmentInput>,
) -> CmdResult<crate::dto::VariablesInfo> {
    state.workspace.save_global_vars(&global)?;
    state.workspace.save_environments(project, environments).await?;
    state.workspace.variables_info().await
}

/// Store (or with `value: null`, delete) a secret in the OS keychain.
#[tauri::command]
#[specta::specta]
pub async fn secret_set(
    state: State<'_, AppState>,
    environment: String,
    name: String,
    value: Option<String>,
) -> CmdResult<()> {
    state.workspace.set_secret(&environment, &name, value.as_deref()).await
}

#[tauri::command]
#[specta::specta]
pub async fn devices_list(state: State<'_, AppState>) -> CmdResult<Vec<crate::dto::DeviceInfoDto>> {
    let r = state.sidecar.call(&qa_protocol::SystemDevicesParams {}).await?;
    let mut out: Vec<_> = r
        .devices
        .into_iter()
        .filter(|d| !d.name.ends_with(" landscape"))
        .map(|d| crate::dto::DeviceInfoDto {
            name: d.name,
            width: u32::try_from(d.width.get()).unwrap_or(u32::MAX),
            height: u32::try_from(d.height.get()).unwrap_or(u32::MAX),
            device_scale_factor: d.device_scale_factor,
            is_mobile: d.is_mobile,
            browser: qa_core::model::wire_name(&d.browser),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[tauri::command]
#[specta::specta]
pub fn run_debug(state: State<'_, AppState>, command: qa_core::runner::DebugCommand) {
    state.workspace.debug(command);
}

// ---------------------------------------------------------------- evidence, mocks & auth

#[tauri::command]
#[specta::specta]
pub async fn test_evidence(
    state: State<'_, AppState>,
    test_result_id: String,
) -> CmdResult<qa_core::store::TestEvidence> {
    let store = state.workspace.store().await?;
    store.test_evidence(&test_result_id).await.map_err(err)
}

#[tauri::command]
#[specta::specta]
pub async fn trace_load(state: State<'_, AppState>, path: String) -> CmdResult<qa_core::trace::TraceData> {
    let canon = state.workspace.check_data_path(&path).await?;
    tokio::task::spawn_blocking(move || qa_core::trace::parse_trace_zip(&canon))
        .await
        .map_err(err)?
        .map_err(err)
}

#[tauri::command]
#[specta::specta]
pub async fn dom_snapshot_read(state: State<'_, AppState>, path: String) -> CmdResult<String> {
    let canon = state.workspace.check_data_path(&path).await?;
    std::fs::read_to_string(&canon).map_err(err)
}

#[tauri::command]
#[specta::specta]
pub async fn har_export(
    entries: Vec<qa_core::store::NetworkRecord>,
    browser: String,
    path: String,
) -> CmdResult<()> {
    let json = qa_core::har::to_har_json(&entries, &browser, None);
    std::fs::write(Path::new(&path), json).map_err(err)
}

#[tauri::command]
#[specta::specta]
pub async fn preview_set_mocks(
    state: State<'_, AppState>,
    mocks: Vec<crate::dto::MockRuleDto>,
) -> CmdResult<()> {
    let proto = mocks.iter().map(crate::dto::MockRuleDto::to_protocol).collect();
    state.preview.set_mocks(proto).await
}

#[tauri::command]
#[specta::specta]
pub async fn project_mocks_get(state: State<'_, AppState>) -> CmdResult<Vec<crate::dto::MockRuleDto>> {
    state.workspace.project_mocks_get().await
}

#[tauri::command]
#[specta::specta]
pub async fn project_mocks_save(
    state: State<'_, AppState>,
    mocks: Vec<crate::dto::MockRuleDto>,
) -> CmdResult<Vec<crate::dto::MockRuleDto>> {
    state.workspace.project_mocks_save(mocks).await
}

#[tauri::command]
#[specta::specta]
pub async fn auth_profiles_list(state: State<'_, AppState>) -> CmdResult<Vec<String>> {
    state.workspace.auth_profiles_list().await
}

#[tauri::command]
#[specta::specta]
pub async fn auth_profile_capture(state: State<'_, AppState>, name: String) -> CmdResult<Vec<String>> {
    state.workspace.auth_profile_capture(&name).await
}

#[tauri::command]
#[specta::specta]
pub async fn auth_profile_delete(state: State<'_, AppState>, name: String) -> CmdResult<Vec<String>> {
    state.workspace.auth_profile_delete(&name).await
}

#[tauri::command]
#[specta::specta]
pub async fn api_send(
    state: State<'_, AppState>,
    req: crate::dto::ApiRequestDto,
) -> CmdResult<crate::dto::ApiResponseDto> {
    let session_id = if req.use_preview_cookies { state.preview.current() } else { None };
    let base_url = state.workspace.project_base_url().await;
    let r = state
        .sidecar
        .call_with_timeout(
            &qa_protocol::ApiRequestParams {
                session_id,
                url: req.url.clone(),
                base_url,
                request: req.to_protocol(),
                timeout_ms: Some(20_000),
            },
            std::time::Duration::from_secs(25),
        )
        .await?;
    Ok(r.into())
}

#[tauri::command]
#[specta::specta]
pub async fn a11y_scan(
    state: State<'_, AppState>,
    selector: Option<String>,
) -> CmdResult<crate::dto::A11yResultDto> {
    let session_id = state.workspace.preview_session()?;
    let r = state
        .sidecar
        .call_with_timeout(
            &qa_protocol::A11yScanParams { session_id, selector },
            std::time::Duration::from_secs(30),
        )
        .await?;
    Ok(r.into())
}

#[tauri::command]
#[specta::specta]
pub async fn perf_measure(state: State<'_, AppState>) -> CmdResult<crate::dto::PerfMetricsDto> {
    let session_id = state.workspace.preview_session()?;
    let r = state
        .sidecar
        .call_with_timeout(&qa_protocol::PerfMeasureParams { session_id }, std::time::Duration::from_secs(20))
        .await?;
    Ok(r.into())
}

#[tauri::command]
#[specta::specta]
pub async fn perf_lighthouse(
    state: State<'_, AppState>,
    url: String,
) -> CmdResult<crate::dto::LighthouseResultDto> {
    let r = state
        .sidecar
        .call_with_timeout(&qa_protocol::PerfLighthouseParams { url }, std::time::Duration::from_secs(90))
        .await?;
    Ok(r.into())
}

#[tauri::command]
#[specta::specta]
pub async fn responsive_capture(
    state: State<'_, AppState>,
    viewports: Vec<crate::dto::ResponsiveViewportDto>,
    full_page: bool,
) -> CmdResult<Vec<crate::dto::ResponsiveShotDto>> {
    let session_id = state.workspace.preview_session()?;
    let proto_vps = viewports
        .into_iter()
        .map(|v| qa_protocol::ResponsiveViewport {
            name: v.name,
            width: std::num::NonZeroU64::new(u64::from(v.width.max(1))).unwrap_or(std::num::NonZeroU64::MIN),
            height: std::num::NonZeroU64::new(u64::from(v.height.max(1)))
                .unwrap_or(std::num::NonZeroU64::MIN),
        })
        .collect();
    let r = state
        .sidecar
        .call_with_timeout(
            &qa_protocol::ResponsiveCaptureParams {
                session_id,
                viewports: proto_vps,
                full_page: Some(full_page),
            },
            std::time::Duration::from_secs(60),
        )
        .await?;
    Ok(r.shots
        .into_iter()
        .map(|s| crate::dto::ResponsiveShotDto {
            name: s.name,
            width: u32::try_from(s.width.get()).unwrap_or(0),
            height: u32::try_from(s.height.get()).unwrap_or(0),
            data_url: s.data_url,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn visual_approve(
    state: State<'_, AppState>,
    actual_path: String,
    baseline_path: String,
) -> CmdResult<String> {
    state.workspace.approve_visual_baseline(&actual_path, &baseline_path).await
}

#[tauri::command]
#[specta::specta]
pub async fn analytics_get(
    state: State<'_, AppState>,
    limit_runs: Option<u32>,
) -> CmdResult<qa_core::store::AnalyticsReport> {
    state.workspace.analytics_get(limit_runs).await
}

#[tauri::command]
#[specta::specta]
pub async fn report_export(
    state: State<'_, AppState>,
    run_id: String,
    format: String,
    path: String,
) -> CmdResult<()> {
    state.workspace.report_export(&run_id, &format, &path).await
}

/// Export a test case document. `source`: "none", "latest" or "run:<id>";
/// `format`: "docx", "pdf", "xlsx" or "html".
#[tauri::command]
#[specta::specta]
pub async fn testdoc_export(
    state: State<'_, AppState>,
    ids: Vec<String>,
    source: String,
    format: String,
    path: String,
    zip_screenshots: bool,
) -> CmdResult<crate::dto::TestDocSummary> {
    state.workspace.testdoc_export(ids, &source, &format, &path, zip_screenshots).await
}

#[tauri::command]
#[specta::specta]
pub async fn testrail_get(state: State<'_, AppState>) -> CmdResult<Option<crate::dto::TestRailDto>> {
    state.workspace.testrail_get().await
}

#[tauri::command]
#[specta::specta]
pub async fn testrail_save(
    state: State<'_, AppState>,
    input: crate::dto::TestRailDto,
) -> CmdResult<Option<crate::dto::TestRailDto>> {
    state.workspace.testrail_save(input).await
}

/// Create or update TestRail test cases for these tests.
#[tauri::command]
#[specta::specta]
pub async fn testrail_send_cases(
    state: State<'_, AppState>,
    ids: Vec<String>,
) -> CmdResult<crate::dto::TestRailCasesSent> {
    state.workspace.testrail_send_cases(ids).await
}

/// Send a run's results to a new TestRail run.
#[tauri::command]
#[specta::specta]
pub async fn testrail_send_run(
    state: State<'_, AppState>,
    run_id: String,
) -> CmdResult<qa_core::testrail::SentRun> {
    state.workspace.testrail_send_run(&run_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn doc_template_get(state: State<'_, AppState>) -> CmdResult<String> {
    state.workspace.doc_template_get().await
}

#[tauri::command]
#[specta::specta]
pub async fn doc_template_save(state: State<'_, AppState>, json: String) -> CmdResult<()> {
    state.workspace.doc_template_save(&json).await
}

#[tauri::command]
#[specta::specta]
pub async fn integrations_get(state: State<'_, AppState>) -> CmdResult<crate::dto::ProjectIntegrationsDto> {
    state.workspace.integrations_get().await
}

#[tauri::command]
#[specta::specta]
pub async fn plans_save(
    state: State<'_, AppState>,
    plans: Vec<crate::dto::TestPlanDto>,
) -> CmdResult<crate::dto::ProjectIntegrationsDto> {
    state.workspace.plans_save(plans).await
}

#[tauri::command]
#[specta::specta]
pub async fn notifications_save(
    state: State<'_, AppState>,
    cfg: crate::dto::NotifyConfigDto,
) -> CmdResult<crate::dto::ProjectIntegrationsDto> {
    state.workspace.notifications_save(cfg).await
}

#[tauri::command]
#[specta::specta]
pub async fn tracker_save(
    state: State<'_, AppState>,
    input: crate::dto::IssueTrackerInput,
) -> CmdResult<crate::dto::ProjectIntegrationsDto> {
    state.workspace.tracker_save(input).await
}

#[tauri::command]
#[specta::specta]
pub async fn plan_run(state: State<'_, AppState>, plan_id: String) -> CmdResult<String> {
    state.workspace.run_plan(&plan_id, "ui", true).await
}

#[tauri::command]
#[specta::specta]
pub async fn bug_draft_build(
    state: State<'_, AppState>,
    run_id: String,
    test_result_id: String,
    step_index: u32,
) -> CmdResult<crate::dto::BugDraftDto> {
    state.workspace.bug_draft_build(&run_id, &test_result_id, step_index).await
}

#[tauri::command]
#[specta::specta]
pub async fn bug_report_submit(
    state: State<'_, AppState>,
    run_id: String,
    test_result_id: String,
    step_index: u32,
    draft: crate::dto::BugDraftDto,
) -> CmdResult<qa_core::store::LinkedBugRecord> {
    state.workspace.bug_report_submit(&run_id, &test_result_id, step_index, draft).await
}

#[tauri::command]
#[specta::specta]
pub async fn bugs_list(
    state: State<'_, AppState>,
    run_id: Option<String>,
) -> CmdResult<Vec<qa_core::store::LinkedBugRecord>> {
    state.workspace.bugs_list(run_id.as_deref()).await
}

#[tauri::command]
#[specta::specta]
pub fn browsers_check(state: State<'_, AppState>) -> Vec<crate::dto::BrowserStatusDto> {
    state.workspace.browsers_check()
}

#[tauri::command]
#[specta::specta]
pub async fn browsers_install(state: State<'_, AppState>, browser: String) -> CmdResult<()> {
    state.workspace.browsers_install(&browser).await
}
