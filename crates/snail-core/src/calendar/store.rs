//! Calendars and cached event instances in SQLite.

use std::collections::HashSet;

use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{Span, Timestamp};
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::google::{GCalendar, GEvent};
use crate::error::Result;
use crate::models::{CalendarInfo, EventInstance, Reminder};

// ---------------------------------------------------------------------------------------------
// Time helpers

pub fn ts_to_rfc3339(ts: i64) -> String {
    Timestamp::from_second(ts).map(|t| t.to_string()).unwrap_or_default()
}

pub fn parse_instant(s: &str) -> Option<i64> {
    s.parse::<Timestamp>().ok().map(|t| t.as_second())
}

pub fn parse_date(s: &str) -> Option<Date> {
    s.get(..10)?.parse::<Date>().ok()
}

/// Local midnight of a date, as Unix seconds.
pub fn local_midnight(d: Date) -> i64 {
    d.to_zoned_datetime(TimeZone::system())
        .map(|z| z.timestamp().as_second())
        .unwrap_or(0)
}

pub fn local_date(ts: i64) -> Date {
    Timestamp::from_second(ts)
        .map(|t| t.to_zoned_datetime(TimeZone::system()).date())
        .unwrap_or_default()
}

pub fn today() -> Date {
    Timestamp::now().to_zoned_datetime(TimeZone::system()).date()
}

pub fn add_days(d: Date, days: i64) -> Date {
    d.checked_add(Span::new().days(days)).unwrap_or(d)
}

/// A query bound given as "YYYY-MM-DD" or an RFC 3339 instant: (instant, local date).
pub fn parse_bound(s: &str) -> Option<(i64, String)> {
    if s.len() == 10 {
        let d = parse_date(s)?;
        return Some((local_midnight(d), d.to_string()));
    }
    let ts = parse_instant(s)?;
    Some((ts, local_date(ts).to_string()))
}

// ---------------------------------------------------------------------------------------------
// Colors

/// Google Calendar's current event palette (colorId 1–11).
pub const EVENT_COLORS: &[(&str, &str)] = &[
    ("1", "#7986cb"),
    ("2", "#33b679"),
    ("3", "#8e24aa"),
    ("4", "#e67c73"),
    ("5", "#f6bf26"),
    ("6", "#f4511e"),
    ("7", "#039be5"),
    ("8", "#616161"),
    ("9", "#3f51b5"),
    ("10", "#0b8043"),
    ("11", "#d50000"),
];

pub fn event_color(id: Option<&str>) -> Option<String> {
    let id = id?;
    EVENT_COLORS.iter().find(|(k, _)| *k == id).map(|(_, v)| v.to_string())
}

/// The API still reports calendar colors from Google's old palette; the web app shows each as
/// a newer, stronger color. Unknown colors pass through.
pub fn modern_calendar_color(c: &str) -> String {
    let map: &[(&str, &str)] = &[
        ("#ac725e", "#795548"),
        ("#d06b64", "#e67c73"),
        ("#f83a22", "#d50000"),
        ("#fa573c", "#f4511e"),
        ("#ff7537", "#ef6c00"),
        ("#ffad46", "#f09300"),
        ("#42d692", "#009688"),
        ("#16a765", "#0b8043"),
        ("#7bd148", "#7cb342"),
        ("#b3dc6c", "#c0ca33"),
        ("#fbe983", "#e4c441"),
        ("#fad165", "#f6bf26"),
        ("#92e1c0", "#33b679"),
        ("#9fe1e7", "#039be5"),
        ("#9fc6e7", "#4285f4"),
        ("#4986e7", "#3f51b5"),
        ("#9a9cff", "#7986cb"),
        ("#b99aff", "#b39ddb"),
        ("#c2c2c2", "#616161"),
        ("#cabdbf", "#a79b8e"),
        ("#cca6ac", "#ad1457"),
        ("#f691b2", "#d81b60"),
        ("#cd74e6", "#8e24aa"),
        ("#a47ae2", "#9e69af"),
    ];
    let lower = c.to_ascii_lowercase();
    map.iter().find(|(old, _)| *old == lower).map(|(_, new)| new.to_string()).unwrap_or(lower)
}

// ---------------------------------------------------------------------------------------------
// Calendars

pub fn calendar_id(account_id: &str, remote_id: &str) -> String {
    format!("{account_id}:{remote_id}")
}

fn calendar_row(r: &Row<'_>) -> rusqlite::Result<CalendarInfo> {
    Ok(CalendarInfo {
        id: r.get(0)?,
        account_id: r.get(1)?,
        remote_id: r.get(2)?,
        name: r.get(3)?,
        description: r.get(4)?,
        color: r.get(5)?,
        fg_color: r.get(6)?,
        access_role: r.get(7)?,
        primary: r.get(8)?,
        visible: r.get(9)?,
        time_zone: r.get(10)?,
        default_reminders: serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default(),
    })
}

const CAL_COLS: &str = "c.id, c.account_id, c.remote_id, c.name, c.description, c.color, c.fg_color, c.access_role,
    c.is_primary, c.visible, c.time_zone, c.default_reminders";

pub fn calendars(c: &Connection) -> Result<Vec<CalendarInfo>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {CAL_COLS} FROM calendars c JOIN accounts a ON a.id = c.account_id
         WHERE a.calendar_enabled = 1 ORDER BY a.position, c.is_primary DESC, c.position, c.name"
    ))?;
    Ok(stmt.query_map([], calendar_row)?.collect::<rusqlite::Result<_>>()?)
}

pub fn calendar(c: &Connection, id: &str) -> Result<Option<CalendarInfo>> {
    Ok(c.query_row(&format!("SELECT {CAL_COLS} FROM calendars c WHERE c.id = ?1"), [id], calendar_row).optional()?)
}

#[derive(Debug, Clone)]
pub struct SyncState {
    pub id: String,
    pub remote_id: String,
    pub sync_token: Option<String>,
    pub window_start: Option<i64>,
    pub window_end: Option<i64>,
}

pub fn sync_states(c: &Connection, account_id: &str) -> Result<Vec<SyncState>> {
    let mut stmt = c.prepare(
        "SELECT id, remote_id, sync_token, window_start, window_end FROM calendars WHERE account_id = ?1 ORDER BY position",
    )?;
    let rows = stmt.query_map([account_id], |r| {
        Ok(SyncState {
            id: r.get(0)?,
            remote_id: r.get(1)?,
            sync_token: r.get(2)?,
            window_start: r.get(3)?,
            window_end: r.get(4)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Saves the account's calendar list. Local visibility is kept; new calendars start visible
/// when Google shows them (`selected`). Calendars no longer listed are removed.
pub fn save_calendar_list(c: &Connection, account_id: &str, list: &[GCalendar]) -> Result<()> {
    let mut keep = HashSet::new();
    for (i, g) in list.iter().enumerate() {
        if g.deleted == Some(true) {
            continue;
        }
        let id = calendar_id(account_id, &g.id);
        keep.insert(id.clone());
        let name = g.summary_override.clone().or_else(|| g.summary.clone()).unwrap_or_else(|| g.id.clone());
        let color = modern_calendar_color(g.background_color.as_deref().unwrap_or("#4285f4"));
        let reminders = serde_json::to_string(g.default_reminders.as_deref().unwrap_or(&[]))?;
        c.execute(
            "INSERT INTO calendars(id, account_id, remote_id, name, description, color, fg_color, access_role,
                 is_primary, visible, time_zone, default_reminders, position)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '#ffffff', ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
                 color = excluded.color, access_role = excluded.access_role, is_primary = excluded.is_primary,
                 time_zone = excluded.time_zone, default_reminders = excluded.default_reminders,
                 position = excluded.position",
            params![
                id,
                account_id,
                g.id,
                name,
                g.description,
                color,
                g.access_role.as_deref().unwrap_or("reader"),
                g.primary.unwrap_or(false),
                g.selected.unwrap_or(g.primary.unwrap_or(false)),
                g.time_zone,
                reminders,
                i as i64,
            ],
        )?;
    }
    let existing: Vec<String> = {
        let mut stmt = c.prepare("SELECT id FROM calendars WHERE account_id = ?1")?;
        stmt.query_map([account_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
    };
    for id in existing.into_iter().filter(|id| !keep.contains(id)) {
        c.execute("DELETE FROM calendars WHERE id = ?1", [&id])?;
        c.execute("DELETE FROM fired_reminders WHERE calendar_id = ?1", [&id])?;
    }
    Ok(())
}

pub fn save_sync_state(c: &Connection, id: &str, token: Option<&str>, window: Option<(i64, i64)>) -> Result<()> {
    c.execute(
        "UPDATE calendars SET sync_token = ?2, last_synced_at = ?3 WHERE id = ?1",
        params![id, token, crate::db::now_ts()],
    )?;
    if let Some((s, e)) = window {
        c.execute("UPDATE calendars SET window_start = ?2, window_end = ?3 WHERE id = ?1", params![id, s, e])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Events

pub fn upsert_event(c: &Connection, calendar_id: &str, e: &GEvent) -> Result<()> {
    if e.status.as_deref() == Some("cancelled") {
        delete_event(c, calendar_id, &e.id)?;
        return Ok(());
    }
    let (Some(start), Some(end)) = (&e.start, &e.end) else { return Ok(()) };
    let all_day = start.date.is_some();
    let (start_date, end_date, start_ts, end_ts) = if all_day {
        let s = start.date.clone();
        let e_ = end.date.clone().or_else(|| s.as_deref().and_then(parse_date).map(|d| add_days(d, 1).to_string()));
        (s, e_, None, None)
    } else {
        let s = start.date_time.as_deref().and_then(parse_instant);
        let e_ = end.date_time.as_deref().and_then(parse_instant).or(s);
        (None, None, s, e_)
    };
    if start_date.is_none() && start_ts.is_none() {
        return Ok(());
    }
    let me = e.self_attendee();
    let organizer_self = e.organizer.as_ref().and_then(|o| o.is_self).unwrap_or(false);
    c.execute(
        "INSERT OR REPLACE INTO events(calendar_id, event_id, recurring_event_id, ical_uid, status, title, location,
            description, all_day, start_date, end_date, start_ts, end_ts, time_zone, color_id, self_response,
            organizer_email, organizer_self, attendee_count, conference_url, html_link, event_type, transparency,
            reminders, guests_can_modify, updated)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22,
            ?23, ?24, ?25, ?26)",
        params![
            calendar_id,
            e.id,
            e.recurring_event_id,
            e.ical_uid,
            e.status.as_deref().unwrap_or("confirmed"),
            e.summary.as_deref().unwrap_or(""),
            e.location,
            e.description,
            all_day,
            start_date,
            end_date,
            start_ts,
            end_ts,
            start.time_zone,
            e.color_id,
            me.and_then(|a| a.response_status.clone()),
            e.organizer.as_ref().and_then(|o| o.email.clone()),
            organizer_self,
            e.attendees.as_ref().map(|a| a.len()).unwrap_or(0) as i64,
            e.conference_url(),
            e.html_link,
            e.event_type.as_deref().unwrap_or("default"),
            e.transparency,
            e.reminders.as_ref().and_then(|r| serde_json::to_string(r).ok()),
            e.guests_can_modify.unwrap_or(false),
            e.updated,
        ],
    )?;
    Ok(())
}

pub fn delete_event(c: &Connection, calendar_id: &str, event_id: &str) -> Result<()> {
    c.execute("DELETE FROM events WHERE calendar_id = ?1 AND event_id = ?2", params![calendar_id, event_id])?;
    Ok(())
}

/// Deletes a recurring series: its master and every cached instance.
pub fn delete_series(c: &Connection, calendar_id: &str, master_id: &str) -> Result<()> {
    c.execute(
        "DELETE FROM events WHERE calendar_id = ?1 AND (event_id = ?2 OR recurring_event_id = ?2)",
        params![calendar_id, master_id],
    )?;
    Ok(())
}

pub fn replace_all(c: &Connection, calendar_id: &str, events: &[GEvent]) -> Result<()> {
    c.execute("DELETE FROM events WHERE calendar_id = ?1", [calendar_id])?;
    for e in events {
        upsert_event(c, calendar_id, e)?;
    }
    Ok(())
}

const EVENT_COLS: &str = "e.calendar_id, e.event_id, e.recurring_event_id, e.title, e.location, e.all_day,
    e.start_date, e.end_date, e.start_ts, e.end_ts, e.color_id, e.status, e.self_response, e.attendee_count,
    e.organizer_self, e.conference_url, e.html_link, e.event_type, e.transparency, e.guests_can_modify,
    c.access_role";

fn instance_row(r: &Row<'_>) -> rusqlite::Result<EventInstance> {
    let all_day: bool = r.get(5)?;
    let (start, end) = if all_day {
        (r.get::<_, Option<String>>(6)?.unwrap_or_default(), r.get::<_, Option<String>>(7)?.unwrap_or_default())
    } else {
        (
            r.get::<_, Option<i64>>(8)?.map(ts_to_rfc3339).unwrap_or_default(),
            r.get::<_, Option<i64>>(9)?.map(ts_to_rfc3339).unwrap_or_default(),
        )
    };
    let access: String = r.get(20)?;
    let writable = access == "owner" || access == "writer";
    let organizer_self: bool = r.get(14)?;
    let attendee_count: i64 = r.get(13)?;
    let guests_can_modify: bool = r.get(19)?;
    let color_id: Option<String> = r.get(10)?;
    Ok(EventInstance {
        calendar_id: r.get(0)?,
        event_id: r.get(1)?,
        recurring_event_id: r.get(2)?,
        title: r.get(3)?,
        location: r.get(4)?,
        all_day,
        start,
        end,
        color: event_color(color_id.as_deref()),
        status: r.get(11)?,
        self_response: r.get(12)?,
        attendee_count,
        organizer_self,
        conference_url: r.get(15)?,
        html_link: r.get(16)?,
        event_type: r.get(17)?,
        transparent: r.get::<_, Option<String>>(18)?.as_deref() == Some("transparent"),
        can_edit: writable && (organizer_self || guests_can_modify || attendee_count == 0),
    })
}

/// Instances overlapping [start, end) in visible calendars.
pub fn events_in_range(c: &Connection, start_ts: i64, end_ts: i64, start_date: &str, end_date: &str) -> Result<Vec<EventInstance>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {EVENT_COLS} FROM events e JOIN calendars c ON c.id = e.calendar_id
         JOIN accounts a ON a.id = c.account_id
         WHERE c.visible = 1 AND a.calendar_enabled = 1 AND e.status != 'cancelled' AND (
            (e.all_day = 0 AND e.start_ts < ?2 AND (e.end_ts > ?1 OR (e.end_ts = e.start_ts AND e.start_ts >= ?1)))
            OR (e.all_day = 1 AND e.start_date < ?4 AND e.end_date > ?3))
         ORDER BY e.all_day DESC, COALESCE(e.start_ts, 0), e.start_date, e.title"
    ))?;
    Ok(stmt
        .query_map(params![start_ts, end_ts, start_date, end_date], instance_row)?
        .collect::<rusqlite::Result<_>>()?)
}

/// Most results a title search returns.
pub const SEARCH_LIMIT: usize = 500;

/// Cached instances in visible calendars whose title contains `query`, ignoring case in any
/// script (SQLite's LIKE and lower() only fold ASCII, so matching happens here), by start.
pub fn search_events(c: &Connection, query: &str) -> Result<Vec<EventInstance>> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = c.prepare(&format!(
        "SELECT {EVENT_COLS} FROM events e JOIN calendars c ON c.id = e.calendar_id
         JOIN accounts a ON a.id = c.account_id
         WHERE c.visible = 1 AND a.calendar_enabled = 1 AND e.status != 'cancelled' AND e.title != ''
         ORDER BY COALESCE(e.start_date, date(e.start_ts, 'unixepoch')), e.all_day DESC, COALESCE(e.start_ts, 0), e.title"
    ))?;
    let mut found = Vec::new();
    for row in stmt.query_map([], instance_row)? {
        let ev = row?;
        if ev.title.to_lowercase().contains(&needle) {
            found.push(ev);
            if found.len() == SEARCH_LIMIT {
                break;
            }
        }
    }
    Ok(found)
}

pub fn instance(c: &Connection, calendar_id: &str, event_id: &str) -> Result<Option<EventInstance>> {
    Ok(c.query_row(
        &format!(
            "SELECT {EVENT_COLS} FROM events e JOIN calendars c ON c.id = e.calendar_id
             WHERE e.calendar_id = ?1 AND e.event_id = ?2"
        ),
        params![calendar_id, event_id],
        instance_row,
    )
    .optional()?)
}

/// Converts a Google event to an instance without touching the database.
pub fn instance_from(calendar: &CalendarInfo, e: &GEvent) -> Option<EventInstance> {
    let start = e.start.as_ref()?;
    let end = e.end.as_ref()?;
    let all_day = start.date.is_some();
    let (s, en) = if all_day {
        (start.date.clone()?, end.date.clone().unwrap_or_default())
    } else {
        (
            ts_to_rfc3339(start.date_time.as_deref().and_then(parse_instant)?),
            ts_to_rfc3339(end.date_time.as_deref().and_then(parse_instant)?),
        )
    };
    let organizer_self = e.organizer.as_ref().and_then(|o| o.is_self).unwrap_or(false);
    let attendee_count = e.attendees.as_ref().map(|a| a.len()).unwrap_or(0) as i64;
    Some(EventInstance {
        calendar_id: calendar.id.clone(),
        event_id: e.id.clone(),
        recurring_event_id: e.recurring_event_id.clone(),
        title: e.summary.clone().unwrap_or_default(),
        location: e.location.clone(),
        all_day,
        start: s,
        end: en,
        color: event_color(e.color_id.as_deref()),
        status: e.status.clone().unwrap_or_else(|| "confirmed".into()),
        self_response: e.self_attendee().and_then(|a| a.response_status.clone()),
        attendee_count,
        organizer_self,
        conference_url: e.conference_url(),
        html_link: e.html_link.clone(),
        event_type: e.event_type.clone().unwrap_or_else(|| "default".into()),
        transparent: e.transparency.as_deref() == Some("transparent"),
        can_edit: calendar.writable() && (organizer_self || e.guests_can_modify.unwrap_or(false) || attendee_count == 0),
    })
}

/// Popup reminders that apply to a cached event (its overrides or the calendar default).
pub fn effective_reminders(event_reminders: Option<&str>, calendar_default: &[Reminder]) -> Vec<i64> {
    let parsed: Option<super::google::GReminders> = event_reminders.and_then(|s| serde_json::from_str(s).ok());
    let list: Vec<Reminder> = match parsed {
        Some(r) if r.use_default == Some(false) => r.overrides.unwrap_or_default(),
        _ => calendar_default.to_vec(),
    };
    let mut minutes: Vec<i64> = list.into_iter().filter(|r| r.method == "popup").map(|r| r.minutes).collect();
    minutes.sort_unstable();
    minutes.dedup();
    minutes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Db, Priority};

    #[test]
    fn bounds_parse_dates_and_instants() {
        let (ts, d) = parse_bound("2026-12-07T09:00:00Z").unwrap();
        assert_eq!(ts, 1796634000);
        assert_eq!(d.len(), 10);
        let (_, d) = parse_bound("2026-12-07").unwrap();
        assert_eq!(d, "2026-12-07");
    }

    #[test]
    fn colors_map_to_modern_palette() {
        assert_eq!(modern_calendar_color("#9FE1E7"), "#039be5");
        assert_eq!(modern_calendar_color("#123456"), "#123456");
        assert_eq!(event_color(Some("11")).as_deref(), Some("#d50000"));
    }

    #[test]
    fn reminders_fall_back_to_calendar_default() {
        let def = vec![Reminder { method: "popup".into(), minutes: 10 }, Reminder { method: "email".into(), minutes: 30 }];
        assert_eq!(effective_reminders(None, &def), vec![10]);
        assert_eq!(effective_reminders(Some(r#"{"useDefault":true}"#), &def), vec![10]);
        assert_eq!(
            effective_reminders(Some(r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":5},{"method":"popup","minutes":60}]}"#), &def),
            vec![5, 60]
        );
        assert!(effective_reminders(Some(r#"{"useDefault":false}"#), &def).is_empty());
    }

    #[test]
    fn range_query_finds_timed_and_all_day_events() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            c.execute("INSERT INTO accounts(id, kind, email, color, created_at) VALUES ('a', 'google', 'me@x', '#000', 0)", [])?;
            save_calendar_list(c, "a", &[GCalendar { id: "me@x".into(), summary: Some("Me".into()), access_role: Some("owner".into()), primary: Some(true), ..Default::default() }])?;
            let cal = calendar_id("a", "me@x");
            let timed: GEvent = serde_json::from_value(serde_json::json!({
                "id": "t1", "summary": "Lunch",
                "start": {"dateTime": "2026-12-07T12:00:00Z"}, "end": {"dateTime": "2026-12-07T13:00:00Z"}
            }))?;
            let allday: GEvent = serde_json::from_value(serde_json::json!({
                "id": "d1", "summary": "Trip", "start": {"date": "2026-12-06"}, "end": {"date": "2026-12-09"}
            }))?;
            let cancelled: GEvent = serde_json::from_value(serde_json::json!({ "id": "t1", "status": "cancelled" }))?;
            replace_all(c, &cal, &[timed, allday])?;
            let found = events_in_range(c, 1796601600, 1796688000, "2026-12-07", "2026-12-08")?;
            assert_eq!(found.len(), 2);
            assert!(found[0].all_day);
            assert_eq!(found[1].start, "2026-12-07T12:00:00Z");
            assert!(found[1].can_edit);
            upsert_event(c, &cal, &cancelled)?;
            assert_eq!(events_in_range(c, 1796601600, 1796688000, "2026-12-07", "2026-12-08")?.len(), 1);
            // Outside the range.
            assert!(events_in_range(c, 1796774400, 1796860800, "2026-12-09", "2026-12-10")?.is_empty());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn title_search_ignores_case_in_any_script_and_skips_hidden_calendars() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            c.execute("INSERT INTO accounts(id, kind, email, color, created_at) VALUES ('a', 'google', 'me@x', '#000', 0)", [])?;
            save_calendar_list(
                c,
                "a",
                &[
                    GCalendar { id: "me@x".into(), summary: Some("Me".into()), access_role: Some("owner".into()), primary: Some(true), ..Default::default() },
                    GCalendar { id: "team@x".into(), summary: Some("Team".into()), access_role: Some("reader".into()), ..Default::default() },
                ],
            )?;
            let ev = |id: &str, title: &str, start: serde_json::Value, end: serde_json::Value| -> serde_json::Result<GEvent> {
                serde_json::from_value(serde_json::json!({ "id": id, "summary": title, "start": start, "end": end }))
            };
            let at = |t: &str| serde_json::json!({ "dateTime": t });
            let day = |d: &str| serde_json::json!({ "date": d });
            let me = calendar_id("a", "me@x");
            replace_all(
                c,
                &me,
                &[
                    ev("r2", "Design REVIEW", at("2026-12-09T10:00:00Z"), at("2026-12-09T11:00:00Z"))?,
                    ev("r1", "Code review", at("2026-12-01T10:00:00Z"), at("2026-12-01T11:00:00Z"))?,
                    ev("r3", "Review week", day("2026-12-09"), day("2026-12-10"))?,
                    ev("x1", "Lunch", at("2026-12-02T12:00:00Z"), at("2026-12-02T13:00:00Z"))?,
                    ev("ru", "Собеседование в ЕПАМ", at("2026-12-15T11:30:00Z"), at("2026-12-15T12:00:00Z"))?,
                ],
            )?;
            let team = calendar_id("a", "team@x");
            replace_all(c, &team, &[ev("h1", "Team review", at("2026-12-03T10:00:00Z"), at("2026-12-03T11:00:00Z"))?])?;
            c.execute("UPDATE calendars SET visible = 0 WHERE id = ?1", [&team])?;

            let titles = |q: &str| -> Result<Vec<String>> { Ok(search_events(c, q)?.into_iter().map(|e| e.title).collect()) };
            // By start; on one day the all-day event comes first.
            assert_eq!(titles("review")?, ["Code review", "Review week", "Design REVIEW"]);
            assert_eq!(titles("  собеседование ")?, ["Собеседование в ЕПАМ"]);
            assert!(titles("")?.is_empty());
            assert!(titles("standup")?.is_empty());

            upsert_event(c, &me, &serde_json::from_value(serde_json::json!({ "id": "r1", "status": "cancelled" }))?)?;
            assert_eq!(titles("review")?, ["Review week", "Design REVIEW"]);
            Ok(())
        })
        .unwrap();
    }
}
