//! Project folders: `qastudio.yaml` + `tests/**/*.test.yaml`.
//!
//! Tests are human-readable YAML so they diff and merge well in Git. Run history,
//! results and artifacts live in `.qastudio/` (git-ignored automatically).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use qa_protocol::{ProjectManifest, TestCase, TestKind, WebServer};
use serde::{Deserialize, Serialize};

use crate::model::wire_name;

pub const MANIFEST_FILE: &str = "qastudio.yaml";
pub const TESTS_DIR: &str = "tests";
pub const TEST_SUFFIX: &str = ".test.yaml";
pub const DATA_DIR: &str = ".qastudio";
/// Highest test file `schemaVersion` this build understands.
pub const TEST_SCHEMA_VERSION: u64 = 1;
pub const PROJECT_SCHEMA_VERSION: u64 = 1;

#[derive(Debug, thiserror::Error)]
pub enum ProjectError {
    #[error("{0} is not a QA Studio project (no {MANIFEST_FILE})")]
    NotAProject(PathBuf),
    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("{path}: {message}")]
    Invalid { path: PathBuf, message: String },
    #[error("test {0} not found")]
    TestNotFound(String),
    #[error("{0} changed on disk since it was opened; reload it before saving")]
    Conflict(PathBuf),
    #[error("a test with id {0} already exists")]
    DuplicateId(String),
}

/// A test as listed in the project tree (cheap to send to the UI).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TestEntry {
    pub id: String,
    pub title: String,
    /// Path relative to the project root, `/`-separated.
    pub path: String,
    /// Folders between `tests/` and the file (first one is the suite).
    pub folders: Vec<String>,
    pub tags: Vec<String>,
    pub priority: Option<String>,
    pub kind: String,
    pub step_count: u32,
    pub requirements: Vec<String>,
    pub owner: Option<String>,
    pub archived: bool,
    /// Custom field values, as display strings.
    pub custom: std::collections::BTreeMap<String, String>,
    /// Set when the file could not be loaded; the entry is then not runnable.
    pub error: Option<String>,
}

fn custom_display(t: &TestCase) -> std::collections::BTreeMap<String, String> {
    t.custom
        .iter()
        .map(|(k, v)| {
            let s = match serde_json::to_value(v).unwrap_or(serde_json::Value::Null) {
                serde_json::Value::String(s) => s,
                serde_json::Value::Number(n) => match n.as_f64() {
                    #[allow(clippy::cast_possible_truncation)]
                    Some(f) if f.fract() == 0.0 => (f as i64).to_string(),
                    _ => n.to_string(),
                },
                other => other.to_string(),
            };
            (k.clone(), s)
        })
        .collect()
}

#[derive(Debug, Clone)]
pub struct Project {
    pub root: PathBuf,
    pub manifest: ProjectManifest,
    pub tests: Vec<TestEntry>,
}

pub(crate) fn invalid(path: &Path, message: impl Into<String>) -> ProjectError {
    ProjectError::Invalid { path: path.to_path_buf(), message: message.into() }
}

pub(crate) fn read(path: &Path) -> Result<String, ProjectError> {
    std::fs::read_to_string(path).map_err(|source| ProjectError::Io { path: path.to_path_buf(), source })
}

pub fn parse_manifest(path: &Path, text: &str) -> Result<ProjectManifest, ProjectError> {
    let m: ProjectManifest = serde_yaml_ng::from_str(text).map_err(|e| invalid(path, e.to_string()))?;
    if m.schema_version.get() > PROJECT_SCHEMA_VERSION {
        return Err(invalid(
            path,
            format!("schemaVersion {} is newer than this app supports", m.schema_version),
        ));
    }
    Ok(m)
}

/// Parse and validate a test file.
pub fn parse_test(path: &Path, text: &str) -> Result<TestCase, ProjectError> {
    let t: TestCase = serde_yaml_ng::from_str(text).map_err(|e| invalid(path, e.to_string()))?;
    if t.schema_version.get() > TEST_SCHEMA_VERSION {
        return Err(invalid(
            path,
            format!("schemaVersion {} is newer than this app supports", t.schema_version),
        ));
    }
    if t.id.trim().is_empty() {
        return Err(invalid(path, "id must not be empty"));
    }
    let mut seen = HashMap::new();
    for (i, s) in t.steps.iter().enumerate() {
        if let Some(prev) = seen.insert(s.id.as_str(), i) {
            return Err(invalid(
                path,
                format!("step id {:?} used by steps {} and {}", s.id, prev + 1, i + 1),
            ));
        }
    }
    Ok(t)
}

/// Preferred key order per object kind; unknown keys follow alphabetically.
const TEST_KEYS: &[&str] = &[
    "schemaVersion",
    "id",
    "title",
    "description",
    "preconditions",
    "priority",
    "type",
    "tags",
    "requirements",
    "owner",
    "archived",
    "variables",
    "data",
    "useAuth",
    "saveAuth",
    "mocks",
    "custom",
    "createdBy",
    "createdAt",
    "updatedBy",
    "updatedAt",
    "steps",
];
const STEP_KEYS: &[&str] = &[
    "id",
    "action",
    "description",
    "target",
    "fallbacks",
    "value",
    "assert",
    "expected",
    "options",
    "timeoutMs",
    "screenshot",
    "enabled",
];
const LOCATOR_KEYS: &[&str] = &["by", "role", "name", "text", "testId", "selector", "exact", "nth"];
const ASSERT_KEYS: &[&str] =
    &["type", "target", "value", "attribute", "count", "not", "ignoreCase", "timeoutMs"];

fn reorder(v: serde_json::Value, order: &[&str]) -> serde_json::Value {
    let serde_json::Value::Object(map) = v else { return v };
    let mut entries: Vec<(String, serde_json::Value)> = map.into_iter().collect();
    let rank = |k: &str| order.iter().position(|o| *o == k).unwrap_or(order.len());
    entries.sort_by(|(a, _), (b, _)| rank(a).cmp(&rank(b)).then_with(|| a.cmp(b)));
    serde_json::Value::Object(entries.into_iter().collect())
}

fn reorder_locator(v: serde_json::Value) -> serde_json::Value {
    reorder(v, LOCATOR_KEYS)
}

fn reorder_step(v: serde_json::Value) -> serde_json::Value {
    let serde_json::Value::Object(mut map) = v else { return v };
    if let Some(t) = map.remove("target") {
        map.insert("target".into(), reorder_locator(t));
    }
    if let Some(serde_json::Value::Array(fbs)) = map.remove("fallbacks") {
        map.insert(
            "fallbacks".into(),
            serde_json::Value::Array(fbs.into_iter().map(reorder_locator).collect()),
        );
    }
    if let Some(a) = map.remove("assert") {
        let serde_json::Value::Object(mut am) = a else {
            return reorder(serde_json::Value::Object(map), STEP_KEYS);
        };
        if let Some(t) = am.remove("target") {
            am.insert("target".into(), reorder_locator(t));
        }
        map.insert("assert".into(), reorder(serde_json::Value::Object(am), ASSERT_KEYS));
    }
    reorder(serde_json::Value::Object(map), STEP_KEYS)
}

/// `3.0` -> `3`: custom numbers are f64 in Rust but people write integers.
fn whole_numbers(v: serde_json::Value) -> serde_json::Value {
    match v {
        serde_json::Value::Number(n) => match n.as_f64() {
            #[allow(clippy::cast_possible_truncation)]
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => serde_json::Value::from(f as i64),
            _ => serde_json::Value::Number(n),
        },
        serde_json::Value::Object(m) => {
            // Sorted keys: maps are unordered in Rust and files should diff cleanly.
            let mut entries: Vec<(String, serde_json::Value)> =
                m.into_iter().map(|(k, v)| (k, whole_numbers(v))).collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            serde_json::Value::Object(entries.into_iter().collect())
        }
        other => other,
    }
}

/// YAML for a test, with keys in reading order (id and title first, steps last).
pub fn serialize_test(t: &TestCase) -> Result<String, serde_yaml_ng::Error> {
    let mut v = serde_json::to_value(t).map_err(<serde_yaml_ng::Error as serde::ser::Error>::custom)?;
    if let serde_json::Value::Object(map) = &mut v {
        if let Some(serde_json::Value::Array(steps)) = map.remove("steps") {
            map.insert(
                "steps".into(),
                serde_json::Value::Array(steps.into_iter().map(reorder_step).collect()),
            );
        }
        if let Some(custom) = map.remove("custom") {
            let steps = map.remove("steps");
            map.insert("custom".into(), whole_numbers(custom));
            if let Some(steps) = steps {
                map.insert("steps".into(), steps);
            }
        }
    }
    serde_yaml_ng::to_string(&reorder(v, TEST_KEYS))
}

/// Stable content hash (FNV-1a 64) used to detect edits made outside the app.
pub fn revision(text: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

pub fn now_rfc3339() -> String {
    humantime::format_rfc3339_seconds(std::time::SystemTime::now()).to_string()
}

/// Write via a temp file + rename so a crash never leaves a half-written test.
pub(crate) fn write_atomic(path: &Path, text: &str) -> Result<(), ProjectError> {
    let io = |source| ProjectError::Io { path: path.to_path_buf(), source };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(io)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    std::fs::write(&tmp, text).map_err(io)?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io(e)
    })
}

/// File-name friendly slug: "Sign in (valid)" -> "sign-in-valid".
pub fn slug(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let s = out.trim_end_matches('-').chars().take(60).collect::<String>();
    if s.is_empty() { "test".into() } else { s }
}

pub(crate) fn rel_string(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .unwrap_or(p)
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

impl Project {
    /// Open a project folder and index its tests.
    pub fn open(root: impl AsRef<Path>) -> Result<Self, ProjectError> {
        let root = root.as_ref();
        let root =
            root.canonicalize().map_err(|source| ProjectError::Io { path: root.to_path_buf(), source })?;
        let manifest_path = root.join(MANIFEST_FILE);
        if !manifest_path.is_file() {
            return Err(ProjectError::NotAProject(root));
        }
        let manifest = parse_manifest(&manifest_path, &read(&manifest_path)?)?;
        let mut p = Self { root, manifest, tests: Vec::new() };
        p.ensure_data_dir()?;
        p.rescan();
        Ok(p)
    }

    /// Turn a folder (usually the app's own repo) into a project: writes
    /// `qastudio.yaml` and an empty `tests/` folder. Fails if it is one already.
    pub fn create(
        root: impl AsRef<Path>,
        name: &str,
        base_url: Option<&str>,
        web_server: Option<WebServer>,
    ) -> Result<Self, ProjectError> {
        let root = root.as_ref();
        let io = |source| ProjectError::Io { path: root.to_path_buf(), source };
        std::fs::create_dir_all(root).map_err(io)?;
        let manifest_path = root.join(MANIFEST_FILE);
        if manifest_path.exists() {
            return Err(invalid(&manifest_path, "this folder is already a QA Studio project"));
        }
        let name = name.trim();
        if name.is_empty() {
            return Err(invalid(&manifest_path, "the project needs a name"));
        }
        std::fs::create_dir_all(root.join(TESTS_DIR)).map_err(io)?;
        let manifest: ProjectManifest = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1,
            "name": name,
            "baseUrl": base_url.map(str::trim).filter(|u| !u.is_empty()),
            "webServer": web_server,
            "defaults": { "timeoutMs": 5000, "screenshots": "onFailure" },
        }))
        .map_err(|e| invalid(&manifest_path, e.to_string()))?;
        let mut p = Self { root: root.to_path_buf(), manifest: manifest.clone(), tests: Vec::new() };
        p.save_manifest(manifest)?;
        Self::open(root)
    }

    pub fn data_dir(&self) -> PathBuf {
        self.root.join(DATA_DIR)
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir().join("qastudio.db")
    }

    pub fn artifacts_dir(&self) -> PathBuf {
        self.data_dir().join("artifacts")
    }

    pub fn baselines_dir(&self) -> PathBuf {
        self.root.join("baselines")
    }

    pub fn reports_dir(&self) -> PathBuf {
        self.data_dir().join("reports")
    }

    /// Match non-archived test ids selected by a `TestPlan` (ids, folders, or tags; all if empty).
    pub fn plan_test_ids(&self, plan: &qa_protocol::TestPlan) -> Vec<String> {
        let has_filter = !plan.test_ids.is_empty() || !plan.folders.is_empty() || !plan.tags.is_empty();
        self.tests
            .iter()
            .filter(|t| !t.archived && t.error.is_none())
            .filter(|t| {
                if !has_filter {
                    return true;
                }
                let id_ok = plan.test_ids.iter().any(|id| id == &t.id);
                let folder_ok = plan.folders.iter().any(|f| {
                    let suite = t.folders.join("/");
                    suite == *f || suite.starts_with(&format!("{f}/"))
                });
                let tag_ok = plan.tags.iter().any(|tag| t.tags.iter().any(|tt| tt == tag));
                id_ok || folder_ok || tag_ok
            })
            .map(|t| t.id.clone())
            .collect()
    }

    pub fn auth_dir(&self) -> PathBuf {
        self.data_dir().join("auth")
    }

    pub fn auth_path(&self, name: &str) -> PathBuf {
        let safe: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .take(64)
            .collect();
        let stem = if safe.is_empty() { "default".into() } else { safe };
        self.auth_dir().join(format!("{stem}.json"))
    }

    pub fn list_auth_profiles(&self) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(self.auth_dir()) else { return Vec::new() };
        let mut names: Vec<String> = entries
            .filter_map(Result::ok)
            .filter_map(|e| {
                let p = e.path();
                (p.extension().and_then(|s| s.to_str()) == Some("json"))
                    .then(|| p.file_stem().map(|s| s.to_string_lossy().to_string()))
                    .flatten()
            })
            .collect();
        names.sort();
        names
    }

    pub fn delete_auth_profile(&self, name: &str) -> Result<(), ProjectError> {
        let path = self.auth_path(name);
        if path.exists() {
            std::fs::remove_file(&path).map_err(|source| ProjectError::Io { path, source })?;
        }
        Ok(())
    }

    /// Create `.qastudio/` with a self-ignoring `.gitignore`.
    fn ensure_data_dir(&self) -> Result<(), ProjectError> {
        let dir = self.data_dir();
        let io = |source| ProjectError::Io { path: dir.clone(), source };
        std::fs::create_dir_all(&dir).map_err(io)?;
        let gi = dir.join(".gitignore");
        if !gi.exists() {
            std::fs::write(&gi, "# QA Studio local data (run history, artifacts)\n*\n").map_err(io)?;
        }
        Ok(())
    }

    /// Re-read every test file. Broken files are kept as entries with `error` set.
    pub fn rescan(&mut self) {
        let tests_dir = self.root.join(TESTS_DIR);
        let mut files: Vec<PathBuf> = walkdir::WalkDir::new(&tests_dir)
            .follow_links(false)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file() && e.file_name().to_string_lossy().ends_with(TEST_SUFFIX))
            .map(walkdir::DirEntry::into_path)
            .collect();
        files.sort();

        let mut entries = Vec::with_capacity(files.len());
        let mut ids: HashMap<String, String> = HashMap::new();
        for file in files {
            let rel = rel_string(&self.root, &file);
            let folders: Vec<String> = file
                .parent()
                .map(|p| rel_string(&tests_dir, p))
                .filter(|s| !s.is_empty())
                .map(|s| s.split('/').map(String::from).collect())
                .unwrap_or_default();
            let stem =
                file.file_name().map(|n| n.to_string_lossy().trim_end_matches(TEST_SUFFIX).to_string());
            let mut entry = match read(&file).and_then(|t| parse_test(&file, &t)) {
                Ok(t) => TestEntry {
                    id: t.id.clone(),
                    title: t.title.clone(),
                    path: rel.clone(),
                    folders,
                    tags: t.tags.clone(),
                    priority: t.priority.as_ref().map(wire_name),
                    kind: t.type_.as_ref().map_or_else(|| "automated".into(), wire_name),
                    step_count: u32::try_from(t.steps.len()).unwrap_or(u32::MAX),
                    requirements: t.requirements.clone(),
                    owner: t.owner.clone(),
                    archived: t.archived == Some(true),
                    custom: custom_display(&t),
                    error: None,
                },
                Err(e) => TestEntry {
                    id: format!("invalid:{rel}"),
                    title: stem.unwrap_or_else(|| rel.clone()),
                    path: rel.clone(),
                    folders,
                    tags: vec![],
                    priority: None,
                    kind: "automated".into(),
                    step_count: 0,
                    requirements: vec![],
                    owner: None,
                    archived: false,
                    custom: Default::default(),
                    error: Some(e.to_string()),
                },
            };
            if entry.error.is_none()
                && let Some(other) = ids.insert(entry.id.clone(), rel.clone())
            {
                entry.error = Some(format!("duplicate id {} (also used by {other})", entry.id));
                entry.id = format!("duplicate:{rel}");
            }
            entries.push(entry);
        }
        self.tests = entries;
    }

    pub fn entry(&self, id: &str) -> Result<&TestEntry, ProjectError> {
        self.tests.iter().find(|t| t.id == id).ok_or_else(|| ProjectError::TestNotFound(id.into()))
    }

    /// Load the full test case for a listed entry (re-reads the file).
    pub fn load_test(&self, id: &str) -> Result<(TestEntry, TestCase), ProjectError> {
        let entry = self.entry(id)?.clone();
        if let Some(e) = &entry.error {
            return Err(invalid(&self.root.join(&entry.path), e.clone()));
        }
        let path = self.root.join(&entry.path);
        let case = parse_test(&path, &read(&path)?)?;
        Ok((entry, case))
    }

    /// Load a test with the revision of its file (pass it back to `save_test`).
    pub fn load_test_with_revision(&self, id: &str) -> Result<(TestEntry, TestCase, String), ProjectError> {
        let entry = self.entry(id)?.clone();
        let path = self.root.join(&entry.path);
        let text = read(&path)?;
        if let Some(e) = &entry.error {
            return Err(invalid(&path, e.clone()));
        }
        let case = parse_test(&path, &text)?;
        Ok((entry, case, revision(&text)))
    }

    /// Save an edited test over its file. Fails with `Conflict` if the file changed
    /// since `expected_revision` was read. Returns the new revision.
    pub fn save_test(
        &mut self,
        id: &str,
        mut case: TestCase,
        expected_revision: Option<&str>,
        user: &str,
    ) -> Result<String, ProjectError> {
        let entry = self.entry(id)?.clone();
        let path = self.root.join(&entry.path);
        if let Some(expected) = expected_revision {
            let current = read(&path)?;
            if revision(&current) != expected {
                return Err(ProjectError::Conflict(path));
            }
        }
        if case.id != id && self.tests.iter().any(|t| t.id == case.id) {
            return Err(ProjectError::DuplicateId(case.id));
        }
        case.updated_by = Some(user.to_string());
        case.updated_at = Some(now_rfc3339());
        let text = serialize_test(&case).map_err(|e| invalid(&path, e.to_string()))?;
        // Validate exactly what will be written.
        parse_test(&path, &text)?;
        write_atomic(&path, &text)?;
        self.rescan();
        Ok(revision(&text))
    }

    /// Next free `TC-NNNN` id.
    pub fn next_id(&self) -> String {
        let max = self
            .tests
            .iter()
            .filter_map(|t| t.id.strip_prefix("TC-").and_then(|n| n.parse::<u32>().ok()))
            .max()
            .unwrap_or(0);
        format!("TC-{:04}", max + 1)
    }

    /// Create a new test file under `tests/<folders>/`. Returns its entry.
    pub fn create_test(
        &mut self,
        folders: &[String],
        title: &str,
        steps: Vec<qa_protocol::Step>,
        tags: Vec<String>,
        user: &str,
    ) -> Result<TestEntry, ProjectError> {
        let mut dir = self.root.join(TESTS_DIR);
        for f in folders {
            let ok = !f.is_empty() && f != "." && f != ".." && !f.contains(['/', '\\']);
            if !ok {
                return Err(invalid(&dir, format!("invalid folder name {f:?}")));
            }
            dir.push(f);
        }
        let base = slug(title);
        let mut path = dir.join(format!("{base}{TEST_SUFFIX}"));
        let mut n = 2;
        while path.exists() {
            path = dir.join(format!("{base}-{n}{TEST_SUFFIX}"));
            n += 1;
        }
        let id = self.next_id();
        let now = now_rfc3339();
        let case: TestCase = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1,
            "id": id,
            "title": title,
            "type": "automated",
            "tags": tags,
            "createdBy": user,
            "createdAt": now,
            "steps": steps,
        }))
        .map_err(|e| invalid(&path, e.to_string()))?;
        let text = serialize_test(&case).map_err(|e| invalid(&path, e.to_string()))?;
        parse_test(&path, &text)?;
        write_atomic(&path, &text)?;
        self.rescan();
        self.entry(&id).cloned()
    }

    /// Replace the manifest (environments, variables… edited in the app) and write it.
    /// Keys keep a reading order; YAML comments in the file are not preserved.
    pub fn save_manifest(&mut self, manifest: ProjectManifest) -> Result<(), ProjectError> {
        const KEYS: &[&str] = &[
            "schemaVersion",
            "name",
            "baseUrl",
            "webServer",
            "defaults",
            "variables",
            "environments",
            "customFields",
            "requirements",
            "mocks",
            "plans",
            "notifications",
            "tracker",
        ];
        let path = self.root.join(MANIFEST_FILE);
        let mut v = serde_json::to_value(&manifest).map_err(|e| invalid(&path, e.to_string()))?;
        if let serde_json::Value::Object(map) = &mut v
            && let Some(serde_json::Value::Array(envs)) = map.remove("environments")
        {
            let envs =
                envs.into_iter().map(|e| reorder(e, &["name", "baseUrl", "variables", "secrets"])).collect();
            map.insert("environments".into(), serde_json::Value::Array(envs));
        }
        let v = reorder(v, KEYS);
        let text = serde_yaml_ng::to_string(&v).map_err(|e| invalid(&path, e.to_string()))?;
        parse_manifest(&path, &text)?;
        write_atomic(&path, &text)?;
        self.manifest = manifest;
        Ok(())
    }

    /// Whether a test is runnable as automation (manual tests are not).
    pub fn is_manual(case: &TestCase) -> bool {
        matches!(case.type_, Some(TestKind::Manual))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_a_project_in_an_existing_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("my-app");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("package.json"), "{}").unwrap();
        let ws: WebServer = serde_json::from_value(
            serde_json::json!({"command": "npm run dev", "url": "http://localhost:3000"}),
        )
        .unwrap();
        let p = Project::create(&root, " My app ", Some("http://localhost:3000"), Some(ws)).unwrap();
        assert_eq!(p.manifest.name, "My app");
        assert_eq!(p.manifest.base_url.as_deref(), Some("http://localhost:3000"));
        assert_eq!(p.manifest.web_server.as_ref().map(|w| w.command.as_str()), Some("npm run dev"));
        assert!(root.join(TESTS_DIR).is_dir());
        let text = std::fs::read_to_string(root.join(MANIFEST_FILE)).unwrap();
        assert!(
            text.starts_with("schemaVersion: 1\nname: My app\nbaseUrl: http://localhost:3000\nwebServer:\n"),
            "{text}"
        );
        assert!(Project::create(&root, "Again", None, None).is_err(), "already a project");
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    const OK: &str = "schemaVersion: 1\nid: TC-1\ntitle: Login works\ntags: [smoke]\npriority: high\nsteps:\n  - id: s1\n    action: navigate\n    value: /login.html\n  - id: s2\n    action: click\n    target: { by: role, role: button, name: Sign in }\n";

    #[test]
    fn scans_tests_and_reports_problems() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, MANIFEST_FILE, "schemaVersion: 1\nname: Demo\nbaseUrl: http://localhost\n");
        write(root, "tests/auth/login/ok.test.yaml", OK);
        write(root, "tests/auth/zz-dup.test.yaml", &OK.replace("Login works", "Dup"));
        write(
            root,
            "tests/broken.test.yaml",
            "schemaVersion: 1\nid: TC-9\ntitle: x\nsteps:\n  - id: s1\n    action: clik\n",
        );
        write(root, "tests/typo.test.yaml", "schemaVersion: 1\nid: TC-8\ntitle: x\nstep: []\n");
        write(root, "tests/notes.md", "ignored");

        let p = Project::open(root).unwrap();
        assert_eq!(p.manifest.name, "Demo");
        assert!(root.join(".qastudio/.gitignore").exists());
        assert_eq!(p.tests.len(), 4);

        let ok = p.entry("TC-1").unwrap();
        assert_eq!(ok.folders, vec!["auth", "login"]);
        assert_eq!((ok.step_count, ok.priority.as_deref(), ok.kind.as_str()), (2, Some("high"), "automated"));

        let dup = p.tests.iter().find(|t| t.path.ends_with("zz-dup.test.yaml")).unwrap();
        assert!(dup.error.as_deref().unwrap().contains("duplicate id TC-1"));
        let broken = p.tests.iter().find(|t| t.path.ends_with("broken.test.yaml")).unwrap();
        assert!(broken.error.as_deref().unwrap().contains("clik"), "{:?}", broken.error);
        let typo = p.tests.iter().find(|t| t.path.ends_with("typo.test.yaml")).unwrap();
        assert!(typo.error.is_some(), "unknown fields are rejected");

        let (_, case) = p.load_test("TC-1").unwrap();
        assert_eq!(case.steps.len(), 2);
        assert!(matches!(p.load_test("nope"), Err(ProjectError::TestNotFound(_))));
        assert!(p.load_test(&broken.id).is_err());
    }

    #[test]
    fn rejects_non_projects_newer_schemas_and_duplicate_step_ids() {
        let dir = tempfile::tempdir().unwrap();
        assert!(matches!(Project::open(dir.path()), Err(ProjectError::NotAProject(_))));
        let p = Path::new("t.test.yaml");
        assert!(parse_test(p, &OK.replace("schemaVersion: 1", "schemaVersion: 9")).is_err());
        assert!(parse_test(p, &OK.replace("id: s2", "id: s1")).unwrap_err().to_string().contains("step id"));
    }

    #[test]
    fn creates_and_saves_tests_with_conflict_detection() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, MANIFEST_FILE, "schemaVersion: 1\nname: Demo\n");
        write(root, "tests/auth/ok.test.yaml", &OK.replace("TC-1", "TC-0007"));
        let mut p = Project::open(root).unwrap();
        assert_eq!(p.next_id(), "TC-0008");

        let e = p
            .create_test(
                &["auth".into(), "new".into()],
                "Sign in (valid)!",
                vec![],
                vec!["wip".into()],
                "ada",
            )
            .unwrap();
        assert_eq!((e.id.as_str(), e.path.as_str()), ("TC-0008", "tests/auth/new/sign-in-valid.test.yaml"));
        let again =
            p.create_test(&["auth".into(), "new".into()], "Sign in (valid)!", vec![], vec![], "ada").unwrap();
        assert_eq!(again.path, "tests/auth/new/sign-in-valid-2.test.yaml");
        assert!(p.create_test(&["..".into()], "x", vec![], vec![], "a").is_err());

        let (_, mut case, rev) = p.load_test_with_revision("TC-0008").unwrap();
        assert_eq!(case.created_by.as_deref(), Some("ada"));
        case.steps.push(
            serde_json::from_value(serde_json::json!({"id": "s1", "action": "navigate", "value": "/"}))
                .unwrap(),
        );
        let rev2 = p.save_test("TC-0008", case.clone(), Some(&rev), "grace").unwrap();
        assert_ne!(rev, rev2);
        let (entry, saved, rev3) = p.load_test_with_revision("TC-0008").unwrap();
        assert_eq!(
            (entry.step_count, saved.updated_by.as_deref(), rev3.as_str()),
            (1, Some("grace"), rev2.as_str())
        );

        // Stale revision: someone edited the file meanwhile.
        assert!(matches!(
            p.save_test("TC-0008", case.clone(), Some(&rev), "x"),
            Err(ProjectError::Conflict(_))
        ));
        // Taking another test's id is refused.
        let mut dup = case;
        dup.id = "TC-0007".into();
        assert!(matches!(p.save_test("TC-0008", dup, None, "x"), Err(ProjectError::DuplicateId(_))));
        assert_eq!(slug("  "), "test");
    }

    #[test]
    fn serializes_keys_in_reading_order() {
        let t = parse_test(Path::new("x"), OK).unwrap();
        let yaml = serialize_test(&t).unwrap();
        assert!(yaml.starts_with("schemaVersion: 1\nid: TC-1\ntitle: Login works\npriority: high\ntags:\n- smoke\nsteps:\n- id: s1\n  action: navigate\n"), "{yaml}");
        assert!(yaml.contains("  target:\n    by: role\n    role: button\n    name: Sign in\n"), "{yaml}");
    }

    #[test]
    fn custom_numbers_stay_integers_in_yaml() {
        let yaml = OK.replace("steps:", "custom:\n  points: 3\n  ratio: 0.5\n  team: payments\nsteps:");
        let t = parse_test(Path::new("x"), &yaml).unwrap();
        let out = serialize_test(&t).unwrap();
        assert!(out.contains("custom:\n  points: 3\n  ratio: 0.5\n  team: payments\n"), "{out}");
    }

    #[test]
    fn saves_manifest_with_environments() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), MANIFEST_FILE, "schemaVersion: 1\nname: P\nbaseUrl: http://a\n");
        let mut p = Project::open(dir.path()).unwrap();
        let mut m = p.manifest.clone();
        m.environments = serde_json::from_value(serde_json::json!([
            {"name": "qa", "baseUrl": "https://qa.example", "variables": {"user": "ada"}, "secrets": ["password"]}
        ]))
        .unwrap();
        m.variables.insert("greeting".into(), "hi".into());
        p.save_manifest(m).unwrap();
        let text = std::fs::read_to_string(dir.path().join(MANIFEST_FILE)).unwrap();
        assert!(text.starts_with("schemaVersion: 1\nname: P\nbaseUrl: http://a\nvariables:\n  greeting: hi\nenvironments:\n- name: qa\n"), "{text}");
        assert_eq!(Project::open(dir.path()).unwrap().manifest.environments[0].secrets, vec!["password"]);
    }

    #[test]
    fn yaml_round_trip_preserves_the_test() {
        let t = parse_test(Path::new("x"), OK).unwrap();
        let again = parse_test(Path::new("x"), &serialize_test(&t).unwrap()).unwrap();
        assert_eq!(serde_json::to_value(&t).unwrap(), serde_json::to_value(&again).unwrap());
    }
}
