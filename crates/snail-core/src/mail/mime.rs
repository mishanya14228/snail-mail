//! Parsing messages and turning their HTML into something safe to display.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine as _;
use mail_parser::{MessageParser, PartKind};

use crate::models::{Address, AttachmentInfo};

/// Header fields Snail keeps for every message.
#[derive(Debug, Clone, Default)]
pub struct ParsedHeaders {
    /// Message-ID without angle brackets.
    pub message_id: Option<String>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub subject: String,
    pub from: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub reply_to: Vec<Address>,
    /// Unix seconds from the Date header.
    pub date: Option<i64>,
    pub list_unsubscribe: Option<String>,
}

pub fn parse_headers(raw: &[u8]) -> ParsedHeaders {
    let Some(msg) = MessageParser::new().parse_headers(raw) else {
        return ParsedHeaders::default();
    };
    let addr_list = |list: Option<mail_parser::AddressList<'_>>| -> Vec<Address> {
        list.map(|l| {
            l.mailboxes()
                .filter_map(|m| {
                    let email = m.address()?.trim().to_string();
                    if email.is_empty() {
                        return None;
                    }
                    Some(Address { name: clean_name(m.name()), email })
                })
                .collect()
        })
        .unwrap_or_default()
    };
    ParsedHeaders {
        message_id: msg.message_id().map(normalize_msgid),
        in_reply_to: msg.in_reply_to().and_then(|l| l.first().map(normalize_msgid)),
        references: msg
            .references()
            .map(|l| l.iter().map(normalize_msgid).filter(|s| !s.is_empty()).collect())
            .unwrap_or_default(),
        subject: msg.subject().unwrap_or("").trim().to_string(),
        from: addr_list(msg.from()).into_iter().next(),
        to: addr_list(msg.to()),
        cc: addr_list(msg.cc()),
        bcc: addr_list(msg.bcc()),
        reply_to: addr_list(msg.reply_to()),
        date: msg.date().map(|d| d.to_timestamp()),
        list_unsubscribe: msg
            .headers()
            .get("list-unsubscribe")
            .map(|h| String::from_utf8_lossy(h.raw_value()).trim().to_string()),
    }
}

fn clean_name(name: Option<&str>) -> Option<String> {
    let n = name?.trim().trim_matches('"').trim();
    if n.is_empty() { None } else { Some(n.to_string()) }
}

/// "<abc@host>" → "abc@host".
pub fn normalize_msgid(id: &str) -> String {
    id.trim().trim_start_matches('<').trim_end_matches('>').trim().to_string()
}

/// Text used for the list snippet and the search index.
#[derive(Debug, Clone, Default)]
pub struct BodyText {
    pub text: String,
    pub snippet: String,
    pub has_attachments: bool,
}

/// Extracts readable text from a full RFC 822 message.
pub fn body_text(raw: &[u8]) -> BodyText {
    let Some(msg) = MessageParser::new().parse(raw) else {
        return BodyText::default();
    };
    // mail-parser converts HTML to text when a message has no plain-text alternative.
    let text = msg.body_text(0).map(|t| t.into_owned()).unwrap_or_default();
    let has_attachments = msg.attachments().any(|p| !is_inline_image(&p));
    BodyText { snippet: make_snippet(&text, 200), text: cap_text(text), has_attachments }
}

/// Decodes one text part fetched on its own (for large messages), given its MIME headers.
pub fn part_text(content_type: &str, charset: Option<&str>, encoding: &str, data: &[u8]) -> String {
    let mut raw = Vec::with_capacity(data.len() + 200);
    raw.extend_from_slice(b"MIME-Version: 1.0\r\nContent-Type: ");
    raw.extend_from_slice(content_type.as_bytes());
    if let Some(cs) = charset {
        raw.extend_from_slice(format!("; charset=\"{cs}\"").as_bytes());
    }
    raw.extend_from_slice(format!("\r\nContent-Transfer-Encoding: {encoding}\r\n\r\n").as_bytes());
    raw.extend_from_slice(data);
    body_text(&raw).text
}

const MAX_INDEX_TEXT: usize = 64 * 1024;

fn cap_text(mut text: String) -> String {
    if text.len() > MAX_INDEX_TEXT {
        let mut cut = MAX_INDEX_TEXT;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
    }
    text
}

/// One line of preview text: quoted replies and signatures dropped, whitespace collapsed.
pub fn make_snippet(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('>') {
            continue;
        }
        // "On Mon, 1 Dec 2026 at 10:00, Someone <a@b> wrote:" starts the quoted original.
        if l.starts_with("On ") && l.ends_with("wrote:") {
            break;
        }
        if l == "--" || l.starts_with("-----Original Message") || l.starts_with("---------- Forwarded message") {
            break;
        }
        if l.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(l);
        if out.chars().count() >= max_chars {
            break;
        }
    }
    let collapsed: String = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > max_chars {
        let mut s: String = collapsed.chars().take(max_chars).collect();
        s.push('…');
        s
    } else {
        collapsed
    }
}

fn is_inline_image(part: &mail_parser::MessagePart<'_>) -> bool {
    part.content_id().is_some()
        && part.is_inline()
        && part.content_type().map(|ct| ct.ctype().eq_ignore_ascii_case("image")).unwrap_or(false)
}

// ---------------------------------------------------------------------------------------------
// Rendering

#[derive(Debug, Clone)]
pub struct Rendered {
    /// Complete HTML document for a sandboxed iframe.
    pub html: String,
    pub text: Option<String>,
    pub attachments: Vec<AttachmentInfo>,
    pub has_remote_content: bool,
}

/// Renders a full message for display. Remote images load only when `allow_remote` is set.
pub fn render(raw: &[u8], allow_remote: bool) -> Option<Rendered> {
    let msg = MessageParser::new().parse(raw)?;

    // Inline images referenced as cid: become data: URLs.
    let mut cids: HashMap<String, String> = HashMap::new();
    let mut attachments = Vec::new();
    for (index, part) in msg.attachments().enumerate() {
        let mime = part
            .content_type()
            .map(|ct| format!("{}/{}", ct.ctype(), ct.subtype().unwrap_or("octet-stream")).to_ascii_lowercase())
            .unwrap_or_else(|| "application/octet-stream".into());
        let inline = is_inline_image(&part);
        if let Some(cid) = part.content_id()
            && mime.starts_with("image/")
        {
            let data = base64::engine::general_purpose::STANDARD.encode(part.decoded());
            cids.insert(normalize_msgid(cid), format!("data:{mime};base64,{data}"));
        }
        let filename = part
            .attachment_name()
            .map(str::to_string)
            .or_else(|| part.nested().and_then(|n| n.subject().map(|s| format!("{s}.eml"))))
            .unwrap_or_else(|| default_filename(&mime, index));
        attachments.push(AttachmentInfo { index, filename, mime_type: mime, size: part.decoded_len(), inline });
    }

    let html_part = msg.html_body().find(|p| matches!(p.kind(), PartKind::Html));
    let text = msg.body_text(0).map(|t| t.into_owned());

    let remote = Arc::new(AtomicBool::new(false));
    let body = match html_part.and_then(|p| p.text()) {
        Some(html) => sanitize_html(&html, &cids, allow_remote, Arc::clone(&remote)),
        None => text_to_html(text.as_deref().unwrap_or("")),
    };
    let has_remote_content = remote.load(Ordering::Relaxed);
    Some(Rendered { html: wrap_document(&body, allow_remote), text, attachments, has_remote_content })
}

/// Bytes of the attachment at `index` (as listed by [`render`]).
pub fn attachment(raw: &[u8], index: usize) -> Option<(String, String, Vec<u8>)> {
    let msg = MessageParser::new().parse(raw)?;
    let part = msg.attachments().nth(index)?;
    let mime = part
        .content_type()
        .map(|ct| format!("{}/{}", ct.ctype(), ct.subtype().unwrap_or("octet-stream")).to_ascii_lowercase())
        .unwrap_or_else(|| "application/octet-stream".into());
    let name = part
        .attachment_name()
        .map(str::to_string)
        .or_else(|| part.nested().and_then(|n| n.subject().map(|s| format!("{s}.eml"))))
        .unwrap_or_else(|| default_filename(&mime, index));
    let bytes = if part.is_message() { part.raw_body().to_vec() } else { part.decoded().into_owned() };
    Some((sanitize_filename(&name), mime, bytes))
}

fn default_filename(mime: &str, index: usize) -> String {
    let ext = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "application/pdf" => "pdf",
        "text/calendar" => "ics",
        "message/rfc822" => "eml",
        "text/plain" => "txt",
        _ => "bin",
    };
    format!("attachment-{}.{ext}", index + 1)
}

/// Keeps a file name safe to write: no path separators or control characters.
pub fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c == '/' || c == '\\' || c == ':' || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').to_string();
    if trimmed.is_empty() { "attachment".into() } else { trimmed }
}

/// Removes everything that could run code, submit data or escape the frame, keeps the styling
/// that email layouts depend on, and blocks remote images unless allowed.
pub fn sanitize_html(
    html: &str,
    cids: &HashMap<String, String>,
    allow_remote: bool,
    saw_remote: Arc<AtomicBool>,
) -> String {
    let cids = Arc::new(cids.clone());
    let mut builder = ammonia::Builder::default();
    builder
        .add_tags(&[
            "style", "center", "font", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "col",
            "colgroup", "span", "div", "section", "article", "header", "footer", "main", "nav", "figure",
            "figcaption", "picture", "source", "big", "small", "u", "s", "strike", "mark", "hr",
        ])
        .rm_clean_content_tags(&["style"])
        .add_generic_attributes(&[
            "style", "class", "id", "align", "valign", "width", "height", "bgcolor", "color", "border", "dir",
            "lang", "title", "role",
        ])
        .add_tag_attributes("table", &["cellpadding", "cellspacing", "background", "summary"])
        .add_tag_attributes("td", &["colspan", "rowspan", "nowrap", "background"])
        .add_tag_attributes("th", &["colspan", "rowspan", "nowrap", "background", "scope"])
        .add_tag_attributes("img", &["src", "alt", "width", "height", "border", "srcset"])
        .add_tag_attributes("font", &["face", "size", "color"])
        .add_tag_attributes("a", &["href", "name"])
        .add_tag_attributes("source", &["srcset", "media", "type"])
        .url_schemes(["http", "https", "mailto", "tel", "cid", "data"].into_iter().collect())
        .link_rel(Some("noopener noreferrer"))
        .strip_comments(true);

    let flag = Arc::clone(&saw_remote);
    builder.attribute_filter(move |element, attribute, value| {
        let is_remote = |v: &str| {
            let v = v.trim_start().to_ascii_lowercase();
            v.starts_with("http:") || v.starts_with("https:") || v.starts_with("//")
        };
        match (element, attribute) {
            ("img", "src") | ("source", "srcset") | ("img", "srcset") => {
                let v = value.trim();
                if let Some(cid) = v.strip_prefix("cid:") {
                    return cids.get(&normalize_msgid(cid)).map(|d| Cow::Owned(d.clone()));
                }
                if is_remote(v) {
                    flag.store(true, Ordering::Relaxed);
                    return if allow_remote { Some(Cow::Borrowed(value)) } else { None };
                }
                // data: images are fine; anything else is dropped.
                if v.starts_with("data:image/") { Some(Cow::Borrowed(value)) } else { None }
            }
            (_, "background") => {
                if is_remote(value) {
                    flag.store(true, Ordering::Relaxed);
                    if allow_remote { Some(Cow::Borrowed(value)) } else { None }
                } else {
                    None
                }
            }
            (_, "style") => {
                if value.to_ascii_lowercase().contains("url(") {
                    flag.store(true, Ordering::Relaxed);
                }
                // CSS cannot run code; remote url() loads are blocked by the frame's CSP.
                Some(Cow::Borrowed(value))
            }
            ("a", "href") => {
                let v = value.trim();
                if v.to_ascii_lowercase().starts_with("data:") { None } else { Some(Cow::Borrowed(value)) }
            }
            _ => Some(Cow::Borrowed(value)),
        }
    });

    let cleaned = builder.clean(html).to_string();
    if cleaned.contains("url(") || cleaned.to_ascii_lowercase().contains("@import") {
        // Remote CSS resources: blocked unless allowed, but worth offering "Load images".
        if cleaned.contains("url(http") || cleaned.contains("url('http") || cleaned.contains("url(\"http") {
            saw_remote.store(true, Ordering::Relaxed);
        }
    }
    cleaned
}

/// Plain text → HTML with line breaks kept and links clickable.
pub fn text_to_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 64);
    out.push_str("<div class=\"snail-plain\">");
    for (i, line) in text.lines().enumerate() {
        if i > 0 {
            out.push_str("<br>");
        }
        let quoted = line.trim_start().starts_with('>');
        if quoted {
            out.push_str("<span class=\"snail-quoted\">");
        }
        linkify_into(line, &mut out);
        if quoted {
            out.push_str("</span>");
        }
    }
    out.push_str("</div>");
    out
}

fn linkify_into(line: &str, out: &mut String) {
    let mut rest = line;
    loop {
        let pos = ["https://", "http://"].iter().filter_map(|p| rest.find(p)).min();
        match pos {
            None => {
                out.push_str(&escape_html(rest));
                break;
            }
            Some(p) => {
                out.push_str(&escape_html(&rest[..p]));
                let tail = &rest[p..];
                let end = tail
                    .find(|c: char| c.is_whitespace() || c == '<' || c == '>' || c == '"')
                    .unwrap_or(tail.len());
                let mut url = &tail[..end];
                // Trailing punctuation is usually not part of the link.
                while url.ends_with(['.', ',', ')', ';', '!', '?', ']']) {
                    url = &url[..url.len() - 1];
                }
                let esc = escape_html(url);
                out.push_str(&format!("<a href=\"{esc}\">{esc}</a>"));
                rest = &tail[url.len()..];
            }
        }
    }
}

pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

const BASE_STYLE: &str = r#"
html,body{margin:0;padding:0;background:#fff}
body{padding:4px 2px 12px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;color:#1d1d1f;overflow-wrap:anywhere;word-wrap:break-word}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap}
a{color:#1a5fd6}
blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #d0d0d6;color:#4a4a52}
.snail-plain{white-space:normal;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif}
.snail-quoted{color:#6b6b73}
"#;

/// Wraps sanitized body HTML in a document with its own Content-Security-Policy.
pub fn wrap_document(body: &str, allow_remote: bool) -> String {
    let remote = if allow_remote { " https: http:" } else { "" };
    let csp = format!(
        "default-src 'none'; style-src 'unsafe-inline'{remote}; img-src data: cid:{remote}; font-src data:{remote}; media-src data:"
    );
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\">\
         <meta http-equiv=\"Content-Security-Policy\" content=\"{csp}\">\
         <meta name=\"color-scheme\" content=\"light\">\
         <meta name=\"referrer\" content=\"no-referrer\">\
         <style>{BASE_STYLE}</style></head><body>{body}</body></html>"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &[u8] = b"From: \"Ana Lima\" <ana@example.com>\r\n\
To: Bob <bob@example.com>, carol@example.com\r\n\
Subject: =?utf-8?q?Caf=C3=A9_plans?=\r\n\
Date: Mon, 07 Dec 2026 10:00:00 +0000\r\n\
Message-ID: <abc123@example.com>\r\n\
In-Reply-To: <parent@example.com>\r\n\
References: <root@example.com> <parent@example.com>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/alternative; boundary=\"b1\"\r\n\
\r\n\
--b1\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
\r\n\
Hi Bob,\r\nSee https://example.com/x.\r\n\r\nOn Sun, Bob wrote:\r\n> old text\r\n\
--b1\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<html><body><p style=\"color:red\" onclick=\"evil()\">Hi Bob</p><script>alert(1)</script>\
<img src=\"https://tracker.example/p.gif\"><a href=\"https://example.com\" target=\"_blank\">link</a></body></html>\r\n\
--b1--\r\n";

    #[test]
    fn parses_headers() {
        let h = parse_headers(SAMPLE);
        assert_eq!(h.subject, "Café plans");
        assert_eq!(h.message_id.as_deref(), Some("abc123@example.com"));
        assert_eq!(h.in_reply_to.as_deref(), Some("parent@example.com"));
        assert_eq!(h.references, vec!["root@example.com", "parent@example.com"]);
        let from = h.from.unwrap();
        assert_eq!(from.email, "ana@example.com");
        assert_eq!(from.name.as_deref(), Some("Ana Lima"));
        assert_eq!(h.to.len(), 2);
        assert_eq!(h.date, Some(1796637600));
    }

    #[test]
    fn snippet_skips_quotes() {
        let b = body_text(SAMPLE);
        assert_eq!(b.snippet, "Hi Bob, See https://example.com/x.");
    }

    #[test]
    fn sanitizer_removes_scripts_and_blocks_remote_images() {
        let r = render(SAMPLE, false).unwrap();
        assert!(!r.html.contains("<script"));
        assert!(!r.html.contains("onclick"));
        assert!(!r.html.contains("tracker.example"));
        assert!(!r.html.contains("target="));
        assert!(r.html.contains("color:red"));
        assert!(r.has_remote_content);
        assert!(r.html.contains("default-src 'none'"));

        let allowed = render(SAMPLE, true).unwrap();
        assert!(allowed.html.contains("tracker.example"));
        assert!(allowed.html.contains("img-src data: cid: https: http:"));
    }

    #[test]
    fn plain_text_is_linkified_and_escaped() {
        let html = text_to_html("a <b> https://x.example/y, ok\n> quoted");
        assert!(html.contains("&lt;b&gt;"));
        assert!(html.contains("<a href=\"https://x.example/y\">https://x.example/y</a>,"));
        assert!(html.contains("snail-quoted"));
    }

    #[test]
    fn filenames_are_sanitized() {
        assert_eq!(sanitize_filename("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(sanitize_filename("  "), "attachment");
        assert_eq!(sanitize_filename("report.pdf"), "report.pdf");
    }
}
