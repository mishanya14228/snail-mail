//! Google OAuth 2.0 for installed apps: authorization code + PKCE with a loopback redirect
//! (http://127.0.0.1:<random port>), as Google documents for desktop clients.

use std::time::Duration;

use base64::Engine as _;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::error::{Error, Result};

pub const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

/// Gmail over IMAP/SMTP, full calendar access, and the user's address and name.
pub const SCOPES: &[&str] = &[
    "https://mail.google.com/",
    "https://www.googleapis.com/auth/calendar",
    "openid",
    "email",
    "profile",
];

/// How long to wait for the user to finish signing in.
const AUTH_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Clone)]
pub struct GoogleClient {
    pub client_id: String,
    pub client_secret: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Tokens {
    pub access_token: String,
    /// Unix seconds.
    pub expires_at: i64,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Identity {
    pub email: String,
    pub name: Option<String>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    expires_in: Option<i64>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

fn random_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Runs the browser sign-in. `open_url` must open the URL in the user's browser.
/// Resolves when Google redirects back, or with `Cancelled` if `cancel` fires.
pub async fn authorize(
    http: &reqwest::Client,
    client: &GoogleClient,
    login_hint: Option<&str>,
    open_url: &(dyn Fn(&str) -> Result<()> + Send + Sync),
    cancel: oneshot::Receiver<()>,
) -> Result<(Tokens, Identity)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let verifier = random_token();
    let state = uuid::Uuid::new_v4().simple().to_string();

    let mut url = url::Url::parse(AUTH_URL).expect("static url");
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("client_id", &client.client_id)
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", &SCOPES.join(" "))
            .append_pair("code_challenge", &pkce_challenge(&verifier))
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", &state)
            .append_pair("access_type", "offline")
            // Always show consent so Google returns a refresh token.
            .append_pair("prompt", "consent select_account");
        if let Some(hint) = login_hint {
            q.append_pair("login_hint", hint);
        }
    }
    open_url(url.as_str())?;

    let code = tokio::select! {
        r = tokio::time::timeout(AUTH_TIMEOUT, wait_for_code(&listener, &state)) => {
            r.map_err(|_| Error::Other("Google sign-in timed out".into()))??
        }
        _ = cancel => return Err(Error::Cancelled),
    };

    let mut form = vec![
        ("code", code.as_str()),
        ("client_id", client.client_id.as_str()),
        ("code_verifier", verifier.as_str()),
        ("grant_type", "authorization_code"),
        ("redirect_uri", redirect_uri.as_str()),
    ];
    if let Some(secret) = client.client_secret.as_deref() {
        form.push(("client_secret", secret));
    }
    let tokens = token_request(http, &form).await?;
    let identity = tokens
        .id_token
        .as_deref()
        .and_then(identity_from_id_token)
        .ok_or_else(|| Error::Other("Google did not return the account's email address".into()))?;
    if tokens.refresh_token.is_none() {
        return Err(Error::Other("Google did not return a refresh token; please try again".into()));
    }
    Ok((tokens, identity))
}

/// Exchanges a refresh token for a new access token. A revoked or expired refresh token
/// becomes [`Error::AuthRequired`].
pub async fn refresh(http: &reqwest::Client, client: &GoogleClient, refresh_token: &str) -> Result<Tokens> {
    let mut form = vec![
        ("client_id", client.client_id.as_str()),
        ("refresh_token", refresh_token),
        ("grant_type", "refresh_token"),
    ];
    if let Some(secret) = client.client_secret.as_deref() {
        form.push(("client_secret", secret));
    }
    token_request(http, &form).await
}

async fn token_request(http: &reqwest::Client, form: &[(&str, &str)]) -> Result<Tokens> {
    let resp = http.post(TOKEN_URL).form(form).send().await?;
    let status = resp.status();
    let body = resp.bytes().await?;
    if !status.is_success() {
        let err: Option<TokenError> = serde_json::from_slice(&body).ok();
        let (code, desc) = err
            .map(|e| (e.error, e.error_description.unwrap_or_default()))
            .unwrap_or_else(|| ("http_error".into(), String::from_utf8_lossy(&body).into_owned()));
        return Err(if code == "invalid_grant" {
            Error::AuthRequired(format!("Google sign-in expired or was revoked ({desc})"))
        } else if code == "invalid_client" || code == "unauthorized_client" {
            Error::Invalid(format!("Google rejected the OAuth client: {desc}"))
        } else {
            Error::Google { status: status.as_u16(), message: format!("{code}: {desc}") }
        });
    }
    let t: TokenResponse = serde_json::from_slice(&body)?;
    Ok(Tokens {
        access_token: t.access_token,
        expires_at: jiff::Timestamp::now().as_second() + t.expires_in.unwrap_or(3600),
        refresh_token: t.refresh_token,
        id_token: t.id_token,
    })
}

/// Reads the email and name claims from a Google ID token. It arrives directly from Google's
/// token endpoint over TLS, so its signature does not need checking here.
pub fn identity_from_id_token(id_token: &str) -> Option<Identity> {
    #[derive(Deserialize)]
    struct Claims {
        email: Option<String>,
        name: Option<String>,
    }
    let payload = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let claims: Claims = serde_json::from_slice(&bytes).ok()?;
    Some(Identity { email: claims.email?, name: claims.name })
}

async fn wait_for_code(listener: &TcpListener, state: &str) -> Result<String> {
    loop {
        let (mut sock, _) = listener.accept().await?;
        let mut buf = vec![0u8; 8192];
        let mut len = 0;
        // Read until the end of the request head.
        loop {
            let n = tokio::time::timeout(Duration::from_secs(10), sock.read(&mut buf[len..]))
                .await
                .map_err(|_| Error::Other("browser connection stalled".into()))??;
            if n == 0 {
                break;
            }
            len += n;
            if buf[..len].windows(4).any(|w| w == b"\r\n\r\n") || len == buf.len() {
                break;
            }
        }
        let head = String::from_utf8_lossy(&buf[..len]);
        let target = head.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/");
        let url = url::Url::parse(&format!("http://127.0.0.1{target}")).ok();
        let param = |name: &str| {
            url.as_ref()
                .and_then(|u| u.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned()))
        };

        let (code, error) = (param("code"), param("error"));
        if code.is_none() && error.is_none() {
            // favicon.ico and other stray requests.
            let _ = respond(&mut sock, 404, "Not found").await;
            continue;
        }
        if param("state").as_deref() != Some(state) {
            let _ = respond(&mut sock, 400, &page("Sign-in failed", "The response did not match this sign-in attempt. Please try again from Snail.")).await;
            return Err(Error::Other("OAuth state mismatch".into()));
        }
        if let Some(err) = error {
            let _ = respond(&mut sock, 200, &page("Sign-in cancelled", "You can close this tab and return to Snail.")).await;
            return Err(if err == "access_denied" { Error::Cancelled } else { Error::Other(format!("Google sign-in failed: {err}")) });
        }
        let _ = respond(&mut sock, 200, &page("You're signed in", "You can close this tab and return to Snail.")).await;
        return Ok(code.expect("checked above"));
    }
}

fn page(title: &str, text: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{font:15px -apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;color:#1d1d1f}}\
         .c{{text-align:center}}h1{{font-size:20px;margin:0 0 8px}}p{{color:#6b6b73;margin:0}}</style></head>\
         <body><div class=\"c\"><h1>{title}</h1><p>{text}</p></div></body></html>"
    )
}

async fn respond(sock: &mut tokio::net::TcpStream, status: u16, body: &str) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        _ => "Not Found",
    };
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    sock.write_all(resp.as_bytes()).await?;
    sock.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_base64url_sha256() {
        // Expected value computed independently: base64url(sha256(verifier)) without padding.
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mJ92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "ngF5GsXcbwljx6u133FFr3Xht9xooA_DuaX_3QwODtc"
        );
    }

    #[test]
    fn reads_identity_from_id_token() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(br#"{"email":"a@example.com","name":"Ann"}"#);
        let id = identity_from_id_token(&format!("h.{payload}.s")).unwrap();
        assert_eq!(id.email, "a@example.com");
        assert_eq!(id.name.as_deref(), Some("Ann"));
    }

    #[tokio::test]
    async fn loopback_receives_code_and_ignores_favicon() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let waiter = tokio::spawn(async move { wait_for_code(&listener, "st8").await });
        crate::install_crypto_provider();
        let http = reqwest::Client::new();
        crate::install_crypto_provider();
        let _ = http.get(format!("http://127.0.0.1:{port}/favicon.ico")).send().await;
        let resp = http.get(format!("http://127.0.0.1:{port}/?state=st8&code=abc")).send().await.unwrap();
        assert!(resp.status().is_success());
        assert_eq!(waiter.await.unwrap().unwrap(), "abc");
    }
}
