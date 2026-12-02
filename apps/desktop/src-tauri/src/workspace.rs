//! The open project, its run store, and the active run.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use qa_core::Sidecar;
use qa_core::project::Project;
use qa_core::runner::{
    BoxFuture, DebugCommand, DebugOptions, HeadlessProvider, RunHandle, RunRequest, RunTest, SessionProvider,
    SessionSpec,
};
use qa_core::secrets::{KeychainStore, SecretStore};
use qa_core::store::Store;
use qa_core::vars::Vars;
use qa_protocol::BrowserName;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::{Mutex, mpsc};

use crate::dto::{
    BrowserInstallEvent, BrowserStatusDto, BugDraftDto, CmdResult, CommandError, EmulationInput,
    EnvironmentInfo, EnvironmentInput, IssueTrackerDto, IssueTrackerInput, MockRuleDto, NotifyConfigDto,
    PlanNotificationEvent, PreviewBrowser, PreviewClosedEvent, PreviewOpenedEvent, ProjectInfo,
    ProjectIntegrationsDto, RunProgressEvent, RunStartRequest, SecretInfo, TestDetail, TestPlanDto,
    VariablesInfo, ViewportSize,
};
use crate::preview::{Preview, RunSessionOpts};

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
    open_guard: Mutex<()>,
    run: std::sync::Mutex<Option<RunHandle>>,
    fired_schedules: std::sync::Mutex<std::collections::HashSet<(i64, String)>>,
    /// The project's `webServer` (the app under test), started on demand.
    pub web: Arc<crate::webserver::WebServerManager>,
}

fn err(e: impl std::fmt::Display) -> CommandError {
    CommandError::msg(e.to_string())
}

impl Workspace {
    pub fn new(app: AppHandle, sidecar: Sidecar, preview: Arc<Preview>) -> Self {
        Self {
            web: Arc::new(crate::webserver::WebServerManager::new(app.clone())),
            app,
            sidecar,
            preview,
            open: Mutex::new(None),
            open_guard: Mutex::new(()),
            run: std::sync::Mutex::new(None),
            fired_schedules: std::sync::Mutex::new(std::collections::HashSet::new()),
        }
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
        let git = qa_core::process::command("git")
            .arg("-C")
            .arg(&p.root)
            .args(["rev-parse", "--is-inside-work-tree"])
            .output()
            .is_ok_and(|o| o.status.success());
        ProjectInfo {
            root: p.root.to_string_lossy().into(),
            name: p.manifest.name.clone(),
            base_url: p.manifest.base_url.clone(),
            web_server_command: p.manifest.web_server.as_ref().map(|w| w.command.clone()),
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
        let _open_lock = self.open_guard.lock().await;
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
        let switching = self.open.lock().await.as_ref().is_some_and(|o| o.project.root != project.root);
        if switching {
            self.web.stop().await;
        }
        let project_mocks = project.manifest.mocks.clone();
        if let Some(old) = self.open.lock().await.replace(OpenProject { project, store }) {
            old.store.close().await;
        }
        let _ = self.preview.set_mocks(project_mocks).await;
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
    /// Export tests as code: `format` is playwright (default), gherkin, cypress,
    /// selenium-python or selenium-java.
    pub async fn export_spec(&self, test_ids: &[String], path: &Path, format: Option<&str>) -> CmdResult<()> {
        let format = format
            .map(|f| serde_json::from_value(serde_json::Value::String(f.into())))
            .transpose()
            .map_err(|e| CommandError::msg(format!("Unknown export format: {e}")))?;
        let (tests, base_url, name) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let load = |id: &str| open.project.load_test(id).ok().map(|(_, c)| c);
            let mut tests = Vec::new();
            for id in test_ids {
                let mut case = open.project.load_test(id).map_err(err)?.1;
                case.steps = qa_core::flows::expand(&case, &load)
                    .map_err(|e| CommandError::msg(format!("{id}: {e}")))?;
                if let Some(ds) = case.data.as_mut()
                    && ds.file.is_some()
                {
                    // Inline the rows so the exported spec is self-contained.
                    let rows = qa_core::data::load_rows(&open.project.root, ds).map_err(err)?;
                    ds.rows = rows.into_iter().map(|r| r.into_iter().collect()).collect();
                    ds.file = None;
                }
                // Project variables travel with each test (test values win);
                // environment values and secrets are left to process.env.
                for (k, v) in &open.project.manifest.variables {
                    case.variables.entry(k.clone()).or_insert_with(|| v.clone());
                }
                tests.push(case);
            }
            (tests, open.project.manifest.base_url.clone(), open.project.manifest.name.clone())
        };
        // A Java class must be named like its file.
        let name = if matches!(format, Some(qa_protocol::SpecExportParamsFormat::SeleniumJava)) {
            path.file_stem().map_or(name, |s| s.to_string_lossy().into_owned())
        } else {
            name
        };
        let r = self
            .sidecar
            .call(&qa_protocol::SpecExportParams { tests, base_url, format, name: Some(name) })
            .await
            .map_err(err)?;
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
            let mut tags = vec!["imported".to_string()];
            tags.extend(t.tags.iter().filter(|x| !x.is_empty() && *x != "imported").cloned());
            let entry = open.project.create_test(&folders, &t.title, t.steps, tags, &user).map_err(err)?;
            if t.description.is_some() || t.type_.is_some() || !t.rows.is_empty() {
                let (_, mut case, rev) = open.project.load_test_with_revision(&entry.id).map_err(err)?;
                case.description = t.description.clone();
                if t.type_.is_some() {
                    case.type_ = t.type_;
                }
                if !t.rows.is_empty() {
                    case.data = Some(qa_protocol::DataSource { file: None, rows: t.rows.clone() });
                }
                open.project.save_test(&entry.id, case, Some(&rev), &user).map_err(err)?;
            }
            created.push(entry);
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

    // ------------------------------------------------------------ variables

    fn global_vars_file(&self) -> Option<PathBuf> {
        self.app.path().app_config_dir().ok().map(|d| d.join("variables.json"))
    }

    pub fn global_vars(&self) -> BTreeMap<String, String> {
        self.global_vars_file()
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save_global_vars(&self, vars: &BTreeMap<String, String>) -> CmdResult<()> {
        let file = self.global_vars_file().ok_or_else(|| CommandError::msg("no config folder"))?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(err)?;
        }
        std::fs::write(&file, serde_json::to_vec_pretty(vars).map_err(err)?).map_err(err)
    }

    /// Variables for a run: global → project → environment (+ keychain secrets).
    /// Returns them with the environment's base URL override, if any.
    pub fn build_vars(
        &self,
        project: &Project,
        environment: Option<&str>,
    ) -> CmdResult<(Vars, Option<String>)> {
        let mut vars = Vars::new();
        vars.extend(self.global_vars());
        vars.extend(project.manifest.variables.iter().map(|(k, v)| (k.clone(), v.clone())));
        let mut base_url = None;
        if let Some(name) = environment.filter(|n| !n.is_empty()) {
            let env = project
                .manifest
                .environments
                .iter()
                .find(|e| e.name == name)
                .ok_or_else(|| CommandError::msg(format!("Unknown environment \"{name}\"")))?;
            vars.extend(env.variables.iter().map(|(k, v)| (k.clone(), v.clone())));
            for secret in &env.secrets {
                let key = qa_core::secrets::secret_key(&project.root, name, secret);
                match KeychainStore.get(&key) {
                    Ok(Some(v)) => vars.set_secret(secret.clone(), v),
                    Ok(None) => tracing::warn!("secret {secret} of environment {name} is not set"),
                    Err(e) => tracing::warn!("{e}"),
                }
            }
            base_url = env.base_url.clone();
        }
        Ok((vars, base_url))
    }

    pub async fn variables_info(&self) -> CmdResult<VariablesInfo> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let p = &open.project;
        let environments = p
            .manifest
            .environments
            .iter()
            .map(|e| EnvironmentInfo {
                name: e.name.clone(),
                base_url: e.base_url.clone(),
                variables: e.variables.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
                secrets: e
                    .secrets
                    .iter()
                    .map(|s| SecretInfo {
                        name: s.clone(),
                        is_set: KeychainStore
                            .get(&qa_core::secrets::secret_key(&p.root, &e.name, s))
                            .ok()
                            .flatten()
                            .is_some(),
                    })
                    .collect(),
            })
            .collect();
        Ok(VariablesInfo {
            global: self.global_vars(),
            project: p.manifest.variables.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
            environments,
            generators: qa_core::vars::GENERATORS.iter().map(|g| (*g).to_string()).collect(),
        })
    }

    /// Save project variables and environments into qastudio.yaml.
    pub async fn save_environments(
        &self,
        project_vars: BTreeMap<String, String>,
        envs: Vec<EnvironmentInput>,
    ) -> CmdResult<()> {
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        let mut m = open.project.manifest.clone();
        m.variables = project_vars.into_iter().collect();
        m.environments = serde_json::from_value(
            serde_json::to_value(
                envs.iter()
                    .map(|e| {
                        serde_json::json!({
                            "name": e.name.trim(),
                            "baseUrl": e.base_url.clone().filter(|b| !b.trim().is_empty()),
                            "variables": e.variables,
                            "secrets": e.secrets,
                        })
                    })
                    .collect::<Vec<_>>(),
            )
            .map_err(err)?,
        )
        .map_err(err)?;
        let mut names = std::collections::HashSet::new();
        for e in &m.environments {
            if e.name.is_empty() || !names.insert(e.name.clone()) {
                return Err(CommandError::msg(format!(
                    "Environment names must be unique and non-empty (\"{}\")",
                    e.name
                )));
            }
        }
        open.project.save_manifest(m).map_err(err)
    }

    pub async fn set_secret(&self, environment: &str, name: &str, value: Option<&str>) -> CmdResult<()> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let key = qa_core::secrets::secret_key(&open.project.root, environment, name);
        match value {
            Some(v) => KeychainStore.set(&key, v).map_err(err),
            None => KeychainStore.delete(&key).map_err(err),
        }
    }

    /// Tests ready to run: sub-flows expanded, one entry per data row.
    /// The open project's web server, unless the chosen environment points elsewhere.
    pub async fn web_server_spec(
        &self,
        environment: Option<&str>,
    ) -> CmdResult<Option<crate::webserver::WebServerSpec>> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let m = &open.project.manifest;
        let spec = crate::webserver::WebServerSpec::from_manifest(&open.project.root, m)
            .map_err(CommandError::msg)?;
        let env_base = environment
            .and_then(|n| m.environments.iter().find(|e| e.name == n))
            .and_then(|e| e.base_url.clone());
        Ok(spec.filter(|s| {
            env_base.as_deref().is_none_or(|b| b.trim_end_matches('/') == s.url.trim_end_matches('/'))
        }))
    }

    /// Create a project in `root` (typically the app's own repo) and open it.
    pub async fn create_project(
        &self,
        root: PathBuf,
        name: String,
        base_url: Option<String>,
        command: Option<String>,
    ) -> CmdResult<ProjectInfo> {
        let ws = web_server_from(command);
        tokio::task::spawn_blocking({
            let root = root.clone();
            move || Project::create(&root, &name, base_url.as_deref(), ws)
        })
        .await
        .map_err(err)?
        .map_err(err)?;
        self.open(root).await
    }

    /// Edit the project's name, app URL and start command (`qastudio.yaml`).
    pub async fn save_project_settings(
        &self,
        name: String,
        base_url: Option<String>,
        command: Option<String>,
    ) -> CmdResult<ProjectInfo> {
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        let mut m = open.project.manifest.clone();
        let name = name.trim();
        if name.is_empty() {
            return Err(CommandError::msg("The project needs a name"));
        }
        m.name = name.to_string();
        m.base_url = base_url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
        m.web_server = match (web_server_from(command), m.web_server.take()) {
            // Keep cwd / url / env / timeout when only the command changes.
            (Some(new), Some(mut old)) => {
                old.command = new.command;
                Some(old)
            }
            (new, _) => new,
        };
        open.project.save_manifest(m).map_err(err)?;
        Ok(Self::info(&open.project))
    }

    pub async fn start_run(&self, req: RunStartRequest) -> CmdResult<String> {
        if self.run_active() {
            return Err(CommandError::msg("A run is already in progress"));
        }
        if req.test_ids.is_empty() {
            return Err(CommandError::msg("Select at least one test"));
        }
        // Start the app under test first if the project says how (and it isn't up yet).
        if let Some(spec) = self.web_server_spec(req.environment.as_deref()).await? {
            self.web.ensure(&spec).await.map_err(CommandError::msg)?;
        }
        let workers = req.workers.unwrap_or(1).clamp(1, 8) as usize;
        let background = req.background.unwrap_or(false) || workers > 1;
        let (request, store, default_notify) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let tests = RunTest::prepare(&open.project, &req.test_ids).map_err(CommandError::msg)?;
            if tests.is_empty() {
                return Err(CommandError::msg("All selected tests are archived"));
            }
            let name = req.name.clone().unwrap_or_else(|| match tests.as_slice() {
                [one] => one.case.title.clone(),
                many => format!("{} tests", many.len()),
            });
            let (vars, env_base) = self.build_vars(&open.project, req.environment.as_deref())?;
            let mut r = RunRequest::for_project(&open.project, name, tests);
            r.vars = vars;
            if env_base.is_some() {
                r.base_url = env_base;
            }
            r.browser = req.browser.into();
            r.viewport = (req.viewport.width, req.viewport.height);
            r.emulation = req.emulation.as_ref().and_then(EmulationInput::to_protocol);
            r.highlight_ms = if background { 0 } else { UI_HIGHLIGHT_MS };
            r.workers = workers;
            r.retries = req.retries.unwrap_or(0).min(5);
            if let Some(v) = req.video {
                r.video = v.into();
            }
            if let Some(t) = req.trace {
                r.trace = t.into();
            }
            if let Some(s) = req.screenshots {
                r.screenshots = s.into();
            }
            if let Some(d) = req.dom_snapshot_on_failure {
                r.dom_snapshot_on_failure = d;
            }
            for m in &req.mocks {
                r.mocks.push(m.to_protocol());
            }
            r.debug = req.debug.as_ref().map(|d| DebugOptions {
                breakpoints: d.breakpoints.clone(),
                pause_on_failure: d.pause_on_failure,
                start_at: d.start_at,
            });
            if r.debug.is_some() && background {
                return Err(CommandError::msg(
                    "Debugging runs in the preview: turn off background / parallel",
                ));
            }
            (r, open.store.clone(), open.project.manifest.notifications.clone())
        };

        self.spawn_run(request, store, background, default_notify).await
    }

    async fn spawn_run(
        &self,
        request: RunRequest,
        store: Store,
        background: bool,
        notify_cfg: Option<qa_protocol::NotifyConfig>,
    ) -> CmdResult<String> {
        let provider: Arc<dyn SessionProvider> = if background {
            Arc::new(HeadlessProvider::new(self.sidecar.clone()))
        } else {
            Arc::new(PreviewProvider { app: self.app.clone(), preview: self.preview.clone() })
        };
        let (tx, mut rx) = mpsc::unbounded_channel();
        let handle = qa_core::runner::start_run(self.sidecar.clone(), store.clone(), provider, request, tx)
            .await
            .map_err(err)?;
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(ev) = rx.recv().await {
                if let qa_core::runner::RunEvent::RunFinished {
                    ref run_id,
                    status,
                    passed,
                    failed,
                    skipped,
                    ..
                } = ev
                    && let Some(ref ncfg) = notify_cfg
                {
                    let failed_only = ncfg.on_failure_only.unwrap_or(false);
                    if (!failed_only || status != qa_core::store::Status::Passed)
                        && ncfg.desktop.unwrap_or(false)
                    {
                        let _ = PlanNotificationEvent {
                            run_id: run_id.clone(),
                            title: format!("Run {}", status.as_str()),
                            body: format!("{passed} passed, {failed} failed, {skipped} skipped"),
                            passed: status == qa_core::store::Status::Passed,
                        }
                        .emit(&app);
                    }
                    if let Ok(detail) = store.run_detail(run_id).await {
                        let _ = qa_core::notify::send_run_notifications(ncfg, &detail.run).await;
                    }
                }
                let _ = RunProgressEvent(ev).emit(&app);
            }
        });
        let run_id = handle.run_id.clone();
        *self.run.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(handle);
        Ok(run_id)
    }

    pub fn debug(&self, cmd: DebugCommand) {
        if let Some(r) = self.run.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref() {
            r.debug(cmd);
        }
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

    // ------------------------------------------------------------ evidence, mocks & auth

    pub async fn auth_profile_path(&self, name: &str) -> CmdResult<Option<String>> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let path = open.project.auth_path(name);
        if !path.is_file() {
            return Err(CommandError::msg(format!("Auth profile \"{name}\" not found")));
        }
        Ok(Some(path.to_string_lossy().into()))
    }

    pub async fn auth_profiles_list(&self) -> CmdResult<Vec<String>> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        Ok(open.project.list_auth_profiles())
    }

    pub async fn auth_profile_capture(&self, name: &str) -> CmdResult<Vec<String>> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(CommandError::msg("Auth profile name is required"));
        }
        let (path, list) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            (open.project.auth_path(trimmed), open.project.list_auth_profiles())
        };
        let _ = list;
        self.preview.save_storage_state(&path).await?;
        self.auth_profiles_list().await
    }

    pub async fn auth_profile_delete(&self, name: &str) -> CmdResult<Vec<String>> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        open.project.delete_auth_profile(name).map_err(err)?;
        Ok(open.project.list_auth_profiles())
    }

    pub async fn project_mocks_get(&self) -> CmdResult<Vec<MockRuleDto>> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        Ok(open.project.manifest.mocks.iter().map(MockRuleDto::from_protocol).collect())
    }

    pub async fn project_mocks_save(&self, mocks: Vec<MockRuleDto>) -> CmdResult<Vec<MockRuleDto>> {
        let proto: Vec<qa_protocol::MockRule> = mocks.iter().map(MockRuleDto::to_protocol).collect();
        {
            let mut guard = self.open.lock().await;
            let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut m = open.project.manifest.clone();
            m.mocks = proto.clone();
            open.project.save_manifest(m).map_err(err)?;
        }
        self.preview.set_mocks(proto).await?;
        self.project_mocks_get().await
    }

    pub async fn project_base_url(&self) -> Option<String> {
        let guard = self.open.lock().await;
        guard.as_ref().and_then(|o| o.project.manifest.base_url.clone())
    }

    pub async fn approve_visual_baseline(&self, actual_path: &str, baseline_path: &str) -> CmdResult<String> {
        let src = self.check_data_path(actual_path).await?;
        let (baselines_root, dest_parent, file_name) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let baselines = open.project.baselines_dir();
            std::fs::create_dir_all(&baselines).map_err(err)?;
            let baselines_canon = std::fs::canonicalize(&baselines).map_err(err)?;
            let dest = Path::new(baseline_path);
            let file_name =
                dest.file_name().ok_or_else(|| CommandError::msg("Invalid baseline path"))?.to_os_string();
            let parent = dest.parent().ok_or_else(|| CommandError::msg("Invalid baseline path"))?;
            std::fs::create_dir_all(parent).map_err(err)?;
            let parent_canon = std::fs::canonicalize(parent).map_err(err)?;
            (baselines_canon, parent_canon, file_name)
        };
        if !dest_parent.starts_with(&baselines_root) {
            return Err(CommandError::msg("Baseline must live inside the project's baselines folder"));
        }
        let dest = dest_parent.join(file_name);
        std::fs::copy(&src, &dest).map_err(err)?;
        Ok(dest.to_string_lossy().to_string())
    }

    pub async fn check_data_path(&self, path: &str) -> CmdResult<PathBuf> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let canon = std::fs::canonicalize(path).map_err(err)?;
        let allowed_data =
            std::fs::canonicalize(open.project.data_dir()).ok().is_some_and(|root| canon.starts_with(root));
        let allowed_base = std::fs::canonicalize(open.project.baselines_dir())
            .ok()
            .is_some_and(|root| canon.starts_with(root));
        if !allowed_data && !allowed_base {
            return Err(CommandError::msg(
                "Only files inside the project's .qastudio or baselines folder can be read",
            ));
        }
        Ok(canon)
    }

    // ------------------------------------------------------------ Phase 8: analytics, reports, plans, bugs & scheduler

    pub async fn analytics_get(&self, limit_runs: Option<u32>) -> CmdResult<qa_core::store::AnalyticsReport> {
        let (tests, reqs, store) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            (open.project.tests.clone(), open.project.manifest.requirements.clone(), open.store.clone())
        };
        store.analytics(&tests, &reqs, limit_runs.unwrap_or(20).clamp(1, 100)).await.map_err(err)
    }

    pub async fn report_export(&self, run_id: &str, format: &str, path: &str) -> CmdResult<()> {
        let store = self.store().await?;
        let detail = store.run_detail(run_id).await.map_err(err)?;
        let dest = Path::new(path);
        if let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(err)?;
        }
        match format.to_ascii_lowercase().as_str() {
            "junit" | "xml" => {
                std::fs::write(dest, qa_core::reports::to_junit_xml(&detail)).map_err(err)?;
            }
            "html" => {
                std::fs::write(dest, qa_core::reports::to_html_report(&detail)).map_err(err)?;
            }
            "pdf" => {
                std::fs::write(dest, qa_core::reports::to_pdf_report(&detail)).map_err(err)?;
            }
            other => return Err(CommandError::msg(format!("Unknown report format: {other}"))),
        }
        Ok(())
    }

    /// Write a test case document (`docx`, `pdf`, `xlsx` or `html`) for `ids`.
    /// `source`: "none" (steps only), "latest" (each test's last run) or "run:<id>".
    pub async fn testdoc_export(
        &self,
        ids: Vec<String>,
        source: &str,
        format: &str,
        path: &str,
        zip_screenshots: bool,
    ) -> CmdResult<crate::dto::TestDocSummary> {
        use qa_core::testdoc;
        let source = testdoc::DocSource::parse(source)
            .ok_or_else(|| CommandError::msg(format!("Unknown source: {source}")))?;
        let (root, template, name) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let m = &open.project.manifest;
            (open.project.root.clone(), m.document.clone(), m.name.clone())
        };
        let project = qa_core::project::Project::open(&root).map_err(err)?;
        let store = self.store().await?;
        let (tests, missing) =
            testdoc::collect(&store, &source, &ids, |id| project.load_test(id).ok()).await.map_err(err)?;
        if tests.is_empty() {
            return Err(CommandError::msg("None of these tests are in the project any more."));
        }
        let dest = Path::new(path);
        if let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(err)?;
        }
        let tpl = template.as_ref();
        match format.to_ascii_lowercase().as_str() {
            "docx" => {
                std::fs::write(dest, testdoc::to_docx(&tests, tpl, &name).map_err(err)?).map_err(err)?
            }
            "xlsx" => testdoc::to_xlsx(dest, &tests, tpl, &name).map_err(err)?,
            "html" => std::fs::write(dest, testdoc::to_html(&tests, tpl, &name)).map_err(err)?,
            "pdf" => {
                let html = testdoc::to_html(&tests, tpl, &name);
                self.sidecar
                    .call(&qa_protocol::DocPdfParams { html, path: path.into(), landscape: Some(true) })
                    .await?;
            }
            other => return Err(CommandError::msg(format!("Unknown document format: {other}"))),
        }
        let screenshots = tests
            .iter()
            .filter_map(|t| t.result.as_ref())
            .flat_map(|r| &r.steps)
            .filter(|s| s.screenshot_path.as_deref().is_some_and(|p| Path::new(p).is_file()))
            .count();
        let mut zip_path = None;
        if zip_screenshots && let Some(bytes) = testdoc::screenshots_zip(&tests).map_err(err)? {
            let stem = dest
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "document".into());
            let zp = dest.with_file_name(format!("{stem}-screenshots.zip"));
            std::fs::write(&zp, bytes).map_err(err)?;
            zip_path = Some(zp.to_string_lossy().into_owned());
        }
        Ok(crate::dto::TestDocSummary {
            tests: u32::try_from(tests.len()).unwrap_or(u32::MAX),
            with_results: u32::try_from(tests.iter().filter(|t| t.result.is_some()).count())
                .unwrap_or(u32::MAX),
            screenshots: u32::try_from(screenshots).unwrap_or(u32::MAX),
            missing,
            zip_path,
        })
    }

    fn testrail_key_name(cfg: &qa_protocol::TestRailConfig) -> String {
        cfg.secret_name.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "testrail_api_key".into())
    }

    /// TestRail settings and the API key from the keychain.
    async fn testrail_client(
        &self,
    ) -> CmdResult<(qa_protocol::TestRailConfig, qa_core::testrail::TestRail, PathBuf)> {
        let (cfg, root) =
            {
                let guard = self.open.lock().await;
                let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
                let cfg =
                    open.project.manifest.testrail.clone().ok_or_else(|| {
                        CommandError::msg("Set up TestRail first (Integrations → TestRail).")
                    })?;
                (cfg, open.project.root.clone())
            };
        let key_name = qa_core::secrets::secret_key(&root, "_integrations", &Self::testrail_key_name(&cfg));
        let key = KeychainStore.get(&key_name).map_err(err)?.unwrap_or_default();
        let client = qa_core::testrail::TestRail::new(&cfg, &key).map_err(err)?;
        Ok((cfg, client, root))
    }

    pub async fn testrail_get(&self) -> CmdResult<Option<crate::dto::TestRailDto>> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        Ok(open.project.manifest.testrail.as_ref().map(|c| {
            let key = qa_core::secrets::secret_key(
                &open.project.root,
                "_integrations",
                &Self::testrail_key_name(c),
            );
            crate::dto::TestRailDto {
                url: c.url.clone(),
                username: c.username.clone(),
                project_id: u32::try_from(c.project_id.get()).unwrap_or(0),
                suite_id: c.suite_id.and_then(|v| u32::try_from(v.get()).ok()),
                section_id: c.section_id.and_then(|v| u32::try_from(v.get()).ok()),
                has_key: KeychainStore.get(&key).ok().flatten().is_some_and(|v| !v.is_empty()),
                api_key: None,
            }
        }))
    }

    pub async fn testrail_save(
        &self,
        input: crate::dto::TestRailDto,
    ) -> CmdResult<Option<crate::dto::TestRailDto>> {
        let nz = |v: u32| std::num::NonZeroU64::new(u64::from(v));
        let project_id =
            nz(input.project_id).ok_or_else(|| CommandError::msg("Enter the TestRail project id"))?;
        let cfg = qa_protocol::TestRailConfig {
            url: input.url.trim().trim_end_matches('/').to_string(),
            username: input.username.trim().to_string(),
            project_id,
            suite_id: input.suite_id.and_then(nz),
            section_id: input.section_id.and_then(nz),
            secret_name: None,
        };
        let root = {
            let mut guard = self.open.lock().await;
            let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut m = open.project.manifest.clone();
            m.testrail = Some(cfg.clone());
            open.project.save_manifest(m).map_err(err)?;
            open.project.root.clone()
        };
        if let Some(k) = input.api_key.filter(|k| !k.trim().is_empty()) {
            let key = qa_core::secrets::secret_key(&root, "_integrations", &Self::testrail_key_name(&cfg));
            KeychainStore.set(&key, k.trim()).map_err(err)?;
        }
        self.testrail_get().await
    }

    /// Create or update TestRail cases for these tests; new case ids are saved in the tests.
    pub async fn testrail_send_cases(&self, ids: Vec<String>) -> CmdResult<crate::dto::TestRailCasesSent> {
        let (cfg, client, root) = self.testrail_client().await?;
        let project = qa_core::project::Project::open(&root).map_err(err)?;
        let user = qa_core::runner::current_user();
        let (mut created, mut updated, mut failed) = (0_u32, 0_u32, Vec::new());
        for id in ids {
            let Ok((_, case, rev)) = project.load_test_with_revision(&id) else {
                failed.push(format!("{id}: not found"));
                continue;
            };
            let linked = case.testrail_case.is_some();
            match client.send_case(&cfg, &case).await {
                Ok(_) if linked => updated += 1,
                Ok(case_id) => {
                    created += 1;
                    let mut guard = self.open.lock().await;
                    if let Some(open) = guard.as_mut() {
                        let mut c = case.clone();
                        c.testrail_case = u64::try_from(case_id).ok().and_then(std::num::NonZeroU64::new);
                        if let Err(e) = open.project.save_test(&id, c, Some(&rev), &user) {
                            failed.push(format!("{id}: created C{case_id} but could not save the link: {e}"));
                        }
                    }
                }
                Err(e) => failed.push(format!("{id}: {e}")),
            }
        }
        Ok(crate::dto::TestRailCasesSent { created, updated, failed })
    }

    /// Send a run's results to a new TestRail run.
    pub async fn testrail_send_run(&self, run_id: &str) -> CmdResult<qa_core::testrail::SentRun> {
        let (cfg, client, root) = self.testrail_client().await?;
        let store = self.store().await?;
        let detail = store.run_detail(run_id).await.map_err(err)?;
        let project = qa_core::project::Project::open(&root).map_err(err)?;
        let mut cases = std::collections::BTreeMap::new();
        for t in &detail.tests {
            if let Ok((_, c)) = project.load_test(&t.test_id)
                && let Some(id) = c.testrail_case
            {
                cases.insert(t.test_id.clone(), i64::try_from(id.get()).unwrap_or(0));
            }
        }
        client.send_run(&cfg, &detail, &cases).await.map_err(err)
    }

    /// The project's document template, as JSON ("{}" when not set).
    pub async fn doc_template_get(&self) -> CmdResult<String> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        match &open.project.manifest.document {
            Some(t) => serde_json::to_string(t).map_err(err),
            None => Ok("{}".into()),
        }
    }

    /// Save the document template (JSON) to `qastudio.yaml`.
    pub async fn doc_template_save(&self, json: &str) -> CmdResult<()> {
        let tpl: qa_protocol::DocTemplate =
            serde_json::from_str(json).map_err(|e| CommandError::msg(format!("Invalid template: {e}")))?;
        let mut guard = self.open.lock().await;
        let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
        let mut m = open.project.manifest.clone();
        m.document = Some(tpl);
        open.project.save_manifest(m).map_err(err)
    }

    pub async fn integrations_get(&self) -> CmdResult<ProjectIntegrationsDto> {
        let guard = self.open.lock().await;
        let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
        let p = &open.project;
        let tracker = p.manifest.tracker.as_ref().map(|t| {
            let secret_name = t.secret_name.clone().unwrap_or_else(|| "issue_tracker_token".into());
            let key = qa_core::secrets::secret_key(&p.root, "_integrations", &secret_name);
            let has_token = KeychainStore.get(&key).ok().flatten().is_some_and(|v| !v.is_empty());
            IssueTrackerDto {
                kind: qa_core::model::wire_name(&t.kind),
                url: t.url.clone(),
                project_key: t.project_key.clone(),
                username: t.username.clone(),
                issue_type: t.issue_type.clone(),
                secret_name,
                has_token,
            }
        });
        Ok(ProjectIntegrationsDto {
            plans: p.manifest.plans.iter().map(TestPlanDto::from_protocol).collect(),
            notifications: p
                .manifest
                .notifications
                .as_ref()
                .map(NotifyConfigDto::from_protocol)
                .unwrap_or_default(),
            tracker,
        })
    }

    pub async fn plans_save(&self, plans: Vec<TestPlanDto>) -> CmdResult<ProjectIntegrationsDto> {
        let mut proto = Vec::with_capacity(plans.len());
        for p in plans {
            proto.push(p.to_protocol()?);
        }
        {
            let mut guard = self.open.lock().await;
            let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut m = open.project.manifest.clone();
            m.plans = proto;
            open.project.save_manifest(m).map_err(err)?;
        }
        self.integrations_get().await
    }

    pub async fn notifications_save(&self, cfg: NotifyConfigDto) -> CmdResult<ProjectIntegrationsDto> {
        {
            let mut guard = self.open.lock().await;
            let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut m = open.project.manifest.clone();
            m.notifications = Some(cfg.to_protocol());
            open.project.save_manifest(m).map_err(err)?;
        }
        self.integrations_get().await
    }

    pub async fn tracker_save(&self, input: IssueTrackerInput) -> CmdResult<ProjectIntegrationsDto> {
        let kind = match input.kind.as_str() {
            "jira" => qa_protocol::TrackerKind::Jira,
            "github" => qa_protocol::TrackerKind::Github,
            "azureDevOps" => qa_protocol::TrackerKind::AzureDevOps,
            "linear" => qa_protocol::TrackerKind::Linear,
            other => return Err(CommandError::msg(format!("Unsupported tracker: {other}"))),
        };
        let secret_name = input
            .secret_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "issue_tracker_token".into());
        let root = {
            let mut guard = self.open.lock().await;
            let open = guard.as_mut().ok_or_else(|| CommandError::msg("No project is open"))?;
            let mut m = open.project.manifest.clone();
            m.tracker = Some(qa_protocol::IssueTrackerConfig {
                kind,
                url: input.url.trim().to_string(),
                project_key: input.project_key.trim().to_string(),
                username: input.username.filter(|s| !s.trim().is_empty()),
                issue_type: input.issue_type.filter(|s| !s.trim().is_empty()),
                secret_name: Some(secret_name.clone()),
            });
            open.project.save_manifest(m).map_err(err)?;
            open.project.root.clone()
        };
        if let Some(tok) = input.token.filter(|t| !t.trim().is_empty()) {
            let key = qa_core::secrets::secret_key(&root, "_integrations", &secret_name);
            KeychainStore.set(&key, tok.trim()).map_err(err)?;
        }
        self.integrations_get().await
    }

    pub async fn run_plan(&self, plan_id: &str, trigger: &str, background: bool) -> CmdResult<String> {
        if self.run_active() {
            return Err(CommandError::msg("A run is already in progress"));
        }
        let (request, store, notify_cfg) = {
            let guard = self.open.lock().await;
            let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
            let plan = open
                .project
                .manifest
                .plans
                .iter()
                .find(|p| p.id == plan_id)
                .ok_or_else(|| CommandError::msg(format!("Test plan \"{plan_id}\" not found")))?
                .clone();
            let ids = open.project.plan_test_ids(&plan);
            let tests = RunTest::prepare(&open.project, &ids).map_err(CommandError::msg)?;
            if tests.is_empty() {
                return Err(CommandError::msg("Plan matched no runnable tests"));
            }
            let (vars, env_base) = self.build_vars(&open.project, plan.env.as_deref())?;
            let mut r = RunRequest::for_project(&open.project, plan.name.clone(), tests);
            r.trigger = trigger.into();
            r.vars = vars;
            if env_base.is_some() {
                r.base_url = env_base;
            }
            if let Some(b) = plan.browser {
                r.browser = match b {
                    qa_protocol::TestPlanBrowser::Chromium => BrowserName::Chromium,
                    qa_protocol::TestPlanBrowser::Chrome => BrowserName::Chrome,
                    qa_protocol::TestPlanBrowser::Msedge => BrowserName::Msedge,
                    qa_protocol::TestPlanBrowser::Firefox => BrowserName::Firefox,
                    qa_protocol::TestPlanBrowser::Webkit => BrowserName::Webkit,
                };
            }
            let workers = plan.workers.and_then(|w| usize::try_from(w.get()).ok()).unwrap_or(1).clamp(1, 8);
            r.workers = workers;
            r.retries = plan.retries.and_then(|rt| u32::try_from(rt).ok()).unwrap_or(0).min(5);
            r.highlight_ms = if background || workers > 1 { 0 } else { UI_HIGHLIGHT_MS };
            let notify = plan.notify.or_else(|| open.project.manifest.notifications.clone());
            (r, open.store.clone(), notify)
        };
        let headless = background || request.workers > 1;
        self.spawn_run(request, store, headless, notify_cfg).await
    }

    pub async fn scheduler_tick(&self) {
        if self.run_active() {
            return;
        }
        let due_plan_id = {
            let Ok(guard) = self.open.try_lock() else { return };
            let Some(open) = guard.as_ref() else { return };
            let scheduled: Vec<&qa_protocol::TestPlan> = open
                .project
                .manifest
                .plans
                .iter()
                .filter(|p| p.schedule_enabled == Some(true) && p.schedule_cron.is_some())
                .collect();
            if scheduled.is_empty() {
                return;
            }
            let now_secs = i64::try_from(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
            )
            .unwrap_or(0);
            let tz_offset = local_tz_offset_secs();
            let minute_bucket = (now_secs + tz_offset).div_euclid(60);
            let mut fired = self.fired_schedules.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            fired.retain(|(m, _)| *m == minute_bucket);
            scheduled.into_iter().find_map(|p| {
                let cron_str = p.schedule_cron.as_deref()?;
                let expr = qa_core::schedule::CronExpr::parse(cron_str).ok()?;
                if expr.matches_epoch(now_secs, tz_offset) && !fired.contains(&(minute_bucket, p.id.clone()))
                {
                    fired.insert((minute_bucket, p.id.clone()));
                    Some(p.id.clone())
                } else {
                    None
                }
            })
        };
        if let Some(pid) = due_plan_id {
            let _ = self.run_plan(&pid, "schedule", true).await;
        }
    }

    pub async fn bug_draft_build(
        &self,
        run_id: &str,
        test_result_id: &str,
        step_index: u32,
    ) -> CmdResult<BugDraftDto> {
        let store = self.store().await?;
        let detail = store.run_detail(run_id).await.map_err(err)?;
        let test = detail
            .tests
            .iter()
            .find(|t| t.id == test_result_id)
            .ok_or_else(|| CommandError::msg("Test result not found"))?;
        let step = test
            .steps
            .iter()
            .find(|s| s.step_index == step_index)
            .or_else(|| test.steps.iter().find(|s| s.status == qa_core::store::Status::Failed))
            .ok_or_else(|| CommandError::msg("Step record not found"))?;
        let ev = store.test_evidence(test_result_id).await.ok();
        Ok(qa_core::bugs::build_bug_draft(&detail, test, step, ev.as_ref(), None).into())
    }

    pub async fn bug_report_submit(
        &self,
        run_id: &str,
        test_result_id: &str,
        step_index: u32,
        draft: BugDraftDto,
    ) -> CmdResult<qa_core::store::LinkedBugRecord> {
        let (tracker, root, test_id, store) =
            {
                let guard = self.open.lock().await;
                let open = guard.as_ref().ok_or_else(|| CommandError::msg("No project is open"))?;
                let tracker =
                    open.project.manifest.tracker.clone().ok_or_else(|| {
                        CommandError::msg("Configure an issue tracker in Integrations first")
                    })?;
                let detail = open.store.run_detail(run_id).await.map_err(err)?;
                let tid = detail
                    .tests
                    .iter()
                    .find(|t| t.id == test_result_id)
                    .map(|t| t.test_id.clone())
                    .unwrap_or_default();
                (tracker, open.project.root.clone(), tid, open.store.clone())
            };
        let secret_name = tracker.secret_name.as_deref().unwrap_or("issue_tracker_token");
        let key = qa_core::secrets::secret_key(&root, "_integrations", secret_name);
        let token = KeychainStore
            .get(&key)
            .map_err(err)?
            .ok_or_else(|| CommandError::msg("Issue tracker API token not set in Integrations"))?;
        let core_draft = draft.to_core();
        let created =
            qa_core::bugs::create_tracker_issue(&tracker, &token, &core_draft).await.map_err(err)?;
        let rec = qa_core::store::LinkedBugRecord {
            id: format!("bug-{}-{}", qa_core::store::now_ms(), step_index),
            run_id: run_id.to_string(),
            test_result_id: test_result_id.to_string(),
            test_id,
            step_index,
            tracker: created.tracker,
            issue_key: created.key,
            issue_url: created.url,
            title: draft.title,
            #[allow(clippy::cast_precision_loss)]
            created_at: qa_core::store::now_ms() as f64,
        };
        store.record_linked_bug(&rec).await.map_err(err)?;
        Ok(rec)
    }

    pub async fn bugs_list(&self, run_id: Option<&str>) -> CmdResult<Vec<qa_core::store::LinkedBugRecord>> {
        let store = self.store().await?;
        store.list_linked_bugs(run_id).await.map_err(err)
    }

    pub fn browsers_check(&self) -> Vec<BrowserStatusDto> {
        let cache_dir = playwright_cache_dir();
        let entries: Vec<String> = cache_dir
            .as_ref()
            .and_then(|d| std::fs::read_dir(d).ok())
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();

        ["chromium", "firefox", "webkit"]
            .into_iter()
            .map(|b| {
                let found = entries.iter().find(|n| match b {
                    "chromium" => n.starts_with("chromium-") || n.starts_with("chromium_headless_shell-"),
                    "firefox" => n.starts_with("firefox-"),
                    "webkit" => n.starts_with("webkit-"),
                    _ => false,
                });
                BrowserStatusDto {
                    browser: b.into(),
                    installed: found.is_some(),
                    path: found
                        .and_then(|name| cache_dir.as_ref().map(|d| d.join(name).to_string_lossy().into())),
                }
            })
            .collect()
    }

    pub async fn browsers_install(&self, browser: &str) -> CmdResult<()> {
        let b = match browser {
            "chromium" | "firefox" | "webkit" => browser.to_string(),
            other => return Err(CommandError::msg(format!("Unsupported browser for download: {other}"))),
        };
        let cli_js = playwright_cli_path(&self.app)
            .ok_or_else(|| CommandError::msg("playwright-core CLI not found inside sidecar"))?;
        let node = crate::node_binary(Some(&self.app));
        let app = self.app.clone();
        let b_clone = b.clone();
        tauri::async_runtime::spawn(async move {
            use tokio::io::{AsyncBufReadExt, BufReader};
            let _ = BrowserInstallEvent {
                browser: b_clone.clone(),
                line: format!("Installing Playwright {b_clone}..."),
                done: false,
                ok: true,
            }
            .emit(&app);
            let mut cmd = qa_core::process::async_command(&node);
            cmd.arg(&cli_js)
                .arg("install")
                .arg(&b_clone)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            match cmd.spawn() {
                Ok(mut child) => {
                    if let Some(stdout) = child.stdout.take() {
                        let mut lines = BufReader::new(stdout).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            let _ =
                                BrowserInstallEvent { browser: b_clone.clone(), line, done: false, ok: true }
                                    .emit(&app);
                        }
                    }
                    let ok = child.wait().await.is_ok_and(|s| s.success());
                    let _ = BrowserInstallEvent {
                        browser: b_clone.clone(),
                        line: if ok {
                            format!("{b_clone} installed successfully")
                        } else {
                            format!("{b_clone} install failed")
                        },
                        done: true,
                        ok,
                    }
                    .emit(&app);
                }
                Err(e) => {
                    let _ = BrowserInstallEvent {
                        browser: b_clone,
                        line: format!("Could not run playwright install: {e}"),
                        done: true,
                        ok: false,
                    }
                    .emit(&app);
                }
            }
        });
        Ok(())
    }
}

fn playwright_cache_dir() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("PLAYWRIGHT_BROWSERS_PATH").filter(|v| !v.is_empty() && v != "0") {
        return Some(PathBuf::from(p));
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Caches/ms-playwright"))
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("LOCALAPPDATA").map(|l| PathBuf::from(l).join("ms-playwright"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
            .map(|c| c.join("ms-playwright"))
    }
}

fn playwright_cli_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    candidates.extend(crate::resource_path(app, &["sidecar", "node_modules", "playwright-core", "cli.js"]));
    candidates.extend(crate::resource_path(app, &["node_modules", "playwright-core", "cli.js"]));
    let dev_root = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.."));
    candidates.push(dev_root.join("sidecar/node_modules/playwright-core/cli.js"));
    candidates.push(dev_root.join("node_modules/playwright-core/cli.js"));
    candidates.into_iter().find(|p| p.is_file())
}

fn local_tz_offset_secs() -> i64 {
    let Ok(out) = qa_core::process::command("date").arg("+%z").output() else { return 0 };
    let s = String::from_utf8_lossy(&out.stdout);
    let trimmed = s.trim();
    if trimmed.len() != 5 {
        return 0;
    }
    let sign = if trimmed.starts_with('-') { -1_i64 } else { 1_i64 };
    let hh: i64 = trimmed[1..3].parse().unwrap_or(0);
    let mm: i64 = trimmed[3..5].parse().unwrap_or(0);
    sign * (hh * 3_600 + mm * 60)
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
        BrowserName::Firefox => Ok(PreviewBrowser::Firefox),
        BrowserName::Webkit => Ok(PreviewBrowser::Webkit),
    }
}

impl SessionProvider for PreviewProvider {
    fn open_session<'a>(
        &'a self,
        spec: &'a SessionSpec,
    ) -> BoxFuture<'a, Result<String, qa_core::CoreError>> {
        Box::pin(async move {
            let kind = preview_browser(spec.browser)?;
            let size = ViewportSize { width: spec.viewport.0, height: spec.viewport.1 };
            let (session_id, browser_version) = self
                .preview
                .open_run_session(RunSessionOpts {
                    browser: kind,
                    size,
                    emulation: spec.emulation.clone(),
                    reuse: spec.reuse,
                    record_video_dir: spec.record_video_dir.as_ref().map(|p| p.to_string_lossy().into()),
                    storage_state_path: spec.storage_state_path.as_ref().map(|p| p.to_string_lossy().into()),
                    mocks: spec.mocks.clone(),
                })
                .await
                .map_err(|e| qa_core::CoreError::Protocol(e.message))?;
            let _ = PreviewOpenedEvent { session_id: session_id.clone(), browser_version }.emit(&self.app);
            Ok(session_id)
        })
    }

    /// Keep the session unless a video needs finalizing on disk.
    fn release_session<'a>(&'a self, session_id: &'a str, close: bool) -> BoxFuture<'a, Option<String>> {
        Box::pin(async move {
            if !close {
                return None;
            }
            let video = self.preview.close_run_session(session_id).await;
            let _ = PreviewClosedEvent { reason: "Run finished (video saved)".into() }.emit(&self.app);
            video
        })
    }
}

/// Locate the sample project: bundled app resource in packaged builds, repo copy in dev.
pub fn demo_project_source(app: &AppHandle) -> PathBuf {
    if let Some(bundled) = crate::resource_path(app, &["examples", "demo-project"])
        && bundled.join(qa_core::project::MANIFEST_FILE).exists()
    {
        return bundled;
    }
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../examples/demo-project"))
}

/// A working copy of the sample in the app's data folder, so experimenting never
/// edits the shipped files. An existing copy is reused (it may hold the user's work).
pub fn demo_project_copy(app: &AppHandle) -> Result<PathBuf, String> {
    let dest = app.path().app_data_dir().map_err(|e| e.to_string())?.join("demo-project");
    if dest.join(qa_core::project::MANIFEST_FILE).exists() {
        return Ok(dest);
    }
    let src = demo_project_source(app);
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

fn web_server_from(command: Option<String>) -> Option<qa_protocol::WebServer> {
    let command = command.map(|c| c.trim().to_string()).filter(|c| !c.is_empty())?;
    serde_json::from_value(serde_json::json!({ "command": command })).ok()
}
