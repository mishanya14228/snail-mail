//! Google Calendar REST API v3: requests and JSON types.

use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Core;
use crate::error::{Error, Result};
use crate::models::Reminder;

pub const API_BASE: &str = "https://www.googleapis.com/calendar/v3";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GTime {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GAttendee {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organizer: Option<bool>,
    #[serde(default, rename = "self", skip_serializing_if = "Option::is_none")]
    pub is_self: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub optional: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource: Option<bool>,
    /// Fields Snail does not model, kept so PATCHing attendees does not drop them.
    #[serde(flatten)]
    pub other: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GPerson {
    pub email: Option<String>,
    pub display_name: Option<String>,
    #[serde(default, rename = "self")]
    pub is_self: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GEntryPoint {
    pub entry_point_type: Option<String>,
    pub uri: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GConference {
    pub entry_points: Option<Vec<GEntryPoint>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GReminders {
    pub use_default: Option<bool>,
    pub overrides: Option<Vec<Reminder>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GEvent {
    pub id: String,
    pub status: Option<String>,
    pub html_link: Option<String>,
    pub summary: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub color_id: Option<String>,
    pub start: Option<GTime>,
    pub end: Option<GTime>,
    pub recurrence: Option<Vec<String>>,
    pub recurring_event_id: Option<String>,
    pub original_start_time: Option<GTime>,
    #[serde(rename = "iCalUID")]
    pub ical_uid: Option<String>,
    pub transparency: Option<String>,
    pub visibility: Option<String>,
    pub attendees: Option<Vec<GAttendee>>,
    pub organizer: Option<GPerson>,
    pub hangout_link: Option<String>,
    pub conference_data: Option<GConference>,
    pub reminders: Option<GReminders>,
    pub guests_can_modify: Option<bool>,
    pub event_type: Option<String>,
    pub updated: Option<String>,
}

impl GEvent {
    pub fn all_day(&self) -> bool {
        self.start.as_ref().is_some_and(|s| s.date.is_some())
    }

    pub fn self_attendee(&self) -> Option<&GAttendee> {
        self.attendees.as_ref()?.iter().find(|a| a.is_self == Some(true))
    }

    pub fn conference_url(&self) -> Option<String> {
        self.conference_data
            .as_ref()
            .and_then(|c| c.entry_points.as_ref())
            .and_then(|eps| eps.iter().find(|e| e.entry_point_type.as_deref() == Some("video")))
            .and_then(|e| e.uri.clone())
            .or_else(|| self.hangout_link.clone())
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GCalendar {
    pub id: String,
    pub summary: Option<String>,
    pub summary_override: Option<String>,
    pub description: Option<String>,
    pub background_color: Option<String>,
    pub foreground_color: Option<String>,
    pub access_role: Option<String>,
    pub primary: Option<bool>,
    pub selected: Option<bool>,
    pub time_zone: Option<String>,
    pub default_reminders: Option<Vec<Reminder>>,
    pub deleted: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GPage<T> {
    #[serde(default = "Vec::new")]
    pub items: Vec<T>,
    pub next_page_token: Option<String>,
    pub next_sync_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GErrorBody {
    error: GErrorInner,
}

#[derive(Debug, Deserialize)]
struct GErrorInner {
    message: Option<String>,
}

/// Percent-encodes a path segment (calendar ids contain '@' and '#').
pub fn seg(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20")
}

pub struct Api<'a> {
    pub core: &'a Core,
    pub account_id: &'a str,
}

impl<'a> Api<'a> {
    pub fn new(core: &'a Core, account_id: &'a str) -> Self {
        Self { core, account_id }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.core.google_api_base)
    }

    /// Sends a request with the account's token. 401 refreshes the token once; rate limits and
    /// server errors are retried with backoff.
    pub async fn send(&self, method: reqwest::Method, path: &str, query: &[(&str, String)], body: Option<&Value>) -> Result<Value> {
        let mut auth_retry = true;
        let mut attempt = 0u32;
        loop {
            let token = self.core.google_access_token(self.account_id).await?;
            let mut req = self.core.http.request(method.clone(), self.url(path)).bearer_auth(&token).query(query);
            if let Some(b) = body {
                req = req.json(b);
            }
            let resp = req.send().await?;
            let status = resp.status();
            if status == reqwest::StatusCode::NO_CONTENT {
                return Ok(Value::Null);
            }
            let bytes = resp.bytes().await?;
            if status.is_success() {
                if bytes.is_empty() {
                    return Ok(Value::Null);
                }
                return Ok(serde_json::from_slice(&bytes)?);
            }
            let message = serde_json::from_slice::<GErrorBody>(&bytes)
                .ok()
                .and_then(|e| e.error.message)
                .unwrap_or_else(|| String::from_utf8_lossy(&bytes).chars().take(300).collect());
            let code = status.as_u16();
            if code == 401 && auth_retry {
                auth_retry = false;
                self.core.invalidate_access_token(self.account_id).await;
                continue;
            }
            let rate_limited = code == 429 || (code == 403 && message.to_ascii_lowercase().contains("rate limit"));
            if (rate_limited || code >= 500) && attempt < 3 {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(500 * (1 << attempt))).await;
                continue;
            }
            if code == 401 {
                self.core.mark_needs_auth(self.account_id, &message).await;
                return Err(Error::AuthRequired(message));
            }
            if code == 404 {
                return Err(Error::NotFound(message));
            }
            return Err(Error::Google { status: code, message });
        }
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<T> {
        Ok(serde_json::from_value(self.send(reqwest::Method::GET, path, query, None).await?)?)
    }

    /// Follows nextPageToken; returns all items and the final sync token.
    pub async fn list_all<T: DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<(Vec<T>, Option<String>)> {
        let mut items = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut q = query.to_vec();
            if let Some(t) = &page_token {
                q.push(("pageToken", t.clone()));
            }
            let page: GPage<T> = self.get(path, &q).await?;
            items.extend(page.items);
            match page.next_page_token {
                Some(t) => page_token = Some(t),
                None => return Ok((items, page.next_sync_token)),
            }
        }
    }

    pub async fn calendar_list(&self) -> Result<Vec<GCalendar>> {
        Ok(self
            .list_all::<GCalendar>("/users/me/calendarList", &[("maxResults", "250".into())])
            .await?
            .0)
    }

    /// Expanded instances overlapping [time_min, time_max).
    pub async fn instances_in_range(&self, calendar: &str, time_min: &str, time_max: &str) -> Result<Vec<GEvent>> {
        Ok(self
            .list_all::<GEvent>(
                &format!("/calendars/{}/events", seg(calendar)),
                &[
                    ("singleEvents", "true".into()),
                    ("timeMin", time_min.into()),
                    ("timeMax", time_max.into()),
                    ("maxResults", "2500".into()),
                    ("showDeleted", "false".into()),
                ],
            )
            .await?
            .0)
    }

    pub async fn series_instances(&self, calendar: &str, event_id: &str, time_min: &str, time_max: &str) -> Result<Vec<GEvent>> {
        Ok(self
            .list_all::<GEvent>(
                &format!("/calendars/{}/events/{}/instances", seg(calendar), seg(event_id)),
                &[("timeMin", time_min.into()), ("timeMax", time_max.into()), ("maxResults", "2500".into())],
            )
            .await?
            .0)
    }

    /// Only ids, to obtain a sync token for the change feed.
    pub async fn initial_sync_token(&self, calendar: &str) -> Result<Option<String>> {
        Ok(self
            .list_all::<Value>(
                &format!("/calendars/{}/events", seg(calendar)),
                &[
                    ("maxResults", "2500".into()),
                    ("fields", "nextPageToken,nextSyncToken,items(id)".into()),
                ],
            )
            .await?
            .1)
    }

    /// Changes since the token (master events, not expanded). 410 means the token expired.
    pub async fn changes(&self, calendar: &str, sync_token: &str) -> Result<(Vec<GEvent>, Option<String>)> {
        self.list_all::<GEvent>(
            &format!("/calendars/{}/events", seg(calendar)),
            &[("syncToken", sync_token.into()), ("maxResults", "2500".into()), ("showDeleted", "true".into())],
        )
        .await
    }

    pub async fn event(&self, calendar: &str, event_id: &str) -> Result<GEvent> {
        self.get(&format!("/calendars/{}/events/{}", seg(calendar), seg(event_id)), &[]).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_event_json() {
        let json = serde_json::json!({
            "id": "abc_20261207T090000Z",
            "status": "confirmed",
            "summary": "Standup",
            "start": {"dateTime": "2026-12-07T10:00:00+01:00", "timeZone": "Europe/Berlin"},
            "end": {"dateTime": "2026-12-07T10:15:00+01:00"},
            "recurringEventId": "abc",
            "iCalUID": "abc@google.com",
            "attendees": [
                {"email": "me@x.com", "self": true, "responseStatus": "tentative", "comment": "maybe"},
                {"email": "o@x.com", "organizer": true, "responseStatus": "accepted"}
            ],
            "conferenceData": {"entryPoints": [{"entryPointType": "phone", "uri": "tel:1"}, {"entryPointType": "video", "uri": "https://meet.google.com/x"}]},
            "reminders": {"useDefault": false, "overrides": [{"method": "popup", "minutes": 5}]}
        });
        let e: GEvent = serde_json::from_value(json).unwrap();
        assert!(!e.all_day());
        assert_eq!(e.ical_uid.as_deref(), Some("abc@google.com"));
        assert_eq!(e.self_attendee().unwrap().response_status.as_deref(), Some("tentative"));
        assert_eq!(e.conference_url().as_deref(), Some("https://meet.google.com/x"));
        // Unknown attendee fields survive a round trip.
        let back = serde_json::to_value(e.attendees.as_ref().unwrap()).unwrap();
        assert_eq!(back[0]["comment"], "maybe");
        assert_eq!(back[0]["self"], true);
    }

    #[test]
    fn path_segments_are_encoded() {
        assert_eq!(seg("en.usa#holiday@group.v.calendar.google.com"), "en.usa%23holiday%40group.v.calendar.google.com");
    }
}
