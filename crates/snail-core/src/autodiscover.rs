//! Guessing IMAP/SMTP settings from an email address. Only the domain leaves the machine: it is
//! looked up in Mozilla's public ISP database (the one Thunderbird uses).

use std::time::Duration;

use quick_xml::Reader;
use quick_xml::events::Event;

use crate::Core;
use crate::error::{Error, Result};
use crate::models::{Security, ServerGuess, ServerSettings};

const ISPDB: &str = "https://autoconfig.thunderbird.net/v1.1/";

const GOOGLE_DOMAINS: &[&str] = &["gmail.com", "googlemail.com"];

#[derive(Debug, Default, Clone)]
struct Server {
    host: String,
    port: u16,
    socket: String,
    username: String,
}

/// Parses an ISPDB clientConfig document: the first IMAP incoming and SMTP outgoing servers.
fn parse_ispdb(xml: &str) -> Option<(Server, Server)> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut imap: Option<Server> = None;
    let mut smtp: Option<Server> = None;
    let mut current: Option<(bool, Server)> = None;
    let mut field = String::new();
    loop {
        match reader.read_event().ok()? {
            Event::Start(e) => {
                let name = e.name().as_ref().to_string();
                if name == "incomingServer" || name == "outgoingServer" {
                    let ty = e
                        .attributes()
                        .flatten()
                        .find(|a| a.key.as_ref() == "type")
                        .map(|a| a.value.to_string())
                        .unwrap_or_default();
                    let wanted = (name == "incomingServer" && ty == "imap" && imap.is_none())
                        || (name == "outgoingServer" && ty == "smtp" && smtp.is_none());
                    current = wanted.then(|| (name == "incomingServer", Server::default()));
                }
                field = name;
            }
            Event::Text(t) => {
                if let Some((_, s)) = current.as_mut() {
                    let v = t.xml10_content().trim().to_string();
                    match field.as_str() {
                        "hostname" => s.host = v,
                        "port" => s.port = v.parse().unwrap_or(0),
                        "socketType" => s.socket = v,
                        "username" => s.username = v,
                        _ => {}
                    }
                }
            }
            Event::End(e) => {
                let name = e.name().as_ref().to_string();
                if (name == "incomingServer" || name == "outgoingServer")
                    && let Some((incoming, s)) = current.take()
                {
                    if incoming { imap = Some(s) } else { smtp = Some(s) }
                }
                field.clear();
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Some((imap?, smtp?))
}

fn settings_from(s: &Server, email: &str, local: &str, domain: &str) -> ServerSettings {
    let username = s
        .username
        .replace("%EMAILADDRESS%", email)
        .replace("%EMAILLOCALPART%", local)
        .replace("%EMAILDOMAIN%", domain);
    ServerSettings {
        host: s.host.replace("%EMAILDOMAIN%", domain),
        port: s.port,
        security: match s.socket.as_str() {
            "SSL" => Security::Tls,
            "STARTTLS" => Security::Starttls,
            _ => Security::Tls,
        },
        username: if username.is_empty() { email.to_string() } else { username },
    }
}

impl Core {
    pub async fn detect_imap(&self, email: &str) -> Result<ServerGuess> {
        let email = email.trim();
        let (local, domain) = email
            .rsplit_once('@')
            .filter(|(l, d)| !l.is_empty() && d.contains('.'))
            .ok_or_else(|| Error::Invalid("Enter a valid email address".into()))?;
        let domain = domain.to_ascii_lowercase();

        let fetched = async {
            let resp = self.http.get(format!("{ISPDB}{domain}")).timeout(Duration::from_secs(8)).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            parse_ispdb(&resp.text().await.ok()?)
        }
        .await;

        if let Some((imap, smtp)) = fetched {
            let google_hosted = GOOGLE_DOMAINS.contains(&domain.as_str()) || imap.host.ends_with("gmail.com");
            return Ok(ServerGuess {
                imap: settings_from(&imap, email, local, &domain),
                smtp: settings_from(&smtp, email, local, &domain),
                source: "ispdb".into(),
                google_hosted,
            });
        }
        Ok(ServerGuess {
            imap: ServerSettings { host: format!("imap.{domain}"), port: 993, security: Security::Tls, username: email.into() },
            smtp: ServerSettings { host: format!("smtp.{domain}"), port: 465, security: Security::Tls, username: email.into() },
            source: "guess".into(),
            google_hosted: GOOGLE_DOMAINS.contains(&domain.as_str()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ispdb_document() {
        let xml = r#"<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="fastmail.com">
    <incomingServer type="pop3"><hostname>pop.fastmail.com</hostname><port>995</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></incomingServer>
    <incomingServer type="imap"><hostname>imap.fastmail.com</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></incomingServer>
    <outgoingServer type="smtp"><hostname>smtp.fastmail.com</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILLOCALPART%</username></outgoingServer>
  </emailProvider>
</clientConfig>"#;
        let (imap, smtp) = parse_ispdb(xml).unwrap();
        let i = settings_from(&imap, "a@fastmail.com", "a", "fastmail.com");
        let s = settings_from(&smtp, "a@fastmail.com", "a", "fastmail.com");
        assert_eq!((i.host.as_str(), i.port, i.security), ("imap.fastmail.com", 993, Security::Tls));
        assert_eq!(i.username, "a@fastmail.com");
        assert_eq!((s.host.as_str(), s.port, s.security), ("smtp.fastmail.com", 587, Security::Starttls));
        assert_eq!(s.username, "a");
    }
}
