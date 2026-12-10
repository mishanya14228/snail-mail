//! UID FETCH with Snail's own response loop: async-imap's `Fetch` does not expose Gmail thread
//! ids or arbitrary body sections in one pass, so the responses are read and converted here.

use imap_proto::{AttributeValue, BodyStructure, ContentEncoding, MailboxDatum, Response, SectionPath, Status};
use serde::{Deserialize, Serialize};

use super::imap::Connection;
use crate::error::{Error, Result};

/// Header fields fetched in the metadata pass.
pub const HEADER_FIELDS: &str = "FROM TO CC BCC REPLY-TO SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES LIST-UNSUBSCRIBE";

/// One message from a FETCH response, owned.
#[derive(Debug, Default, Clone)]
pub struct Fetched {
    pub uid: u32,
    pub flags: Vec<String>,
    /// FLAGS was part of the response (an empty list means "no flags", not "unknown").
    pub flags_present: bool,
    pub size: u32,
    pub modseq: Option<u64>,
    /// Unix seconds.
    pub internal_date: Option<i64>,
    pub header: Option<Vec<u8>>,
    /// BODY[] (the whole message).
    pub body: Option<Vec<u8>>,
    /// BODY[<part>] sections, keyed by part path like "1.2".
    pub parts: Vec<(String, Vec<u8>)>,
    pub structure: Option<Structure>,
    pub gm_msgid: Option<u64>,
    pub gm_thrid: Option<u64>,
    pub gm_labels: Option<Vec<String>>,
}

impl Fetched {
    pub fn has_flag(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f.eq_ignore_ascii_case(flag))
    }
}

/// What the body pass needs to know about a message's MIME tree.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Structure {
    pub text_parts: Vec<TextPart>,
    pub has_attachments: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextPart {
    /// IMAP part path, e.g. "1" or "2.1".
    pub section: String,
    /// "plain" or "html".
    pub subtype: String,
    pub charset: Option<String>,
    pub encoding: String,
    pub size: u32,
}

/// Results of a FETCH plus anything the server mentioned on the way.
#[derive(Debug, Default)]
pub struct FetchResult {
    pub messages: Vec<Fetched>,
    pub exists: Option<u32>,
    pub expunged: bool,
}

/// Runs `UID FETCH <set> (<items>)` (with `CHANGEDSINCE` when given) and collects the results.
pub async fn uid_fetch(conn: &mut Connection, set: &str, items: &str, changed_since: Option<u64>) -> Result<FetchResult> {
    let modifier = changed_since.map(|m| format!(" (CHANGEDSINCE {m})")).unwrap_or_default();
    run_collect(conn, &format!("UID FETCH {set} ({items}){modifier}")).await
}

/// `FETCH <sequence set> (<items>)`; items must include UID.
pub async fn seq_fetch(conn: &mut Connection, set: &str, items: &str) -> Result<FetchResult> {
    run_collect(conn, &format!("FETCH {set} ({items})")).await
}

/// `UID SEARCH <query>` returning UIDs.
pub async fn uid_search(conn: &mut Connection, query: &str) -> Result<Vec<u32>> {
    let id = conn.session.run_command(format!("UID SEARCH {query}")).await?;
    let mut out = Vec::new();
    loop {
        let resp = conn
            .session
            .read_response()
            .await?
            .ok_or_else(|| Error::Imap("connection closed during SEARCH".into()))?;
        match resp.parsed() {
            Response::MailboxData(MailboxDatum::Search(uids)) => out.extend_from_slice(uids),
            Response::Done { tag, status, outcome } if *tag == id => {
                if *status == Status::Ok {
                    return Ok(out);
                }
                return Err(Error::ImapNo(format!(
                    "SEARCH failed: {}",
                    outcome.information.as_deref().unwrap_or("no details")
                )));
            }
            Response::Done { status: Status::Bye, .. } | Response::Data { status: Status::Bye, .. } => {
                return Err(Error::Imap("server closed the connection".into()));
            }
            _ => {}
        }
    }
}

async fn run_collect(conn: &mut Connection, command: &str) -> Result<FetchResult> {
    let id = conn.session.run_command(command).await?;
    let mut result = FetchResult::default();
    loop {
        let resp = conn
            .session
            .read_response()
            .await?
            .ok_or_else(|| Error::Imap("connection closed during FETCH".into()))?;
        match resp.parsed() {
            Response::Fetch(_, attrs) => {
                if let Some(f) = convert(attrs) {
                    result.messages.push(f);
                }
            }
            Response::MailboxData(MailboxDatum::Exists(n)) => result.exists = Some(*n),
            Response::Expunge(_) | Response::Vanished { .. } => result.expunged = true,
            Response::Done { tag, status, outcome } if *tag == id => {
                if *status == Status::Ok {
                    return Ok(result);
                }
                return Err(Error::ImapNo(format!(
                    "FETCH failed: {}",
                    outcome.information.as_deref().unwrap_or("no details")
                )));
            }
            Response::Data { status: Status::Bye, .. } => {
                return Err(Error::Imap("server closed the connection".into()));
            }
            _ => {}
        }
    }
}

fn convert(attrs: &[AttributeValue<'_>]) -> Option<Fetched> {
    let mut f = Fetched::default();
    let mut has_uid = false;
    for a in attrs {
        match a {
            AttributeValue::Uid(u) => {
                f.uid = *u;
                has_uid = true;
            }
            AttributeValue::Flags(flags) => {
                f.flags = flags.iter().map(|s| s.to_string()).collect();
                f.flags_present = true;
            }
            AttributeValue::Rfc822Size(s) => f.size = *s,
            AttributeValue::ModSeq(m) => f.modseq = Some(*m),
            AttributeValue::InternalDate(d) => f.internal_date = parse_internal_date(d),
            AttributeValue::GmailMsgId(id) => f.gm_msgid = Some(*id),
            AttributeValue::GmailThrId(id) => f.gm_thrid = Some(*id),
            AttributeValue::GmailLabels(labels) => f.gm_labels = Some(labels.iter().map(|s| s.to_string()).collect()),
            AttributeValue::BodyStructure(bs) => f.structure = Some(structure_of(bs)),
            AttributeValue::Rfc822(Some(data)) => f.body = Some(data.to_vec()),
            AttributeValue::Rfc822Header(Some(data)) => f.header = Some(data.to_vec()),
            AttributeValue::BodySection { section, data: Some(data), .. } => match section {
                None => f.body = Some(data.to_vec()),
                Some(SectionPath::Full(imap_proto::MessageSection::Header)) => f.header = Some(data.to_vec()),
                Some(SectionPath::Part(path, None)) => {
                    let key = path.iter().map(u32::to_string).collect::<Vec<_>>().join(".");
                    f.parts.push((key, data.to_vec()));
                }
                _ => {}
            },
            _ => {}
        }
    }
    has_uid.then_some(f)
}

/// "07-Dec-2026 10:00:00 +0000" → Unix seconds.
pub fn parse_internal_date(s: &str) -> Option<i64> {
    let s = s.trim();
    jiff::fmt::strtime::parse("%d-%b-%Y %H:%M:%S %z", s)
        .ok()?
        .to_timestamp()
        .ok()
        .map(|t| t.as_second())
}

fn param<'a>(params: &'a imap_proto::BodyParams<'_>, name: &str) -> Option<&'a str> {
    params
        .as_ref()?
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_ref())
}

fn encoding_name(e: &ContentEncoding<'_>) -> String {
    match e {
        ContentEncoding::SevenBit => "7bit".into(),
        ContentEncoding::EightBit => "8bit".into(),
        ContentEncoding::Binary => "binary".into(),
        ContentEncoding::Base64 => "base64".into(),
        ContentEncoding::QuotedPrintable => "quoted-printable".into(),
        ContentEncoding::Other(o) => o.to_ascii_lowercase(),
    }
}

pub fn structure_of(bs: &BodyStructure<'_>) -> Structure {
    let mut s = Structure::default();
    walk(bs, &mut Vec::new(), true, &mut s);
    s
}

fn walk(bs: &BodyStructure<'_>, path: &mut Vec<u32>, top: bool, out: &mut Structure) {
    let section = || if path.is_empty() { "1".to_string() } else { path.iter().map(u32::to_string).collect::<Vec<_>>().join(".") };
    match bs {
        BodyStructure::Multipart { bodies, .. } => {
            for (i, child) in bodies.iter().enumerate() {
                path.push(i as u32 + 1);
                walk(child, path, false, out);
                path.pop();
            }
        }
        BodyStructure::Text { common, other, .. } => {
            let attachment = common
                .disposition
                .as_ref()
                .map(|d| d.ty.eq_ignore_ascii_case("attachment"))
                .unwrap_or(false);
            let sub = common.ty.subtype.to_ascii_lowercase();
            if attachment || !(sub == "plain" || sub == "html") {
                out.has_attachments |= attachment || !top;
                if attachment {
                    return;
                }
            }
            if sub == "plain" || sub == "html" {
                out.text_parts.push(TextPart {
                    section: section(),
                    subtype: sub,
                    charset: param(&common.ty.params, "charset").map(str::to_string),
                    encoding: encoding_name(&other.transfer_encoding),
                    size: other.octets,
                });
            }
        }
        BodyStructure::Basic { common, other, .. } => {
            // Inline images referenced from HTML (Content-ID, inline) are not "attachments".
            let inline_image = common.ty.ty.eq_ignore_ascii_case("image")
                && other.id.is_some()
                && !common
                    .disposition
                    .as_ref()
                    .map(|d| d.ty.eq_ignore_ascii_case("attachment"))
                    .unwrap_or(false);
            if !inline_image {
                out.has_attachments = true;
            }
        }
        BodyStructure::Message { .. } => out.has_attachments = true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internal_dates_parse() {
        assert_eq!(parse_internal_date("07-Dec-2026 10:00:00 +0000"), Some(1796637600));
        assert_eq!(parse_internal_date(" 7-Dec-2026 11:00:00 +0100"), Some(1796637600));
        assert_eq!(parse_internal_date("garbage"), None);
    }

    #[test]
    fn walks_bodystructure() {
        // multipart/mixed( multipart/alternative(text/plain, text/html), application/pdf attachment )
        let raw = b"* 1 FETCH (UID 5 BODYSTRUCTURE (((\"text\" \"plain\" (\"charset\" \"utf-8\") NIL NIL \"quoted-printable\" 120 4 NIL NIL NIL NIL)(\"text\" \"html\" (\"charset\" \"utf-8\") NIL NIL \"base64\" 900 12 NIL NIL NIL NIL) \"alternative\" (\"boundary\" \"b2\") NIL NIL NIL)(\"application\" \"pdf\" (\"name\" \"a.pdf\") NIL NIL \"base64\" 5000 NIL (\"attachment\" (\"filename\" \"a.pdf\")) NIL NIL) \"mixed\" (\"boundary\" \"b1\") NIL NIL NIL))\r\n";
        let (_, resp) = imap_proto::Response::parse(raw).unwrap();
        let Response::Fetch(_, attrs) = resp else { panic!("not a fetch") };
        let f = convert(&attrs).unwrap();
        let s = f.structure.unwrap();
        assert!(s.has_attachments);
        assert_eq!(s.text_parts.len(), 2);
        assert_eq!(s.text_parts[0].section, "1.1");
        assert_eq!(s.text_parts[0].encoding, "quoted-printable");
        assert_eq!(s.text_parts[1].section, "1.2");
        assert_eq!(s.text_parts[1].subtype, "html");
    }

    #[test]
    fn reads_gmail_attributes() {
        let raw = b"* 3 FETCH (X-GM-THRID 1278455344230334865 X-GM-MSGID 1278455344230334866 UID 9 X-GM-LABELS (\\Inbox \"Work stuff\") FLAGS (\\Seen))\r\n";
        let (_, resp) = imap_proto::Response::parse(raw).unwrap();
        let Response::Fetch(_, attrs) = resp else { panic!("not a fetch") };
        let f = convert(&attrs).unwrap();
        assert_eq!(f.uid, 9);
        assert_eq!(f.gm_thrid, Some(1278455344230334865));
        assert_eq!(f.gm_msgid, Some(1278455344230334866));
        assert_eq!(f.gm_labels.unwrap(), vec!["\\Inbox", "Work stuff"]);
        assert!(f.flags.iter().any(|x| x == "\\Seen"));
    }
}
