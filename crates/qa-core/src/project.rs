//! Project folders: `qastudio.yaml` + `tests/**/*.test.yaml`.
//!
//! Tests are human-readable YAML so they diff and merge well in Git. Run history,
//! results and artifacts live in `.qastudio/` (git-ignored automatically).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use qa_protocol::{ProjectManifest, TestCase, TestKind};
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
    /// Set when the file could not be loaded; the entry is then not runnable.
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Project {
    pub root: PathBuf,
    pub manifest: ProjectManifest,
    pub tests: Vec<TestEntry>,
}

fn invalid(path: &Path, message: impl Into<String>) -> ProjectError {
    ProjectError::Invalid { path: path.to_path_buf(), message: message.into() }
}

fn read(path: &Path) -> Result<String, ProjectError> {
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

pub fn serialize_test(t: &TestCase) -> Result<String, serde_yaml_ng::Error> {
    serde_yaml_ng::to_string(t)
}

fn rel_string(root: &Path, p: &Path) -> String {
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

    pub fn data_dir(&self) -> PathBuf {
        self.root.join(DATA_DIR)
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir().join("qastudio.db")
    }

    pub fn artifacts_dir(&self) -> PathBuf {
        self.data_dir().join("artifacts")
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

    /// Whether a test is runnable as automation (manual tests are not).
    pub fn is_manual(case: &TestCase) -> bool {
        matches!(case.type_, Some(TestKind::Manual))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn yaml_round_trip_preserves_the_test() {
        let t = parse_test(Path::new("x"), OK).unwrap();
        let again = parse_test(Path::new("x"), &serialize_test(&t).unwrap()).unwrap();
        assert_eq!(serde_json::to_value(&t).unwrap(), serde_json::to_value(&again).unwrap());
    }
}
