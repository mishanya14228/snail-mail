use std::path::{Path, PathBuf};

/// Layout of everything Snail keeps on disk under one data directory.
#[derive(Debug, Clone)]
pub struct DataPaths {
    root: PathBuf,
}

impl DataPaths {
    pub fn new(root: impl Into<PathBuf>) -> std::io::Result<Self> {
        let root = root.into();
        std::fs::create_dir_all(&root)?;
        let paths = Self { root };
        std::fs::create_dir_all(paths.raw_root())?;
        std::fs::create_dir_all(paths.attachments_dir())?;
        Ok(paths)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn database(&self) -> PathBuf {
        self.root.join("snail.db")
    }

    /// File-based secret store, used for development runs instead of the macOS Keychain.
    pub fn secrets_file(&self) -> PathBuf {
        self.root.join("secrets.json")
    }

    pub fn raw_root(&self) -> PathBuf {
        self.root.join("messages")
    }

    /// Where the full RFC 822 source of a message is cached.
    pub fn raw_message(&self, account_id: &str, message_id: i64) -> PathBuf {
        self.raw_root().join(account_id).join(format!("{message_id}.eml"))
    }

    pub fn account_raw_dir(&self, account_id: &str) -> PathBuf {
        self.raw_root().join(account_id)
    }

    /// Unix socket the MCP server listens on while it is turned on.
    pub fn mcp_socket(&self) -> PathBuf {
        self.root.join("mcp.sock")
    }

    /// Attachments the user opened are written here before handing them to the system.
    pub fn attachments_dir(&self) -> PathBuf {
        self.root.join("attachments")
    }
}
