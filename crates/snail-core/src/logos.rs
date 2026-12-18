//! Sender logos: the picture a sender's own domain publishes, shown in place of initials.
//!
//! For each domain that sends mail, Snail asks that domain only: first its BIMI record (a DNS
//! TXT record pointing at the brand's square SVG logo), then the icons its home page declares,
//! then the usual fixed paths. No third-party icon service is involved, and personal-mail
//! domains (gmail.com and the like) are skipped, since their logo says nothing about the sender.
//!
//! Downloads run in the background after mail syncs, never when a message is opened, so a
//! sender cannot tell when it was read. Results (including "nothing found") are cached in the
//! database and refreshed after a few weeks.

use std::collections::HashSet;
use std::net::{IpAddr, SocketAddr};
use std::sync::OnceLock;
use std::time::Duration;

use base64::Engine;
use futures::StreamExt;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use url::Url;

use crate::Core;
use crate::db::Priority;
use crate::error::{Error, Result};
use crate::events::ChangeSet;

const DAY: i64 = 86_400;
/// A logo found is checked again after this long.
const REFRESH_FOUND: i64 = 30 * DAY;
/// A domain with no logo is asked again after this long.
const REFRESH_NONE: i64 = 14 * DAY;
/// A domain that could not be reached (offline, timeout) is retried after this long.
const RETRY_FAILED: i64 = DAY;
/// Domains fetched per pass, and at once.
const PASS: usize = 16;
const AT_ONCE: usize = 4;
const MAX_IMAGE: usize = 256 * 1024;
const MAX_PAGE: usize = 512 * 1024;
/// How many image URLs to try per domain before giving up.
const MAX_TRIES: usize = 4;
/// Without new mail, look for missing logos this often anyway.
const IDLE_PASS_EVERY: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SenderLogo {
    /// A `data:` URL, ready for an `<img>`.
    pub data_url: String,
    /// The picture is a square meant to fill the avatar circle (BIMI, touch icons); otherwise it
    /// is an icon to show smaller, on white.
    pub full_bleed: bool,
}

/// Mail providers whose domain belongs to the provider, not the person writing.
const PERSONAL: &[&str] = &[
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com",
    "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
    "protonmail.com", "protonmail.ch", "pm.me", "gmx.com", "gmx.net", "gmx.de", "web.de", "mail.com",
    "mail.ru", "inbox.ru", "list.ru", "bk.ru", "yandex.ru", "yandex.com", "yandex.ua", "ya.ru",
    "rambler.ru", "ukr.net", "i.ua", "meta.ua", "fastmail.com", "fastmail.fm", "hey.com", "zoho.com",
    "zohomail.com", "tutanota.com", "tuta.io", "tutamail.com", "qq.com", "163.com", "126.com",
    "t-online.de", "orange.fr", "free.fr", "libero.it", "seznam.cz", "wp.pl", "o2.pl", "onet.pl",
    "naver.com", "daum.net",
];
/// Provider names that come with many country endings (yahoo.co.uk, hotmail.fr, …).
const PERSONAL_PREFIXES: &[&str] = &["yahoo.", "hotmail.", "outlook.", "live.", "gmx.", "yandex.", "aol."];

/// The registrable domain of an address or host (`no-reply@mail.example.co.uk` →
/// `example.co.uk`), or None when it is malformed or a personal-mail provider.
pub fn org_domain(address: &str) -> Option<String> {
    let host = address.rsplit('@').next()?.trim().trim_end_matches('.').to_ascii_lowercase();
    let valid = host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|l| {
            !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-')
                && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    if !valid || host.parse::<IpAddr>().is_ok() {
        return None;
    }
    let org = psl::domain_str(&host)?.to_string();
    if PERSONAL.contains(&org.as_str()) || PERSONAL_PREFIXES.iter().any(|p| org.starts_with(p)) {
        return None;
    }
    Some(org)
}

impl Core {
    /// The cached logo for the sender of `address`, if one was found and logos are on.
    pub async fn sender_logo(&self, address: &str) -> Result<Option<SenderLogo>> {
        let Some(domain) = org_domain(address) else { return Ok(None) };
        if !self.settings().await?.sender_logos {
            return Ok(None);
        }
        let row: Option<(String, Vec<u8>, bool)> = self
            .db
            .read(move |c| {
                Ok(c.query_row(
                    "SELECT mime, data, full_bleed FROM sender_logos
                     WHERE domain = ?1 AND mime IS NOT NULL AND data IS NOT NULL",
                    [&domain],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?)
            })
            .await?;
        Ok(row.map(|(mime, data, full_bleed)| SenderLogo {
            data_url: format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data)),
            full_bleed,
        }))
    }

    /// Downloads logos for up to [`PASS`] sender domains that have none cached (or are due a
    /// refresh), newest senders first. Returns how many domains were looked at.
    pub async fn refresh_logos(&self) -> Result<usize> {
        let now = crate::db::now_ts();
        let (domains, fresh): (Vec<String>, HashSet<String>) = self
            .db
            .read(move |c| {
                let mut st = c.prepare(
                    "SELECT lower(substr(from_email, instr(from_email, '@') + 1)) AS d, MAX(date) AS last
                     FROM messages WHERE from_email LIKE '%_@_%'
                     GROUP BY d ORDER BY last DESC LIMIT 5000",
                )?;
                let domains = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                let mut st = c.prepare("SELECT domain FROM sender_logos WHERE retry_at > ?1")?;
                let fresh = st.query_map([now], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<HashSet<_>>>()?;
                Ok((domains, fresh))
            })
            .await?;
        let mut seen = HashSet::new();
        let due: Vec<String> = domains
            .iter()
            .filter_map(|d| org_domain(d))
            .filter(|d| !fresh.contains(d) && seen.insert(d.clone()))
            .take(PASS)
            .collect();
        if due.is_empty() {
            return Ok(0);
        }

        let fetcher = Fetcher::new()?;
        let results: Vec<(String, Outcome)> = futures::stream::iter(due.into_iter().map(|d| {
            let fetcher = &fetcher;
            async move {
                let outcome = fetcher.logo(&d).await;
                (d, outcome)
            }
        }))
        .buffer_unordered(AT_ONCE)
        .collect()
        .await;

        let count = results.len();
        let found = results.iter().any(|(_, o)| matches!(o, Outcome::Found { .. }));
        self.db
            .write(Priority::Low, move |c| {
                for (domain, outcome) in results {
                    let (mime, data, full, retry) = match outcome {
                        Outcome::Found { mime, data, full_bleed } => (Some(mime), Some(data), full_bleed, REFRESH_FOUND),
                        Outcome::None => (None, None, false, REFRESH_NONE),
                        Outcome::Unreachable => (None, None, false, RETRY_FAILED),
                    };
                    // A refresh that fails keeps the logo already cached.
                    if mime.is_none() {
                        let updated = c.execute(
                            "UPDATE sender_logos SET retry_at = ?2 WHERE domain = ?1 AND mime IS NOT NULL",
                            params![domain, now + retry],
                        )?;
                        if updated > 0 {
                            continue;
                        }
                    }
                    c.execute(
                        "INSERT INTO sender_logos(domain, mime, data, full_bleed, fetched_at, retry_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT(domain) DO UPDATE SET mime = excluded.mime, data = excluded.data,
                           full_bleed = excluded.full_bleed, fetched_at = excluded.fetched_at,
                           retry_at = excluded.retry_at",
                        params![domain, mime, data, full, now, now + retry],
                    )?;
                }
                Ok(())
            })
            .await?;
        if found {
            self.events.changed(ChangeSet { logos: true, ..Default::default() });
        }
        Ok(count)
    }
}

/// Background task: fills in logos after each mail sync, and every half hour regardless.
pub(crate) async fn run(core: Core) {
    // Let the first sync go ahead of it.
    tokio::time::sleep(Duration::from_secs(20)).await;
    loop {
        if core.settings().await.map(|s| s.sender_logos).unwrap_or(false) {
            loop {
                match core.refresh_logos().await {
                    Ok(0) => break,
                    Ok(n) => tracing::debug!(domains = n, "sender logos refreshed"),
                    Err(e) => {
                        tracing::warn!("sender logos: {e}");
                        break;
                    }
                }
            }
        }
        tokio::select! {
            _ = core.scheduler.logo_wake.notified() => {}
            _ = tokio::time::sleep(IDLE_PASS_EVERY) => {}
        }
    }
}

#[derive(Debug)]
enum Outcome {
    Found { mime: String, data: Vec<u8>, full_bleed: bool },
    None,
    Unreachable,
}

struct Fetcher {
    http: reqwest::Client,
    dns: Option<hickory_resolver::TokioResolver>,
}

impl Fetcher {
    fn new() -> Result<Self> {
        static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
        let http = match HTTP.get() {
            Some(c) => c.clone(),
            None => {
                let client = reqwest::Client::builder()
                    .user_agent(concat!("Snail/", env!("CARGO_PKG_VERSION")))
                    .connect_timeout(Duration::from_secs(6))
                    .timeout(Duration::from_secs(12))
                    .dns_resolver(PublicOnly)
                    .redirect(reqwest::redirect::Policy::custom(|attempt| {
                        if attempt.previous().len() >= 5 {
                            attempt.error("too many redirects")
                        } else if safe_url(attempt.url()) {
                            attempt.follow()
                        } else {
                            attempt.stop()
                        }
                    }))
                    .build()?;
                HTTP.get_or_init(|| client).clone()
            }
        };
        // Without a resolver (no network config) logos still come from the home page.
        let dns = hickory_resolver::Resolver::builder_tokio().and_then(|b| b.build()).ok();
        Ok(Self { http, dns })
    }

    async fn logo(&self, domain: &str) -> Outcome {
        if let Some(found) = self.bimi(domain).await {
            return found;
        }
        let mut reached = false;
        let mut candidates = Vec::new();
        for base in [format!("https://{domain}/"), format!("https://www.{domain}/")] {
            let Ok(url) = Url::parse(&base) else { continue };
            match self.page(&url).await {
                Ok((final_url, html)) => {
                    reached = true;
                    candidates = icon_links(&html, &final_url);
                    if let Ok(fixed) = final_url.join("/apple-touch-icon.png") {
                        candidates.push(Candidate { url: fixed, full_bleed: true, score: 0 });
                    }
                    if let Ok(fixed) = final_url.join("/favicon.ico") {
                        candidates.push(Candidate { url: fixed, full_bleed: false, score: -1 });
                    }
                    break;
                }
                Err(e) => tracing::debug!(%url, "home page: {e}"),
            }
        }
        if !reached {
            return Outcome::Unreachable;
        }
        let mut tried = HashSet::new();
        for c in candidates {
            if tried.len() >= MAX_TRIES {
                break;
            }
            if !tried.insert(c.url.clone()) {
                continue;
            }
            if let Ok((mime, data)) = self.image(&c.url).await {
                // An SVG icon scales cleanly but is drawn for small sizes: show it on white.
                return Outcome::Found { mime, data, full_bleed: c.full_bleed };
            }
        }
        Outcome::None
    }

    async fn bimi(&self, domain: &str) -> Option<Outcome> {
        let dns = self.dns.as_ref()?;
        let lookup = dns.txt_lookup(format!("default._bimi.{domain}.")).await.ok()?;
        let record = lookup.answers().iter().find_map(|r| match &r.data {
            hickory_resolver::proto::rr::RData::TXT(txt) => {
                let text: String = txt.txt_data.iter().map(|s| String::from_utf8_lossy(s)).collect();
                text.trim_start().starts_with("v=BIMI1").then_some(text)
            }
            _ => None,
        })?;
        let url = Url::parse(&bimi_location(&record)?).ok()?;
        let (mime, data) = self.image(&url).await.ok()?;
        (mime == "image/svg+xml").then_some(Outcome::Found { mime, data, full_bleed: true })
    }

    async fn page(&self, url: &Url) -> Result<(Url, String)> {
        let resp = self.http.get(url.clone()).header("Accept", "text/html").send().await?;
        if !resp.status().is_success() {
            return Err(Error::Other(format!("HTTP {}", resp.status())));
        }
        let final_url = resp.url().clone();
        let body = read_capped(resp, MAX_PAGE, false).await?;
        Ok((final_url, String::from_utf8_lossy(&body).into_owned()))
    }

    async fn image(&self, url: &Url) -> Result<(String, Vec<u8>)> {
        if !safe_url(url) {
            return Err(Error::Other("not a public https address".into()));
        }
        let resp = self.http.get(url.clone()).header("Accept", "image/*").send().await?;
        if !resp.status().is_success() {
            return Err(Error::Other(format!("HTTP {}", resp.status())));
        }
        let data = read_capped(resp, MAX_IMAGE, true).await?;
        let mime = sniff_image(&data).ok_or_else(|| Error::Other("not an image".into()))?;
        Ok((mime.to_string(), data))
    }
}

/// Reads at most `cap` bytes. Too long: an error when `strict`, else the part read so far
/// (a home page only matters up to its `<head>`).
async fn read_capped(mut resp: reqwest::Response, cap: usize, strict: bool) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        out.extend_from_slice(&chunk);
        if out.len() > cap {
            if strict {
                return Err(Error::Other("too large".into()));
            }
            out.truncate(cap);
            break;
        }
    }
    Ok(out)
}

/// Only https, and only by name: a sender must not make Snail call into the local network.
fn safe_url(url: &Url) -> bool {
    url.scheme() == "https" && matches!(url.host(), Some(url::Host::Domain(_)))
}

/// Resolves names to public addresses only, so a domain pointing at 127.0.0.1 or the home
/// router gets no request.
struct PublicOnly;

impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> =
                tokio::net::lookup_host((host.as_str(), 0)).await?.filter(|a| is_public(a.ip())).collect();
            if addrs.is_empty() {
                return Err(format!("{host} has no public address").into());
            }
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64)
                || (o[0] == 198 && (o[1] & 0xfe) == 18))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let s = v6.segments();
            !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80)
        }
    }
}

/// The `l=` (logo location) tag of a BIMI record, when it is an https URL.
fn bimi_location(record: &str) -> Option<String> {
    record.split(';').find_map(|tag| {
        let (k, v) = tag.split_once('=')?;
        let v = v.trim();
        (k.trim().eq_ignore_ascii_case("l") && v.starts_with("https://")).then(|| v.to_string())
    })
}

/// What the bytes are, whatever the server claimed.
fn sniff_image(data: &[u8]) -> Option<&'static str> {
    if data.len() < 64 {
        return None;
    }
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if data.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if data.len() > 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if data.starts_with(&[0, 0, 1, 0]) {
        return Some("image/x-icon");
    }
    let head = String::from_utf8_lossy(&data[..data.len().min(1024)]).to_ascii_lowercase();
    let head = head.trim_start_matches('\u{feff}').trim_start();
    if (head.starts_with("<svg") || head.starts_with("<?xml") || head.starts_with("<!--")) && head.contains("<svg") {
        return Some("image/svg+xml");
    }
    None
}

#[derive(Debug, Clone, PartialEq)]
struct Candidate {
    url: Url,
    full_bleed: bool,
    score: i64,
}

/// Icons a home page declares in its `<head>`, best first: touch icons (large squares), then
/// SVG icons, then the largest bitmap icons.
fn icon_links(html: &str, base: &Url) -> Vec<Candidate> {
    let lower = html.to_ascii_lowercase();
    let end = ["</head", "<body"].iter().filter_map(|t| lower.find(t)).min().unwrap_or(lower.len());
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(pos) = lower[at..end].find("<link") {
        let start = at + pos + 5;
        let Some(close) = lower[start..end].find('>') else { break };
        let attrs = parse_attrs(&html[start..start + close]);
        at = start + close;
        let get = |k: &str| attrs.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        let (Some(rel), Some(href)) = (get("rel"), get("href")) else { continue };
        let rel = rel.to_ascii_lowercase();
        let rels: Vec<&str> = rel.split_ascii_whitespace().collect();
        let Ok(url) = base.join(href.trim()) else { continue };
        let size = get("sizes").map(largest_size).unwrap_or(0);
        let svg = get("type").is_some_and(|t| t.contains("svg")) || url.path().ends_with(".svg");
        let (full_bleed, score) = if rels.iter().any(|r| r.starts_with("apple-touch-icon")) {
            (true, 3000 + size.max(180))
        } else if rels.contains(&"icon") {
            if svg { (false, 2000) } else { (false, 1000 + if size == 0 { 16 } else { size }) }
        } else {
            continue;
        };
        out.push(Candidate { url, full_bleed, score });
    }
    out.sort_by_key(|c| std::cmp::Reverse(c.score));
    out
}

/// "16x16 32x32" → 32; "any" counts as large.
fn largest_size(sizes: &str) -> i64 {
    sizes
        .split_ascii_whitespace()
        .filter_map(|s| {
            if s.eq_ignore_ascii_case("any") {
                return Some(512);
            }
            let (w, _) = s.to_ascii_lowercase().split_once('x').map(|(w, h)| (w.to_string(), h.to_string()))?;
            w.parse().ok()
        })
        .max()
        .unwrap_or(0)
}

/// Attributes of one tag: `rel="icon" href='/a.png' sizes=32x32` → name/value pairs.
fn parse_attrs(s: &str) -> Vec<(String, String)> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        let n0 = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'=' && b[i] != b'/' {
            i += 1;
        }
        if n0 == i {
            break;
        }
        let name = s[n0..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                let q = b[i];
                let v0 = i + 1;
                i = v0;
                while i < b.len() && b[i] != q {
                    i += 1;
                }
                value = s[v0..i.min(b.len())].to_string();
                i += 1;
            } else {
                let v0 = i;
                while i < b.len() && !b[i].is_ascii_whitespace() {
                    i += 1;
                }
                value = s[v0..i].to_string();
            }
        }
        out.push((name, value.replace("&amp;", "&")));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fetches real logos from a few public sites: `cargo test -p snail-core live_logos -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn live_logos() {
        crate::install_crypto_provider();
        let f = Fetcher::new().unwrap();
        for d in ["github.com", "google.com", "wikipedia.org", "rust-lang.org"] {
            match f.logo(d).await {
                Outcome::Found { mime, data, full_bleed } => println!("{d}: {mime} {} bytes full_bleed={full_bleed}", data.len()),
                o => println!("{d}: {o:?}"),
            }
        }
    }

    #[test]
    fn org_domains_skip_personal_mail_and_junk() {
        assert_eq!(org_domain("no-reply@accounts.google.com").as_deref(), Some("google.com"));
        assert_eq!(org_domain("hello@mail.example.co.uk").as_deref(), Some("example.co.uk"));
        assert_eq!(org_domain("Team@Jobs.Example.CO").as_deref(), Some("example.co"));
        assert_eq!(org_domain("someone@gmail.com"), None);
        assert_eq!(org_domain("someone@yahoo.co.uk"), None);
        assert_eq!(org_domain("x@127.0.0.1"), None);
        assert_eq!(org_domain("x@localhost"), None);
        assert_eq!(org_domain("x@bad_domain.com"), None);
    }

    #[test]
    fn only_public_addresses_are_called() {
        for ip in ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.5", "169.254.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.0.1"] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["93.184.216.34", "2606:2800:220:1::1"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
        assert!(safe_url(&Url::parse("https://example.com/a.png").unwrap()));
        assert!(!safe_url(&Url::parse("http://example.com/a.png").unwrap()));
        assert!(!safe_url(&Url::parse("https://10.0.0.1/a.png").unwrap()));
    }

    #[test]
    fn home_page_icons_rank_touch_icons_first() {
        let base = Url::parse("https://www.example.com/en/").unwrap();
        let html = r#"<html><head>
            <link rel="icon" href="/favicon-16.png" sizes="16x16">
            <LINK REL='shortcut icon' href=/fav-32.png sizes=32x32>
            <link rel="mask-icon" href="/mask.svg">
            <link rel="icon" type="image/svg+xml" href="icon.svg">
            <link href="https://cdn.example.com/touch.png?v=1&amp;x=2" rel="apple-touch-icon" sizes="180x180" />
            </head><body><link rel="icon" href="/late.png"></body>"#;
        let got: Vec<(String, bool)> = icon_links(html, &base).into_iter().map(|c| (c.url.to_string(), c.full_bleed)).collect();
        assert_eq!(
            got,
            vec![
                ("https://cdn.example.com/touch.png?v=1&x=2".to_string(), true),
                ("https://www.example.com/en/icon.svg".to_string(), false),
                ("https://www.example.com/fav-32.png".to_string(), false),
                ("https://www.example.com/favicon-16.png".to_string(), false),
            ]
        );
    }

    #[test]
    fn bimi_records_and_image_bytes() {
        assert_eq!(
            bimi_location("v=BIMI1; l=https://brand.example/logo.svg; a=https://brand.example/vmc.pem").as_deref(),
            Some("https://brand.example/logo.svg")
        );
        assert_eq!(bimi_location("v=BIMI1; l=http://brand.example/logo.svg"), None);
        assert_eq!(bimi_location("v=BIMI1; l="), None);

        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.resize(100, 0);
        assert_eq!(sniff_image(&png), Some("image/png"));
        let svg = format!("<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\">{}</svg>", " ".repeat(80));
        assert_eq!(sniff_image(svg.as_bytes()), Some("image/svg+xml"));
        let html = format!("<!doctype html><html>{}</html>", " ".repeat(80));
        assert_eq!(sniff_image(html.as_bytes()), None);
    }
}
