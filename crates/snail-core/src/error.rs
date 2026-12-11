use serde::{Serialize, Serializer};

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Every failure the core can report. Serialised to the frontend as `{ kind, message }`.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("file error: {0}")]
    Io(#[from] std::io::Error),
    #[error("network error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("data format error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("IMAP: {0}")]
    Imap(String),
    /// The server answered NO or BAD to a command: retrying the same command will not help.
    #[error("IMAP server refused: {0}")]
    ImapNo(String),
    #[error("SMTP: {0}")]
    Smtp(String),
    #[error("could not connect to {host}: {message}")]
    Connect { host: String, message: String },
    /// The account's credentials are missing, expired or revoked; the user must sign in again.
    #[error("sign-in required: {0}")]
    AuthRequired(String),
    /// The server rejected the user name or password.
    #[error("authentication failed: {0}")]
    AuthFailed(String),
    #[error("Google API error {status}: {message}")]
    Google { status: u16, message: String },
    #[error("not found: {0}")]
    NotFound(String),
    #[error("{0}")]
    Invalid(String),
    #[error("secret store: {0}")]
    Secret(String),
    #[error("cancelled")]
    Cancelled,
    #[error("{0}")]
    Other(String),
}

impl Error {
    pub fn kind(&self) -> &'static str {
        match self {
            Error::Db(_) => "db",
            Error::Io(_) => "io",
            Error::Http(_) => "network",
            Error::Json(_) => "format",
            Error::Imap(_) | Error::ImapNo(_) => "imap",
            Error::Smtp(_) => "smtp",
            Error::Connect { .. } => "connect",
            Error::AuthRequired(_) => "authRequired",
            Error::AuthFailed(_) => "authFailed",
            Error::Google { .. } => "google",
            Error::NotFound(_) => "notFound",
            Error::Invalid(_) => "invalid",
            Error::Secret(_) => "secret",
            Error::Cancelled => "cancelled",
            Error::Other(_) => "other",
        }
    }

    /// True for failures that a later retry may fix (network trouble, server hiccups).
    pub fn is_transient(&self) -> bool {
        match self {
            Error::Http(_) | Error::Connect { .. } | Error::Io(_) => true,
            Error::Imap(_) | Error::Smtp(_) => true,
            Error::Google { status, .. } => *status == 429 || *status >= 500,
            _ => false,
        }
    }

    pub fn imap(e: impl std::fmt::Display) -> Self {
        Error::Imap(e.to_string())
    }

    pub fn other(e: impl std::fmt::Display) -> Self {
        Error::Other(e.to_string())
    }
}

impl From<async_imap::error::Error> for Error {
    fn from(e: async_imap::error::Error) -> Self {
        use async_imap::error::Error as E;
        match e {
            E::Io(io) => Error::Io(io),
            // A temporary refusal is worth retrying, even when it mentions authentication.
            E::No(msg) if is_temporary_refusal(&msg) => Error::Imap(msg),
            E::No(msg) if looks_like_auth_failure(&msg) => Error::AuthFailed(msg),
            E::No(msg) | E::Bad(msg) => Error::ImapNo(msg),
            other => Error::Imap(other.to_string()),
        }
    }
}

impl From<lettre::transport::smtp::Error> for Error {
    fn from(e: lettre::transport::smtp::Error) -> Self {
        if e.status().map(|c| c.to_string().starts_with("535")).unwrap_or(false) {
            Error::AuthFailed(e.to_string())
        } else {
            Error::Smtp(e.to_string())
        }
    }
}

impl From<tokio::task::JoinError> for Error {
    fn from(e: tokio::task::JoinError) -> Self {
        Error::Other(format!("background task failed: {e}"))
    }
}

/// RFC 5530 response codes for refusals that say nothing about the credentials themselves,
/// such as Dovecot's `[UNAVAILABLE] Temporary authentication failure` while its password
/// backend is unreachable.
pub fn is_temporary_refusal(msg: &str) -> bool {
    let m = msg.to_ascii_uppercase();
    ["[UNAVAILABLE]", "[SERVERBUG]", "[INUSE]", "[LIMIT]"].iter().any(|code| m.contains(code))
        || m.contains("TEMPORARY AUTHENTICATION FAILURE")
        || m.contains("TRY AGAIN LATER")
}

fn looks_like_auth_failure(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("authenticat") || m.contains("invalid credentials") || m.contains("login")
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("Error", 2)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temporary_login_refusals_are_retried_not_treated_as_a_bad_password() {
        let no = |m: &str| Error::from(async_imap::error::Error::No(m.into()));
        let temp = no("[UNAVAILABLE] Temporary authentication failure. [f14d54a5eb5f:2026-12-11 06:42:29]");
        assert!(matches!(temp, Error::Imap(_)) && temp.is_transient(), "{temp:?}");
        assert!(matches!(no("[AUTHENTICATIONFAILED] Authentication failed."), Error::AuthFailed(_)));
        assert!(matches!(no("[SERVERBUG] Internal error occurred"), Error::Imap(_)));
    }
}
