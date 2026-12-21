//! Snail core: storage, sync engines and domain logic, independent of any UI.

pub mod accounts;
pub mod autodiscover;
pub mod calendar;
pub mod db;
pub mod error;
pub mod events;
pub mod logos;
pub mod mail;
pub mod mcp;
pub mod models;
pub mod net;
pub mod oauth;
pub mod paths;
pub mod scheduler;
pub mod secrets;
pub mod settings;

use std::path::PathBuf;
use std::sync::{Arc, Once};

pub use error::{Error, Result};

use accounts::{PendingAuth, TokenCache};
use db::Db;
use events::{EventBus, EventSink};
use mail::pool::ImapPool;
use paths::DataPaths;
use scheduler::Scheduler;
use secrets::{SecretStore, SecretStoreKind};

/// How the host wants the core set up.
#[derive(Debug, Clone)]
pub struct CoreConfig {
    pub data_dir: PathBuf,
    pub secret_store: SecretStoreKind,
    /// Google Calendar API base URL; tests point it at a mock server.
    pub google_api_base: Option<String>,
}

impl CoreConfig {
    pub fn new(data_dir: PathBuf, secret_store: SecretStoreKind) -> Self {
        Self { data_dir, secret_store, google_api_base: None }
    }
}

/// Shared state behind every core operation. Cheap to clone.
#[derive(Clone)]
pub struct Core {
    inner: Arc<CoreInner>,
}

pub struct CoreInner {
    pub paths: DataPaths,
    pub db: Db,
    pub secrets: Arc<dyn SecretStore>,
    pub events: EventBus,
    pub http: reqwest::Client,
    pub google_api_base: String,
    pub(crate) tokens: TokenCache,
    pub(crate) pending_auth: PendingAuth,
    pub(crate) imap_pool: ImapPool,
    pub(crate) scheduler: Scheduler,
}

impl std::ops::Deref for Core {
    type Target = CoreInner;
    fn deref(&self) -> &CoreInner {
        &self.inner
    }
}

impl Core {
    /// Opens the data directory and database. Must run inside a tokio runtime.
    pub fn open(config: CoreConfig, sink: Arc<dyn EventSink>) -> Result<Self> {
        install_crypto_provider();
        let paths = DataPaths::new(&config.data_dir)?;
        let db = Db::open(&paths.database())?;
        let secrets = secrets::open_store(config.secret_store, paths.secrets_file())?;
        let events = EventBus::new(sink);
        let http = reqwest::Client::builder()
            .user_agent(concat!("Snail/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(std::time::Duration::from_secs(15))
            .timeout(std::time::Duration::from_secs(60))
            .build()?;
        tracing::info!(data_dir = %config.data_dir.display(), secrets = secrets.describe(), "core opened");
        Ok(Self {
            inner: Arc::new(CoreInner {
                paths,
                db,
                secrets,
                events,
                http,
                google_api_base: config
                    .google_api_base
                    .unwrap_or_else(|| calendar::google::API_BASE.to_string()),
                tokens: TokenCache::default(),
                pending_auth: PendingAuth::default(),
                imap_pool: ImapPool::default(),
                scheduler: Scheduler::default(),
            }),
        })
    }
}

/// rustls needs one process-wide crypto provider; Snail uses ring everywhere.
///
/// ring is deprecated in rustls only because it lacks post-quantum key exchange; it avoids
/// building aws-lc's C sources and is fine for IMAP, SMTP and HTTPS.
#[allow(deprecated)]
pub fn install_crypto_provider() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}
