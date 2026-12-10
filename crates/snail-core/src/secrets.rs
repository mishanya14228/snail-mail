//! Secret storage for passwords and OAuth refresh tokens.
//!
//! Bundled builds use the macOS Keychain. Development runs (`tauri dev`, the CLI) use a JSON file
//! readable only by the user, so rebuilding an unsigned binary does not trigger Keychain prompts.
//! Each account has exactly one secret item, keyed by the account id.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

pub const KEYCHAIN_SERVICE: &str = "Snail Mail";

pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>>;
    fn set(&self, key: &str, value: &str) -> Result<()>;
    fn delete(&self, key: &str) -> Result<()>;
    fn describe(&self) -> &'static str;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretStoreKind {
    Keychain,
    File,
}

impl std::str::FromStr for SecretStoreKind {
    type Err = Error;
    fn from_str(s: &str) -> Result<Self> {
        match s.to_ascii_lowercase().as_str() {
            "keychain" => Ok(Self::Keychain),
            "file" => Ok(Self::File),
            other => Err(Error::Invalid(format!("unknown secret store '{other}'"))),
        }
    }
}

pub fn open_store(kind: SecretStoreKind, file_path: PathBuf) -> Result<Arc<dyn SecretStore>> {
    match kind {
        SecretStoreKind::File => Ok(Arc::new(FileStore::new(file_path))),
        SecretStoreKind::Keychain => keychain_store(),
    }
}

#[cfg(target_os = "macos")]
fn keychain_store() -> Result<Arc<dyn SecretStore>> {
    Ok(Arc::new(KeychainStore::new()?))
}

#[cfg(not(target_os = "macos"))]
fn keychain_store() -> Result<Arc<dyn SecretStore>> {
    Err(Error::Secret("the system keychain is only supported on macOS so far".into()))
}

/// What is stored per account.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AccountSecret {
    /// IMAP password (or app password).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// SMTP password when it differs from the IMAP one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smtp_password: Option<String>,
    /// Google OAuth refresh token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
}

pub fn load_account_secret(store: &dyn SecretStore, account_id: &str) -> Result<Option<AccountSecret>> {
    match store.get(&account_key(account_id))? {
        Some(raw) => Ok(Some(serde_json::from_str(&raw)?)),
        None => Ok(None),
    }
}

pub fn save_account_secret(store: &dyn SecretStore, account_id: &str, secret: &AccountSecret) -> Result<()> {
    store.set(&account_key(account_id), &serde_json::to_string(secret)?)
}

pub fn delete_account_secret(store: &dyn SecretStore, account_id: &str) -> Result<()> {
    store.delete(&account_key(account_id))
}

fn account_key(account_id: &str) -> String {
    format!("account:{account_id}")
}

// ---------------------------------------------------------------------------------------------
// File store

pub struct FileStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl FileStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path, lock: Mutex::new(()) }
    }

    fn load(&self) -> Result<BTreeMap<String, String>> {
        match std::fs::read(&self.path) {
            Ok(bytes) if bytes.is_empty() => Ok(BTreeMap::new()),
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e.into()),
        }
    }

    fn save(&self, map: &BTreeMap<String, String>) -> Result<()> {
        let tmp = self.path.with_extension("json.tmp");
        let data = serde_json::to_vec_pretty(map)?;
        write_private(&tmp, &data)?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }
}

#[cfg(unix)]
fn write_private(path: &std::path::Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(data)?;
    f.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
fn write_private(path: &std::path::Path, data: &[u8]) -> Result<()> {
    std::fs::write(path, data)?;
    Ok(())
}

impl SecretStore for FileStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let _g = self.lock.lock().expect("secret file lock poisoned");
        Ok(self.load()?.get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        let _g = self.lock.lock().expect("secret file lock poisoned");
        let mut map = self.load()?;
        map.insert(key.to_string(), value.to_string());
        self.save(&map)
    }

    fn delete(&self, key: &str) -> Result<()> {
        let _g = self.lock.lock().expect("secret file lock poisoned");
        let mut map = self.load()?;
        if map.remove(key).is_some() {
            self.save(&map)?;
        }
        Ok(())
    }

    fn describe(&self) -> &'static str {
        "file"
    }
}

// ---------------------------------------------------------------------------------------------
// macOS Keychain

#[cfg(target_os = "macos")]
pub struct KeychainStore {
    store: Arc<keyring_core::CredentialStore>,
}

#[cfg(target_os = "macos")]
impl KeychainStore {
    pub fn new() -> Result<Self> {
        let store = apple_native_keyring_store::keychain::Store::new().map_err(|e| Error::Secret(e.to_string()))?;
        Ok(Self { store })
    }

    fn entry(&self, key: &str) -> Result<keyring_core::Entry> {
        keyring_core::Entry::new_in_store(&self.store, KEYCHAIN_SERVICE, key).map_err(|e| Error::Secret(e.to_string()))
    }
}

#[cfg(target_os = "macos")]
impl SecretStore for KeychainStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        match self.entry(key)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(e) => Err(Error::Secret(e.to_string())),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        self.entry(key)?.set_password(value).map_err(|e| Error::Secret(e.to_string()))
    }

    fn delete(&self, key: &str) -> Result<()> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(e) => Err(Error::Secret(e.to_string())),
        }
    }

    fn describe(&self) -> &'static str {
        "keychain"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_store_round_trip_and_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let store = FileStore::new(path.clone());
        assert_eq!(store.get("a").unwrap(), None);
        let secret = AccountSecret { password: Some("pw".into()), ..Default::default() };
        save_account_secret(&store, "acc1", &secret).unwrap();
        let loaded = load_account_secret(&store, "acc1").unwrap().unwrap();
        assert_eq!(loaded.password.as_deref(), Some("pw"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        delete_account_secret(&store, "acc1").unwrap();
        assert!(load_account_secret(&store, "acc1").unwrap().is_none());
    }
}
