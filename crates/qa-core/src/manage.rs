//! Test management on the project folder: folders, ordering, moving, cloning,
//! archiving, bulk edits and per-file Git history.
//!
//! Display order lives in `tests/<folder>/_folder.yaml` (`order: [names]`), so
//! reordering touches one small file instead of every test.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use qa_protocol::{CustomValue, FolderMeta, Priority, TestCase, TestKind};
use serde::{Deserialize, Serialize};

use crate::project::{
    Project, ProjectError, TEST_SUFFIX, TESTS_DIR, invalid, now_rfc3339, parse_test, read, rel_string,
    serialize_test, slug, write_atomic,
};

pub const FOLDER_META: &str = "_folder.yaml";

/// A folder under `tests/`, including empty ones.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub folders: Vec<String>,
    pub description: Option<String>,
    /// Display order of children (file and folder names); others follow by name.
    pub order: Vec<String>,
}

/// Fields to change on many tests at once. `None` leaves a field alone.
#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct BulkPatch {
    pub priority: Option<String>,
    pub kind: Option<String>,
    /// Empty string clears the owner.
    pub owner: Option<String>,
    #[serde(default)]
    pub add_tags: Vec<String>,
    #[serde(default)]
    pub remove_tags: Vec<String>,
    pub archived: Option<bool>,
    /// Custom field values to set (as text; numbers/booleans are parsed by field type).
    #[serde(default)]
    pub set_custom: BTreeMap<String, String>,
    #[serde(default)]
    pub clear_custom: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SheetImportReport {
    pub created: Vec<String>,
    pub updated: Vec<String>,
    pub warnings: Vec<String>,
}

fn custom_value(defs: &[qa_protocol::CustomFieldDef], key: &str, v: &str) -> Option<CustomValue> {
    let kind = defs.iter().find(|d| d.key == key).map(|d| crate::model::wire_name(&d.type_));
    match kind.as_deref() {
        Some("number") => v.parse::<f64>().ok().map(CustomValue::Number),
        Some("boolean") => {
            Some(CustomValue::Boolean(matches!(v.to_lowercase().as_str(), "true" | "yes" | "1" | "y")))
        }
        _ => Some(CustomValue::String(v.to_string())),
    }
}

fn manual_steps(steps: &[crate::sheets::SheetStep]) -> Result<Vec<qa_protocol::Step>, serde_json::Error> {
    steps
        .iter()
        .enumerate()
        .map(|(i, s)| {
            serde_json::from_value(serde_json::json!({
                "id": format!("s{}", i + 1),
                "action": "manual",
                "description": s.text,
                "expected": s.expected,
            }))
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub hash: String,
    pub author: String,
    pub date: String,
    pub message: String,
}

fn check_name(dir: &Path, name: &str) -> Result<(), ProjectError> {
    let ok = !name.trim().is_empty()
        && name != "."
        && name != ".."
        && !name.starts_with('_')
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':']);
    if ok { Ok(()) } else { Err(invalid(dir, format!("invalid folder name {name:?}"))) }
}

fn file_name(rel: &str) -> String {
    rel.rsplit('/').next().unwrap_or(rel).to_string()
}

impl Project {
    fn folder_dir(&self, folders: &[String]) -> Result<PathBuf, ProjectError> {
        let mut dir = self.root.join(TESTS_DIR);
        for f in folders {
            check_name(&dir, f)?;
            dir.push(f);
        }
        Ok(dir)
    }

    fn read_meta(dir: &Path) -> FolderMeta {
        std::fs::read_to_string(dir.join(FOLDER_META))
            .ok()
            .and_then(|t| serde_yaml_ng::from_str::<FolderMeta>(&t).ok())
            .unwrap_or(FolderMeta { description: None, order: vec![] })
    }

    fn write_meta(dir: &Path, meta: &FolderMeta) -> Result<(), ProjectError> {
        let path = dir.join(FOLDER_META);
        if meta.description.is_none() && meta.order.is_empty() {
            if path.exists() {
                std::fs::remove_file(&path).map_err(|source| ProjectError::Io { path, source })?;
            }
            return Ok(());
        }
        let text = serde_yaml_ng::to_string(meta).map_err(|e| invalid(&path, e.to_string()))?;
        write_atomic(&path, &text)
    }

    /// All folders under `tests/` (depth-first, sorted by name), with their metadata.
    pub fn folders(&self) -> Vec<FolderEntry> {
        let root = self.root.join(TESTS_DIR);
        let mut out = vec![];
        let mut dirs: Vec<PathBuf> = walkdir::WalkDir::new(&root)
            .min_depth(0)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_dir())
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .map(walkdir::DirEntry::into_path)
            .collect();
        dirs.sort();
        for d in dirs {
            let rel = rel_string(&root, &d);
            let folders: Vec<String> =
                if rel.is_empty() || d == root { vec![] } else { rel.split('/').map(String::from).collect() };
            let meta = Self::read_meta(&d);
            out.push(FolderEntry { folders, description: meta.description, order: meta.order });
        }
        out
    }

    pub fn create_folder(&mut self, parent: &[String], name: &str) -> Result<Vec<String>, ProjectError> {
        let dir = self.folder_dir(parent)?;
        check_name(&dir, name)?;
        let path = dir.join(name);
        if path.exists() {
            return Err(invalid(&path, "a folder with this name already exists"));
        }
        std::fs::create_dir_all(&path).map_err(|source| ProjectError::Io { path: path.clone(), source })?;
        let mut v = parent.to_vec();
        v.push(name.to_string());
        Ok(v)
    }

    pub fn rename_folder(&mut self, folders: &[String], new_name: &str) -> Result<Vec<String>, ProjectError> {
        let Some((old, parent)) = folders.split_last() else {
            return Err(invalid(&self.root, "cannot rename the tests/ root"));
        };
        let from = self.folder_dir(folders)?;
        let parent_dir = self.folder_dir(parent)?;
        check_name(&parent_dir, new_name)?;
        let to = parent_dir.join(new_name);
        if to.exists() {
            return Err(invalid(&to, "a folder with this name already exists"));
        }
        std::fs::rename(&from, &to).map_err(|source| ProjectError::Io { path: from.clone(), source })?;
        let mut meta = Self::read_meta(&parent_dir);
        for n in &mut meta.order {
            if n == old {
                *n = new_name.to_string();
            }
        }
        Self::write_meta(&parent_dir, &meta)?;
        self.rescan();
        let mut v = parent.to_vec();
        v.push(new_name.to_string());
        Ok(v)
    }

    /// Delete a folder that contains no tests (sub-folders must be empty too).
    pub fn delete_folder(&mut self, folders: &[String]) -> Result<(), ProjectError> {
        if folders.is_empty() {
            return Err(invalid(&self.root, "cannot delete the tests/ root"));
        }
        let dir = self.folder_dir(folders)?;
        let has_tests = walkdir::WalkDir::new(&dir)
            .into_iter()
            .filter_map(Result::ok)
            .any(|e| e.file_type().is_file() && e.file_name().to_string_lossy().ends_with(TEST_SUFFIX));
        if has_tests {
            return Err(invalid(&dir, "folder is not empty: move or delete its tests first"));
        }
        std::fs::remove_dir_all(&dir).map_err(|source| ProjectError::Io { path: dir.clone(), source })?;
        self.rescan();
        Ok(())
    }

    /// Set the display order of a folder's children (file / folder names).
    pub fn reorder(&mut self, folders: &[String], order: Vec<String>) -> Result<(), ProjectError> {
        let dir = self.folder_dir(folders)?;
        let mut meta = Self::read_meta(&dir);
        meta.order = order;
        Self::write_meta(&dir, &meta)
    }

    pub fn set_folder_description(
        &mut self,
        folders: &[String],
        description: Option<String>,
    ) -> Result<(), ProjectError> {
        let dir = self.folder_dir(folders)?;
        let mut meta = Self::read_meta(&dir);
        meta.description = description.filter(|d| !d.trim().is_empty());
        Self::write_meta(&dir, &meta)
    }

    /// Move tests into another folder (files keep their names; clashes get a suffix).
    pub fn move_tests(&mut self, ids: &[String], dest: &[String]) -> Result<(), ProjectError> {
        let dest_dir = self.folder_dir(dest)?;
        std::fs::create_dir_all(&dest_dir)
            .map_err(|source| ProjectError::Io { path: dest_dir.clone(), source })?;
        for id in ids {
            let entry = self.entry(id)?.clone();
            let from = self.root.join(&entry.path);
            if from.parent() == Some(dest_dir.as_path()) {
                continue;
            }
            let name = file_name(&entry.path);
            let stem = name.trim_end_matches(TEST_SUFFIX).to_string();
            let mut to = dest_dir.join(&name);
            let mut n = 2;
            while to.exists() {
                to = dest_dir.join(format!("{stem}-{n}{TEST_SUFFIX}"));
                n += 1;
            }
            std::fs::rename(&from, &to).map_err(|source| ProjectError::Io { path: from.clone(), source })?;
            if let Some(src_dir) = from.parent() {
                let mut meta = Self::read_meta(src_dir);
                meta.order.retain(|x| x != &name);
                Self::write_meta(src_dir, &meta)?;
            }
        }
        self.rescan();
        Ok(())
    }

    /// Copy a test into the same folder with a new id. Returns the new id.
    pub fn clone_test(&mut self, id: &str, user: &str) -> Result<String, ProjectError> {
        let (entry, mut case, _) = self.load_test_with_revision(id)?;
        let new_id = self.next_id();
        case.id = new_id.clone();
        case.title = format!("Copy of {}", case.title);
        case.created_by = Some(user.to_string());
        case.created_at = Some(now_rfc3339());
        case.updated_by = None;
        case.updated_at = None;
        let dir = self
            .root
            .join(&entry.path)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| self.root.join(TESTS_DIR));
        let base = slug(&case.title);
        let mut path = dir.join(format!("{base}{TEST_SUFFIX}"));
        let mut n = 2;
        while path.exists() {
            path = dir.join(format!("{base}-{n}{TEST_SUFFIX}"));
            n += 1;
        }
        let text = serialize_test(&case).map_err(|e| invalid(&path, e.to_string()))?;
        parse_test(&path, &text)?;
        write_atomic(&path, &text)?;
        // Place the copy right after the original.
        let mut meta = Self::read_meta(&dir);
        let orig = file_name(&entry.path);
        let copy = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if let Some(i) = meta.order.iter().position(|x| x == &orig) {
            meta.order.insert(i + 1, copy);
            Self::write_meta(&dir, &meta)?;
        }
        self.rescan();
        Ok(new_id)
    }

    /// Apply the same changes to several tests. Returns how many files changed.
    pub fn bulk_update(
        &mut self,
        ids: &[String],
        patch: &BulkPatch,
        user: &str,
    ) -> Result<usize, ProjectError> {
        let defs = self.manifest.custom_fields.clone();
        let mut changed = 0;
        for id in ids {
            let entry = self.entry(id)?.clone();
            let path = self.root.join(&entry.path);
            let text = read(&path)?;
            let mut case: TestCase = parse_test(&path, &text)?;
            let before = serde_json::to_value(&case).map_err(|e| invalid(&path, e.to_string()))?;
            if let Some(p) = &patch.priority {
                case.priority = if p.is_empty() {
                    None
                } else {
                    Some(
                        serde_json::from_value::<Priority>(serde_json::Value::String(p.clone()))
                            .map_err(|e| invalid(&path, e.to_string()))?,
                    )
                };
            }
            if let Some(k) = &patch.kind {
                case.type_ = Some(
                    serde_json::from_value::<TestKind>(serde_json::Value::String(k.clone()))
                        .map_err(|e| invalid(&path, e.to_string()))?,
                );
            }
            if let Some(o) = &patch.owner {
                case.owner = Some(o.trim().to_string()).filter(|o| !o.is_empty());
            }
            for t in &patch.add_tags {
                let t = t.trim();
                if !t.is_empty() && !case.tags.iter().any(|x| x == t) {
                    case.tags.push(t.to_string());
                }
            }
            case.tags.retain(|t| !patch.remove_tags.contains(t));
            if let Some(a) = patch.archived {
                case.archived = a.then_some(true);
            }
            for (k, v) in &patch.set_custom {
                let def = defs.iter().find(|d| &d.key == k);
                let value = match def.map(|d| crate::model::wire_name(&d.type_)).as_deref() {
                    Some("number") => v
                        .parse::<f64>()
                        .map(CustomValue::Number)
                        .map_err(|_| invalid(&path, format!("{k}: {v:?} is not a number")))?,
                    Some("boolean") => {
                        CustomValue::Boolean(matches!(v.to_lowercase().as_str(), "true" | "yes" | "1"))
                    }
                    _ => CustomValue::String(v.clone()),
                };
                case.custom.insert(k.clone(), value);
            }
            for k in &patch.clear_custom {
                case.custom.remove(k);
            }
            if serde_json::to_value(&case).map_err(|e| invalid(&path, e.to_string()))? == before {
                continue;
            }
            case.updated_by = Some(user.to_string());
            case.updated_at = Some(now_rfc3339());
            let out = serialize_test(&case).map_err(|e| invalid(&path, e.to_string()))?;
            parse_test(&path, &out)?;
            write_atomic(&path, &out)?;
            changed += 1;
        }
        self.rescan();
        Ok(changed)
    }

    /// Apply tests read from a spreadsheet. Ids that exist update those tests
    /// (metadata always; steps only for manual tests); the rest become new tests.
    pub fn apply_sheet(
        &mut self,
        items: Vec<crate::sheets::SheetTest>,
        default_folders: &[String],
        user: &str,
    ) -> Result<SheetImportReport, ProjectError> {
        let defs = self.manifest.custom_fields.clone();
        let mut report = SheetImportReport::default();
        for item in items {
            let existing = item.id.as_ref().and_then(|id| self.entry(id).ok().cloned());
            if let Some(entry) = existing.filter(|e| e.error.is_none()) {
                let path = self.root.join(&entry.path);
                let mut case = parse_test(&path, &read(&path)?)?;
                case.title = item.title.clone();
                if let Some(p) = &item.priority {
                    case.priority = serde_json::from_value(serde_json::Value::String(p.clone())).ok();
                }
                if !item.tags.is_empty() {
                    case.tags = item.tags.clone();
                }
                if !item.requirements.is_empty() {
                    case.requirements = item.requirements.clone();
                }
                if item.owner.is_some() {
                    case.owner = item.owner.clone();
                }
                if item.description.is_some() {
                    case.description = item.description.clone();
                }
                if item.preconditions.is_some() {
                    case.preconditions = item.preconditions.clone();
                }
                for (k, v) in &item.custom {
                    if let Some(cv) = custom_value(&defs, k, v) {
                        case.custom.insert(k.clone(), cv);
                    }
                }
                if !item.steps.is_empty() {
                    if Self::is_manual(&case) {
                        case.steps = manual_steps(&item.steps).map_err(|e| invalid(&path, e.to_string()))?;
                    } else {
                        report.warnings.push(format!(
                            "{}: steps of an automated test are not changed by imports",
                            entry.id
                        ));
                    }
                }
                case.updated_by = Some(user.to_string());
                case.updated_at = Some(now_rfc3339());
                let text = serialize_test(&case).map_err(|e| invalid(&path, e.to_string()))?;
                parse_test(&path, &text)?;
                write_atomic(&path, &text)?;
                report.updated.push(entry.id.clone());
                self.rescan();
                continue;
            }
            if let Some(id) = &item.id {
                report.warnings.push(format!("{id}: not in this project; created as a new test"));
            }
            let folders =
                if item.folders.is_empty() { default_folders.to_vec() } else { item.folders.clone() };
            for f in &folders {
                check_name(&self.root, f)?;
            }
            let steps = manual_steps(&item.steps).map_err(|e| invalid(&self.root, e.to_string()))?;
            let entry = self.create_test(&folders, &item.title, steps, item.tags.clone(), user)?;
            // Fill the remaining metadata.
            let path = self.root.join(&entry.path);
            let mut case = parse_test(&path, &read(&path)?)?;
            case.type_ = Some(
                serde_json::from_value(serde_json::Value::String(
                    item.kind.clone().unwrap_or_else(|| "manual".into()),
                ))
                .unwrap_or(TestKind::Manual),
            );
            case.priority = item
                .priority
                .as_ref()
                .and_then(|p| serde_json::from_value(serde_json::Value::String(p.clone())).ok());
            case.requirements = item.requirements.clone();
            case.owner = item.owner.clone();
            case.description = item.description.clone();
            case.preconditions = item.preconditions.clone();
            for (k, v) in &item.custom {
                if let Some(cv) = custom_value(&defs, k, v) {
                    case.custom.insert(k.clone(), cv);
                }
            }
            let text = serialize_test(&case).map_err(|e| invalid(&path, e.to_string()))?;
            parse_test(&path, &text)?;
            write_atomic(&path, &text)?;
            report.created.push(entry.id.clone());
            self.rescan();
        }
        Ok(report)
    }

    /// Git history of a test file (empty if the project is not in a Git repo).
    pub fn history(&self, id: &str) -> Result<Vec<Revision>, ProjectError> {
        let entry = self.entry(id)?;
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.root)
            .args(["log", "--follow", "--format=%H%x1f%an%x1f%aI%x1f%s", "-n", "100", "--"])
            .arg(&entry.path)
            .output();
        let Ok(out) = out else { return Ok(vec![]) };
        if !out.status.success() {
            return Ok(vec![]);
        }
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| {
                let mut p = l.split('\u{1f}');
                Some(Revision {
                    hash: p.next()?.to_string(),
                    author: p.next()?.to_string(),
                    date: p.next()?.to_string(),
                    message: p.next().unwrap_or("").to_string(),
                })
            })
            .collect())
    }

    /// File content at a revision ("WORKING" = current file on disk).
    pub fn file_at(&self, id: &str, hash: &str) -> Result<String, ProjectError> {
        let entry = self.entry(id)?.clone();
        if hash == "WORKING" {
            return read(&self.root.join(&entry.path));
        }
        if !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(invalid(&self.root, "invalid revision"));
        }
        // The file may have been renamed since: ask git for the path at that commit.
        let path_at = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.root)
            .args(["log", "--follow", "--name-only", "--format=%H", "--"])
            .arg(&entry.path)
            .output()
            .ok()
            .and_then(|o| {
                let text = String::from_utf8_lossy(&o.stdout).to_string();
                let mut lines = text.lines().filter(|l| !l.is_empty());
                while let Some(l) = lines.next() {
                    if l == hash {
                        return lines.next().map(String::from);
                    }
                }
                None
            });
        let toplevel = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.root)
            .args(["rev-parse", "--show-prefix"])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        let spec = match path_at {
            Some(p) => format!("{hash}:{p}"),
            None => format!("{hash}:{toplevel}{}", entry.path),
        };
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.root)
            .args(["show", &spec])
            .output()
            .map_err(|source| ProjectError::Io { path: self.root.clone(), source })?;
        if !out.status.success() {
            return Err(invalid(&self.root, String::from_utf8_lossy(&out.stderr).trim().to_string()));
        }
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::MANIFEST_FILE;

    fn setup() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join(MANIFEST_FILE),
            "schemaVersion: 1\nname: P\ncustomFields:\n  - { key: points, label: Points, type: number }\n  - { key: team, label: Team, type: select, options: [a, b] }\n",
        )
        .unwrap();
        let mut p = Project::open(root).unwrap();
        p.create_test(&["auth".into()], "Login", vec![], vec!["smoke".into()], "ada").unwrap();
        p.create_test(&["auth".into()], "Logout", vec![], vec![], "ada").unwrap();
        (dir, p)
    }

    #[test]
    fn folders_create_rename_delete() {
        let (_d, mut p) = setup();
        let f = p.create_folder(&["auth".into()], "sso").unwrap();
        assert_eq!(f, vec!["auth", "sso"]);
        assert!(p.create_folder(&[], "_bad").is_err());
        assert!(p.create_folder(&["auth".into()], "sso").is_err());
        let names: Vec<Vec<String>> = p.folders().into_iter().map(|f| f.folders).collect();
        assert_eq!(names, vec![vec![], vec!["auth".to_string()], vec!["auth".into(), "sso".into()]]);
        p.reorder(&["auth".into()], vec!["sso".into(), "logout.test.yaml".into()]).unwrap();
        let renamed = p.rename_folder(&["auth".into(), "sso".into()], "oidc").unwrap();
        assert_eq!(renamed, vec!["auth", "oidc"]);
        let auth = p.folders().into_iter().find(|f| f.folders == vec!["auth"]).unwrap();
        assert_eq!(auth.order, vec!["oidc", "logout.test.yaml"]);
        assert!(p.delete_folder(&["auth".into()]).is_err(), "has tests");
        p.delete_folder(&["auth".into(), "oidc".into()]).unwrap();
        p.set_folder_description(&["auth".into()], Some("Sign-in flows".into())).unwrap();
        assert_eq!(p.folders()[1].description.as_deref(), Some("Sign-in flows"));
    }

    #[test]
    fn move_clone_and_archive() {
        let (_d, mut p) = setup();
        p.reorder(&["auth".into()], vec!["logout.test.yaml".into(), "login.test.yaml".into()]).unwrap();
        let copy = p.clone_test("TC-0001", "grace").unwrap();
        assert_eq!(copy, "TC-0003");
        let c = p.entry("TC-0003").unwrap();
        assert_eq!(
            (c.title.as_str(), c.path.as_str()),
            ("Copy of Login", "tests/auth/copy-of-login.test.yaml")
        );
        let auth = p.folders().into_iter().find(|f| f.folders == vec!["auth"]).unwrap();
        assert_eq!(auth.order, vec!["logout.test.yaml", "login.test.yaml", "copy-of-login.test.yaml"]);

        p.move_tests(&["TC-0001".into(), "TC-0003".into()], &["smoke".into()]).unwrap();
        assert_eq!(p.entry("TC-0001").unwrap().folders, vec!["smoke"]);
        let auth = p.folders().into_iter().find(|f| f.folders == vec!["auth"]).unwrap();
        assert_eq!(auth.order, vec!["logout.test.yaml"]);
        // Name clash on move gets a suffix.
        p.create_test(&["auth".into()], "Login", vec![], vec![], "x").unwrap();
        p.move_tests(&["TC-0004".into()], &["smoke".into()]).unwrap();
        assert_eq!(p.entry("TC-0004").unwrap().path, "tests/smoke/login-2.test.yaml");

        let n = p
            .bulk_update(
                &["TC-0001".into(), "TC-0002".into()],
                &BulkPatch {
                    priority: Some("high".into()),
                    owner: Some("qa-team".into()),
                    add_tags: vec!["regression".into()],
                    remove_tags: vec!["smoke".into()],
                    archived: Some(true),
                    set_custom: [
                        ("points".to_string(), "3".to_string()),
                        ("team".to_string(), "a".to_string()),
                    ]
                    .into(),
                    ..Default::default()
                },
                "grace",
            )
            .unwrap();
        assert_eq!(n, 2);
        let e = p.entry("TC-0001").unwrap();
        assert_eq!(e.tags, vec!["regression"]);
        assert_eq!(
            (e.priority.as_deref(), e.owner.as_deref(), e.archived),
            (Some("high"), Some("qa-team"), true)
        );
        assert_eq!(e.custom.get("points").map(String::as_str), Some("3"));
        // Same patch again changes nothing.
        let again = BulkPatch { priority: Some("high".into()), ..Default::default() };
        assert_eq!(p.bulk_update(&["TC-0001".into()], &again, "g").unwrap(), 0);
        let bad = BulkPatch {
            set_custom: [("points".to_string(), "many".to_string())].into(),
            ..Default::default()
        };
        assert!(p.bulk_update(&["TC-0001".into()], &bad, "g").is_err());
        let unarchive = BulkPatch { archived: Some(false), owner: Some(String::new()), ..Default::default() };
        p.bulk_update(&["TC-0001".into()], &unarchive, "g").unwrap();
        let e = p.entry("TC-0001").unwrap();
        assert_eq!((e.archived, e.owner.as_deref()), (false, None));
    }

    #[test]
    fn sheet_import_creates_and_updates() {
        let (d, mut p) = setup();
        let csv = d.path().join("in.csv");
        std::fs::write(
            &csv,
            "ID,Title,Folder,Type,Priority,Tags,Points,Step Description,Expected Result\n\
             TC-0001,Login (renamed),,,low,a; b,5,,\n\
             ,Checkout,shop,,,,,Add item,In cart\n\
             ,,,,,,,Pay,Receipt\n",
        )
        .unwrap();
        let defs = p.manifest.custom_fields.clone();
        let (items, w) = crate::sheets::import(&csv, &defs).unwrap();
        assert!(w.is_empty(), "{w:?}");
        let r = p.apply_sheet(items, &["imported".into()], "ada").unwrap();
        assert_eq!((r.updated, r.created), (vec!["TC-0001".to_string()], vec!["TC-0003".to_string()]));
        let e = p.entry("TC-0001").unwrap();
        assert_eq!(
            (e.title.as_str(), e.priority.as_deref(), e.tags.clone()),
            ("Login (renamed)", Some("low"), vec!["a".to_string(), "b".to_string()])
        );
        assert_eq!(e.custom.get("points").map(String::as_str), Some("5"));
        let (ne, nc) = p.load_test("TC-0003").unwrap();
        assert_eq!(
            (ne.folders.clone(), ne.kind.as_str(), nc.steps.len()),
            (vec!["shop".to_string()], "manual", 2)
        );
        assert_eq!(nc.steps[1].expected.as_deref(), Some("Receipt"));
    }

    #[test]
    fn git_history_and_file_at() {
        let (d, mut p) = setup();
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .arg("-C")
                .arg(d.path())
                .args(args)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        };
        if !git(&["init", "-q"]) {
            eprintln!("git not available; skipping");
            return;
        }
        git(&["-c", "user.name=T", "-c", "user.email=t@example.com", "add", "."]);
        git(&["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "first"]);
        let (_, mut case, rev) = p.load_test_with_revision("TC-0001").unwrap();
        case.title = "Login v2".into();
        p.save_test("TC-0001", case, Some(&rev), "t").unwrap();
        git(&["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qam", "second"]);
        let h = p.history("TC-0001").unwrap();
        assert_eq!(h.iter().map(|r| r.message.as_str()).collect::<Vec<_>>(), vec!["second", "first"]);
        assert!(p.file_at("TC-0001", &h[1].hash).unwrap().contains("title: Login\n"));
        assert!(p.file_at("TC-0001", "WORKING").unwrap().contains("title: Login v2"));
        assert!(p.file_at("TC-0001", "../etc").is_err());
    }
}
