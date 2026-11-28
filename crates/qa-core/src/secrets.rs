//! Secrets live in the OS keychain (macOS Keychain, Windows Credential Manager,
//! Secret Service on Linux), never in project files.

use std::collections::HashMap;
use std::sync::Mutex;

pub const SERVICE: &str = "dev.qastudio.app";

#[derive(Debug, thiserror::Error)]
#[error("keychain: {0}")]
pub struct SecretError(String);

pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, key: &str, value: &str) -> Result<(), SecretError>;
    fn delete(&self, key: &str) -> Result<(), SecretError>;
}

/// Key for a secret of an environment in a project (projects are told apart by path).
pub fn secret_key(project_root: &std::path::Path, env: &str, name: &str) -> String {
    let id = crate::project::revision(&project_root.to_string_lossy());
    format!("{}:{env}:{name}", &id[..12])
}

pub struct KeychainStore;

impl SecretStore for KeychainStore {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        let entry = keyring::Entry::new(SERVICE, key).map_err(|e| SecretError(e.to_string()))?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(SecretError(e.to_string())),
        }
    }
    fn set(&self, key: &str, value: &str) -> Result<(), SecretError> {
        keyring::Entry::new(SERVICE, key)
            .and_then(|e| e.set_password(value))
            .map_err(|e| SecretError(e.to_string()))
    }
    fn delete(&self, key: &str) -> Result<(), SecretError> {
        match keyring::Entry::new(SERVICE, key).and_then(|e| e.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(SecretError(e.to_string())),
        }
    }
}

/// In-memory store for tests and the CLI's `--secret` overrides.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        Ok(self.0.lock().map_err(|e| SecretError(e.to_string()))?.get(key).cloned())
    }
    fn set(&self, key: &str, value: &str) -> Result<(), SecretError> {
        self.0.lock().map_err(|e| SecretError(e.to_string()))?.insert(key.into(), value.into());
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<(), SecretError> {
        self.0.lock().map_err(|e| SecretError(e.to_string()))?.remove(key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_per_project_env_and_name() {
        let a = secret_key(std::path::Path::new("/p/one"), "qa", "pw");
        assert_ne!(a, secret_key(std::path::Path::new("/p/two"), "qa", "pw"));
        assert!(a.ends_with(":qa:pw"));
        let m = MemoryStore::default();
        m.set(&a, "s3cret").unwrap();
        assert_eq!(m.get(&a).unwrap().as_deref(), Some("s3cret"));
        m.delete(&a).unwrap();
        assert_eq!(m.get(&a).unwrap(), None);
    }
}
