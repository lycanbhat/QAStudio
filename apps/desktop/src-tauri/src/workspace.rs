//! The open project, its run store, and the active run.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use qa_core::Sidecar;
use qa_core::project::Project;
use qa_core::runner::{BoxFuture, RunHandle, RunRequest, RunTest, SessionProvider};
use qa_core::store::Store;
use qa_protocol::BrowserName;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::{Mutex, mpsc};

use crate::dto::{
    CmdResult, CommandError, PreviewBrowser, PreviewOpenedEvent, ProjectInfo, RunProgressEvent,
    RunStartRequest, TestDetail, ViewportSize,
};
use crate::preview::Preview;

/// Pause after highlighting each target in UI runs, so people can follow along.
const UI_HIGHLIGHT_MS: u64 = 250;

pub struct OpenProject {
    pub project: Project,
    pub store: Store,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedState {
    last_project: Option<PathBuf>,
}

pub struct Workspace {
    app: AppHandle,
    sidecar: Sidecar,
    preview: Arc<Preview>,
    open: Mutex<Option<OpenProject>>,
    run: std::sync::Mutex<Option<RunHandle>>,
}

fn err(e: impl std::fmt::Display) -> CommandError {
    CommandError::msg(e.to_string())
}

impl Workspace {
    pub fn new(app: AppHandle, sidecar: Sidecar, preview: Arc<Preview>) -> Self {
        Self { app, sidecar, preview, open: Mutex::new(None), run: std::sync::Mutex::new(None) }
    }

    fn state_file(&self) -> Option<PathBuf> {
        self.app.path().app_config_dir().ok().map(|d| d.join("state.json"))
    }

    fn save_last_project(&self, root: &Path) {
        let Some(file) = self.state_file() else { return };
        let state = SavedState { last_project: Some(root.to_path_buf()) };
        let write = || -> std::io::Result<()> {
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir)?;
            }
            std::fs::write(&file, serde_json::to_vec_pretty(&state)?)
        };
        if let Err(e) = write() {
            tracing::warn!("could not save app state: {e}");
        }
    }

    fn last_project(&self) -> Option<PathBuf> {
        let text = std::fs::read(self.state_file()?).ok()?;
        serde_json::from_slice::<SavedState>(&text).ok()?.last_project
    }

    fn info(p: &Project) -> ProjectInfo {
        let git = std::process::Command::new("git")
            .arg("-C")
            .arg(&p.root)
            .args(["rev-parse", "--is-inside-work-tree"])
            .output()
            .is_ok_and(|o| o.status.success());
        ProjectInfo {
            root: p.root.to_string_lossy().into(),
            name: p.manifest.name.clone(),
            base_url: p.manifest.base_url.clone(),
            tests: p.tests.clone(),
            folders: p.folders(),
            custom_fields: p
                .manifest
                .custom_fields
                .iter()
                .map(|d| crate::dto::CustomFieldInfo {
                    key: d.key.clone(),
                    label: d.label.clone(),
                    kind: qa_core::model::wire_name(&d.type_),
                    options: d.options.clone(),
                })
                .collect(),
            requirements: p
                .manifest
                .requirements
                .iter()
                .map(|r| crate::dto::RequirementInfo { id: r.id.clone(), title: r.title.clone() })
                .collect(),
            git,
        }
    }

    /// Run `f` on the open project and return the refreshed project info.
    pub async fn with_project<T>(
        &self,
        f: impl FnOnce(&mut Project) -> Result<T, qa_core::project::ProjectError>,
    ) -> CmdResult<(T, ProjectInfo)> {
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        let v = f(&mut open.project).map_err(err)?;
        Ok((v, Self::info(&open.project)))
    }

    /// Project + store for manual runs and other features.
    pub async fn project_and_store<T>(
        &self,
        f: impl AsyncFnOnce(&Project, &Store) -> CmdResult<T>,
    ) -> CmdResult<T> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        f(&open.project, &open.store).await
    }

    pub async fn open(&self, root: PathBuf) -> CmdResult<ProjectInfo> {
        if self.run_active() {
            return Err(CommandError::msg("Stop the current run before switching projects"));
        }
        let project =
            tokio::task::spawn_blocking(move || Project::open(root)).await.map_err(err)?.map_err(err)?;
        let store = Store::open(&project.db_path()).await.map_err(err)?;
        // Let the UI load screenshots from this project's artifacts.
        if let Err(e) = self.app.asset_protocol_scope().allow_directory(project.data_dir(), true) {
            tracing::warn!("asset scope: {e}");
        }
        self.save_last_project(&project.root);
        let info = Self::info(&project);
        if let Some(old) = self.open.lock().await.replace(OpenProject { project, store }) {
            old.store.close().await;
        }
        Ok(info)
    }

    /// Re-open the last project, if any. Errors are not fatal (it may have moved).
    pub async fn restore(&self) -> Option<ProjectInfo> {
        let root = self.last_project()?;
        match self.open(root).await {
            Ok(info) => Some(info),
            Err(e) => {
                tracing::info!("last project not restored: {}", e.message);
                None
            }
        }
    }

    pub async fn reload(&self) -> CmdResult<ProjectInfo> {
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        open.project.rescan();
        Ok(Self::info(&open.project))
    }

    pub async fn test_detail(&self, id: &str) -> CmdResult<TestDetail> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let (entry, case, revision) = open.project.load_test_with_revision(id).map_err(err)?;
        let steps = case
            .steps
            .iter()
            .enumerate()
            .map(|(i, s)| qa_core::runner::RunStepInfo {
                index: u32::try_from(i).unwrap_or(u32::MAX),
                step_id: s.id.clone(),
                action: qa_core::model::wire_name(&s.action),
                label: qa_core::model::step_label(s),
                enabled: s.enabled != Some(false),
            })
            .collect();
        Ok(TestDetail { entry, steps, document_json: serde_json::to_string(&case).map_err(err)?, revision })
    }

    /// Save an edited test. `revision` guards against overwriting edits made on disk.
    pub async fn save_test(
        &self,
        id: &str,
        document_json: &str,
        revision: Option<&str>,
    ) -> CmdResult<TestDetail> {
        let case: qa_protocol::TestCase = serde_json::from_str(document_json)
            .map_err(|e| CommandError::msg(format!("Invalid test: {e}")))?;
        let new_id = case.id.clone();
        {
            let mut guard = self.open.lock().await;
            let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
            open.project.save_test(id, case, revision, &qa_core::runner::current_user()).map_err(err)?;
        }
        self.test_detail(&new_id).await
    }

    pub async fn create_test(
        &self,
        folders: Vec<String>,
        title: &str,
    ) -> CmdResult<qa_core::project::TestEntry> {
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        open.project
            .create_test(&folders, title, Vec::new(), Vec::new(), &qa_core::runner::current_user())
            .map_err(err)
    }

    /// Write a Playwright `.spec.ts` for the given tests.
    pub async fn export_spec(&self, test_ids: &[String], path: &Path) -> CmdResult<()> {
        let (tests, base_url) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut tests = Vec::new();
            for id in test_ids {
                tests.push(open.project.load_test(id).map_err(err)?.1);
            }
            (tests, open.project.manifest.base_url.clone())
        };
        let r = self.sidecar.call(&qa_protocol::SpecExportParams { tests, base_url }).await.map_err(err)?;
        std::fs::write(path, r.code).map_err(err)
    }

    /// Import a `.spec.ts` file: one new test per `test(...)`, under `tests/<folders>/`.
    pub async fn import_spec(
        &self,
        path: &Path,
        folders: Vec<String>,
    ) -> CmdResult<crate::dto::ImportSummary> {
        let source = std::fs::read_to_string(path).map_err(err)?;
        let file_name = path.file_name().map(|n| n.to_string_lossy().to_string());
        let r = self.sidecar.call(&qa_protocol::SpecImportParams { source, file_name }).await.map_err(err)?;
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        let user = qa_core::runner::current_user();
        let mut created = Vec::new();
        for t in r.tests {
            created.push(
                open.project
                    .create_test(&folders, &t.title, t.steps, vec!["imported".into()], &user)
                    .map_err(err)?,
            );
        }
        Ok(crate::dto::ImportSummary { created, warnings: r.warnings })
    }

    /// The previewed session, for the picker and the recorder.
    pub fn preview_session(&self) -> CmdResult<String> {
        self.preview.current().ok_or_else(|| CommandError::msg("Open a page in the preview first"))
    }

    pub fn sidecar(&self) -> &Sidecar {
        &self.sidecar
    }

    pub fn run_active(&self) -> bool {
        self.run
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .is_some_and(|r| !r.is_finished())
    }

    pub async fn start_run(&self, req: RunStartRequest) -> CmdResult<String> {
        if self.run_active() {
            return Err(CommandError::msg("A run is already in progress"));
        }
        if req.test_ids.is_empty() {
            return Err(CommandError::msg("Select at least one test"));
        }
        let (request, store) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut tests = Vec::with_capacity(req.test_ids.len());
            for id in &req.test_ids {
                let (entry, case) = open.project.load_test(id).map_err(err)?;
                if entry.archived {
                    continue; // archived tests never run
                }
                tests.push(RunTest { entry, case });
            }
            if tests.is_empty() {
                return Err(CommandError::msg("All selected tests are archived"));
            }
            let name = req.name.clone().unwrap_or_else(|| match tests.as_slice() {
                [one] => one.case.title.clone(),
                many => format!("{} tests", many.len()),
            });
            let mut r = RunRequest::for_project(&open.project, name, tests);
            r.browser = req.browser.into();
            r.viewport = (req.viewport.width, req.viewport.height);
            r.highlight_ms = UI_HIGHLIGHT_MS;
            (r, open.store.clone())
        };

        let provider = Arc::new(PreviewProvider { app: self.app.clone(), preview: self.preview.clone() });
        let (tx, mut rx) = mpsc::unbounded_channel();
        let handle = qa_core::runner::start_run(self.sidecar.clone(), store, provider, request, tx)
            .await
            .map_err(err)?;
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(ev) = rx.recv().await {
                let _ = RunProgressEvent(ev).emit(&app);
            }
        });
        let run_id = handle.run_id.clone();
        *self.run.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(handle);
        Ok(run_id)
    }

    pub fn stop_run(&self) {
        if let Some(r) = self.run.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref() {
            r.stop();
        }
    }

    pub async fn store(&self) -> CmdResult<Store> {
        let guard = self.open.lock().await;
        Ok(guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?.store.clone())
    }
}

/// Runs tests in the live preview: each test gets a fresh session that is shown on screen.
struct PreviewProvider {
    app: AppHandle,
    preview: Arc<Preview>,
}

fn preview_browser(b: BrowserName) -> Result<PreviewBrowser, qa_core::CoreError> {
    match b {
        BrowserName::Chromium => Ok(PreviewBrowser::Chromium),
        BrowserName::Chrome => Ok(PreviewBrowser::Chrome),
        BrowserName::Msedge => Ok(PreviewBrowser::Msedge),
        other => Err(qa_core::CoreError::Protocol(format!("{other:?} is not supported yet"))),
    }
}

impl SessionProvider for PreviewProvider {
    fn open_session(
        &self,
        browser: BrowserName,
        viewport: (u32, u32),
    ) -> BoxFuture<'_, Result<String, qa_core::CoreError>> {
        Box::pin(async move {
            let kind = preview_browser(browser)?;
            let size = ViewportSize { width: viewport.0, height: viewport.1 };
            let (session_id, browser_version) = self
                .preview
                .open_run_session(kind, size)
                .await
                .map_err(|e| qa_core::CoreError::Protocol(e.message))?;
            let _ = PreviewOpenedEvent { session_id: session_id.clone(), browser_version }.emit(&self.app);
            Ok(session_id)
        })
    }

    /// Keep the session: the final page stays visible until the next test replaces it.
    fn release_session<'a>(&'a self, _session_id: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
}

/// The sample project shipped in the repo (dev builds). Phase 9 bundles it.
pub fn demo_project_source() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../examples/demo-project"))
}

/// A working copy of the sample in the app's data folder, so experimenting never
/// edits the shipped files. An existing copy is reused (it may hold the user's work).
pub fn demo_project_copy(app: &AppHandle) -> Result<PathBuf, String> {
    let dest = app.path().app_data_dir().map_err(|e| e.to_string())?.join("demo-project");
    if dest.join(qa_core::project::MANIFEST_FILE).exists() {
        return Ok(dest);
    }
    let src = demo_project_source();
    for entry in walkdir::WalkDir::new(&src) {
        let entry = entry.map_err(|e| e.to_string())?;
        let rel = entry.path().strip_prefix(&src).map_err(|e| e.to_string())?;
        if rel.starts_with(".qastudio") {
            continue;
        }
        let to = dest.join(rel);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&to).map_err(|e| e.to_string())?;
        } else {
            std::fs::copy(entry.path(), &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(dest)
}
