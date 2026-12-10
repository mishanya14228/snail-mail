//! Sending mail over SMTP (lettre).

use std::time::Duration;

use base64::Engine as _;
use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};

use crate::error::{Error, Result};
use crate::models::{Address, Security, ServerSettings};

type Transport = AsyncSmtpTransport<Tokio1Executor>;

pub enum SmtpAuth {
    Password(String),
    XOAuth2(String),
}

fn transport(server: &ServerSettings, username: &str, auth: SmtpAuth) -> Result<Transport> {
    crate::install_crypto_provider();
    let tls_params = || {
        TlsParameters::new(server.host.clone()).map_err(|e| Error::Smtp(format!("TLS setup failed: {e}")))
    };
    let builder = Transport::builder_dangerous(server.host.clone())
        .port(server.port)
        .timeout(Some(Duration::from_secs(60)))
        .tls(match server.security {
            Security::Tls => Tls::Wrapper(tls_params()?),
            Security::Starttls => Tls::Required(tls_params()?),
            Security::None => Tls::None,
        });
    let builder = match auth {
        SmtpAuth::Password(p) => builder
            .credentials(Credentials::new(username.to_string(), p))
            .authentication(vec![Mechanism::Plain, Mechanism::Login]),
        SmtpAuth::XOAuth2(token) => builder
            .credentials(Credentials::new(username.to_string(), token))
            .authentication(vec![Mechanism::Xoauth2]),
    };
    Ok(builder.build())
}

/// Connects and logs in, without sending anything.
pub async fn test_login(server: &ServerSettings, password: &str) -> Result<()> {
    let t = transport(server, &server.username, SmtpAuth::Password(password.to_string()))?;
    match t.test_connection().await {
        Ok(true) => Ok(()),
        Ok(false) => Err(Error::Smtp(format!("could not connect to {}", server.host))),
        Err(e) => Err(e.into()),
    }
}

pub async fn send_raw(server: &ServerSettings, username: &str, auth: SmtpAuth, envelope: &lettre::address::Envelope, raw: &[u8]) -> Result<()> {
    let t = transport(server, username, auth)?;
    t.send_raw(envelope, raw).await?;
    Ok(())
}

fn mailbox(a: &Address) -> Result<Mailbox> {
    let email = a
        .email
        .trim()
        .parse::<lettre::Address>()
        .map_err(|_| Error::Invalid(format!("'{}' is not a valid email address", a.email)))?;
    Ok(Mailbox::new(a.name.clone().filter(|n| !n.trim().is_empty()), email))
}

pub struct OutgoingParts {
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    pub html: String,
    pub text: String,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub attachments: Vec<(String, String, Vec<u8>)>,
}

/// Builds the MIME message. Returns it with its Message-ID (without brackets).
pub fn build(parts: OutgoingParts) -> Result<(lettre::Message, String)> {
    if parts.to.is_empty() && parts.cc.is_empty() && parts.bcc.is_empty() {
        return Err(Error::Invalid("Add at least one recipient.".into()));
    }
    let domain = parts.from.email.rsplit('@').next().unwrap_or("snail.local").to_string();
    let message_id = format!("{}@{}", uuid::Uuid::new_v4().simple(), domain);

    let mut b = lettre::Message::builder()
        .from(mailbox(&parts.from)?)
        .subject(parts.subject.clone())
        .message_id(Some(format!("<{message_id}>")))
        .date_now()
        .user_agent(concat!("Snail/", env!("CARGO_PKG_VERSION")).to_string());
    for a in &parts.to {
        b = b.to(mailbox(a)?);
    }
    for a in &parts.cc {
        b = b.cc(mailbox(a)?);
    }
    for a in &parts.bcc {
        b = b.bcc(mailbox(a)?);
    }
    if let Some(irt) = &parts.in_reply_to {
        b = b.in_reply_to(format!("<{irt}>"));
    }
    if !parts.references.is_empty() {
        b = b.references(parts.references.iter().map(|r| format!("<{r}>")).collect::<Vec<_>>().join(" "));
    }

    let html_doc = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"></head><body>{}</body></html>",
        parts.html
    );
    let alternative = MultiPart::alternative()
        .singlepart(SinglePart::plain(parts.text.clone()))
        .singlepart(SinglePart::html(html_doc));
    let message = if parts.attachments.is_empty() {
        b.multipart(alternative)
    } else {
        let mut mixed = MultiPart::mixed().multipart(alternative);
        for (name, mime, data) in parts.attachments {
            let ct = ContentType::parse(&mime).unwrap_or(ContentType::parse("application/octet-stream").expect("static"));
            mixed = mixed.singlepart(Attachment::new(name).body(data, ct));
        }
        b.multipart(mixed)
    }
    .map_err(|e| Error::Invalid(format!("could not build the message: {e}")))?;
    Ok((message, message_id))
}

/// Reads a user-chosen attachment.
pub async fn load_attachment(a: &crate::models::OutgoingAttachment) -> Result<(String, String, Vec<u8>)> {
    let data = match (&a.path, &a.data_base64) {
        (Some(path), _) => tokio::fs::read(path).await?,
        (None, Some(b64)) => base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|_| Error::Invalid(format!("attachment '{}' is not valid base64", a.filename)))?,
        (None, None) => return Err(Error::Invalid(format!("attachment '{}' has no content", a.filename))),
    };
    let name = if a.filename.trim().is_empty() {
        a.path
            .as_deref()
            .and_then(|p| std::path::Path::new(p).file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "attachment".into())
    } else {
        a.filename.clone()
    };
    let mime = if a.mime_type.is_empty() { "application/octet-stream".to_string() } else { a.mime_type.clone() };
    Ok((super::mime::sanitize_filename(&name), mime, data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_reply_with_threading_headers() {
        let (msg, id) = build(OutgoingParts {
            from: Address { name: Some("Me".into()), email: "me@example.com".into() },
            to: vec![Address { name: None, email: "you@example.com".into() }],
            cc: vec![],
            bcc: vec![Address { name: None, email: "hidden@example.com".into() }],
            subject: "Re: Plans".into(),
            html: "<p>Sure</p>".into(),
            text: "Sure".into(),
            in_reply_to: Some("orig@example.com".into()),
            references: vec!["root@example.com".into(), "orig@example.com".into()],
            attachments: vec![("a.txt".into(), "text/plain".into(), b"hello".to_vec())],
        })
        .unwrap();
        let raw = String::from_utf8(msg.formatted()).unwrap();
        assert!(id.ends_with("@example.com"));
        assert!(raw.contains("In-Reply-To: <orig@example.com>"));
        assert!(raw.contains("References: <root@example.com> <orig@example.com>"));
        assert!(raw.contains("multipart/mixed"));
        assert!(raw.contains("multipart/alternative"));
        // Bcc goes in the envelope only.
        assert!(!raw.contains("hidden@example.com"));
        assert!(msg.envelope().to().iter().any(|a| a.to_string() == "hidden@example.com"));
    }

    #[test]
    fn rejects_no_recipients() {
        let err = build(OutgoingParts {
            from: Address { name: None, email: "me@example.com".into() },
            to: vec![],
            cc: vec![],
            bcc: vec![],
            subject: String::new(),
            html: String::new(),
            text: String::new(),
            in_reply_to: None,
            references: vec![],
            attachments: vec![],
        });
        assert!(matches!(err, Err(Error::Invalid(_))));
    }
}
