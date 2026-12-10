//! Popup reminders for upcoming events, checked against wall-clock time.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use super::store::{self, local_midnight, parse_date, today};
use crate::Core;
use crate::db::{Priority, now_ts};
use crate::error::Result;
use crate::events::{CoreEvent, ReminderAlert};
use crate::models::Reminder;

/// A reminder whose time passed less than this long ago still fires (the Mac was asleep).
const LATE_GRACE_SECS: i64 = 15 * 60;
/// Google allows popup reminders up to four weeks ahead.
const LOOKAHEAD_DAYS: i64 = 29;

#[derive(Debug)]
struct Candidate {
    calendar_id: String,
    calendar_name: String,
    event_id: String,
    title: String,
    all_day: bool,
    start_ts: i64,
    start: String,
    location: Option<String>,
    conference_url: Option<String>,
    minutes: Vec<i64>,
}

/// Reminders due at `now` that have not fired yet. Marks them fired.
fn due(c: &Connection, now: i64) -> Result<Vec<ReminderAlert>> {
    let horizon = now + LOOKAHEAD_DAYS * 86_400;
    let today_s = store::add_days(today(), -1).to_string();
    let horizon_date = store::local_date(horizon).to_string();

    let mut defaults: HashMap<String, (String, Vec<Reminder>)> = HashMap::new();
    {
        let mut stmt = c.prepare(
            "SELECT c.id, c.name, c.default_reminders FROM calendars c JOIN accounts a ON a.id = c.account_id
             WHERE c.visible = 1 AND a.calendar_enabled = 1",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        for row in rows {
            let (id, name, json) = row?;
            defaults.insert(id, (name, serde_json::from_str(&json).unwrap_or_default()));
        }
    }

    let mut stmt = c.prepare(
        "SELECT e.calendar_id, e.event_id, e.title, e.all_day, e.start_ts, e.start_date, e.location, e.conference_url,
                e.reminders
         FROM events e JOIN calendars c ON c.id = e.calendar_id JOIN accounts a ON a.id = c.account_id
         WHERE c.visible = 1 AND a.calendar_enabled = 1 AND e.status != 'cancelled'
           AND COALESCE(e.self_response, '') != 'declined'
           AND ((e.all_day = 0 AND e.start_ts > ?1 AND e.start_ts <= ?2)
             OR (e.all_day = 1 AND e.start_date >= ?3 AND e.start_date <= ?4))",
    )?;
    let rows = stmt.query_map(params![now - 3600, horizon, today_s, horizon_date], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, bool>(3)?,
            r.get::<_, Option<i64>>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, Option<String>>(7)?,
            r.get::<_, Option<String>>(8)?,
        ))
    })?;
    let mut candidates = Vec::new();
    for row in rows {
        let (calendar_id, event_id, title, all_day, start_ts, start_date, location, conference_url, reminders) = row?;
        let Some((calendar_name, default)) = defaults.get(&calendar_id) else { continue };
        let (start_ts, start) = if all_day {
            let Some(d) = start_date.as_deref().and_then(parse_date) else { continue };
            (local_midnight(d), d.to_string())
        } else {
            let Some(ts) = start_ts else { continue };
            (ts, store::ts_to_rfc3339(ts))
        };
        let minutes = store::effective_reminders(reminders.as_deref(), default);
        if minutes.is_empty() {
            continue;
        }
        candidates.push(Candidate {
            calendar_id,
            calendar_name: calendar_name.clone(),
            event_id,
            title,
            all_day,
            start_ts,
            start,
            location,
            conference_url,
            minutes,
        });
    }

    let mut out = Vec::new();
    for cand in candidates {
        for &m in &cand.minutes {
            let fire_at = cand.start_ts - m * 60;
            let late = now - fire_at;
            // Due, and either recent or the event has not started yet.
            if late < 0 || (late > LATE_GRACE_SECS && now >= cand.start_ts) {
                continue;
            }
            let inserted = c.execute(
                "INSERT OR IGNORE INTO fired_reminders(calendar_id, event_id, start_key, minutes, fired_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![cand.calendar_id, cand.event_id, cand.start, m, now],
            )?;
            if inserted == 0 {
                continue;
            }
            out.push(ReminderAlert {
                calendar_id: cand.calendar_id.clone(),
                event_id: cand.event_id.clone(),
                calendar_name: cand.calendar_name.clone(),
                title: if cand.title.is_empty() { "(No title)".into() } else { cand.title.clone() },
                all_day: cand.all_day,
                start: cand.start.clone(),
                location: cand.location.clone(),
                conference_url: cand.conference_url.clone(),
                minutes_before: m,
            });
            // One alert per event per check, even if several reminders came due together.
            break;
        }
    }
    c.execute("DELETE FROM fired_reminders WHERE fired_at < ?1", [now - 40 * 86_400])?;
    Ok(out)
}

impl Core {
    /// Emits due event reminders. Called every few seconds by the scheduler.
    pub async fn check_reminders(&self) -> Result<()> {
        let settings = self.settings().await.unwrap_or_default();
        let now = now_ts();
        let alerts = self.db.write(Priority::Low, move |c| due(c, now)).await?;
        if !settings.notify_events {
            return Ok(());
        }
        for a in alerts {
            self.events.emit(CoreEvent::Reminder(a));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::google::{GCalendar, GEvent};
    use crate::db::{Db, Priority};

    #[test]
    fn fires_once_at_the_right_time() {
        let (db, _dir) = Db::open_temp();
        db.write_blocking(Priority::High, |c| {
            c.execute("INSERT INTO accounts(id, kind, email, color, created_at) VALUES ('a', 'google', 'me@x', '#000', 0)", [])?;
            store::save_calendar_list(
                c,
                "a",
                &[GCalendar {
                    id: "me@x".into(),
                    access_role: Some("owner".into()),
                    primary: Some(true),
                    default_reminders: Some(vec![Reminder { method: "popup".into(), minutes: 10 }]),
                    ..Default::default()
                }],
            )?;
            let cal = store::calendar_id("a", "me@x");
            let start = now_ts() + 3600;
            let e: GEvent = serde_json::from_value(serde_json::json!({
                "id": "e1", "summary": "Review",
                "start": {"dateTime": store::ts_to_rfc3339(start)}, "end": {"dateTime": store::ts_to_rfc3339(start + 1800)}
            }))?;
            let declined: GEvent = serde_json::from_value(serde_json::json!({
                "id": "e2", "summary": "Skip",
                "start": {"dateTime": store::ts_to_rfc3339(start)}, "end": {"dateTime": store::ts_to_rfc3339(start + 1800)},
                "attendees": [{"email": "me@x", "self": true, "responseStatus": "declined"}]
            }))?;
            store::replace_all(c, &cal, &[e, declined])?;

            assert!(due(c, start - 11 * 60)?.is_empty());
            let fired = due(c, start - 10 * 60 + 5)?;
            assert_eq!(fired.len(), 1);
            assert_eq!(fired[0].event_id, "e1");
            assert_eq!(fired[0].minutes_before, 10);
            assert!(due(c, start - 9 * 60)?.is_empty(), "fires only once");
            Ok(())
        })
        .unwrap();
    }
}
