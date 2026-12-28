//! Google calendars: sync, queries, editing and reminders.
//!
//! Each calendar keeps two things in step: a change feed (`syncToken`, master events) that says
//! *what* changed, and a cache of expanded instances (`singleEvents=true`) over a window around
//! today that the views read. Google expands recurrences, so no local RRULE engine is needed.

pub mod google;
pub mod reminders;
pub mod store;
#[cfg(test)]
mod sync_tests;

use std::collections::HashSet;
use std::time::Duration;

use serde_json::{Value, json};

use crate::Core;
use crate::db::Priority;
use crate::error::{Error, Result};
use crate::events::ChangeSet;
use crate::models::{
    Address, Attendee, CalendarInfo, ColorOption, EditScope, EventDetail, EventInput, EventInstance,
};
use google::{Api, GEvent, seg};
use store::{SyncState, add_days, local_midnight, today, ts_to_rfc3339};

/// Days of history and future kept in the instance cache.
const PAST_DAYS: i64 = 90;
const FUTURE_DAYS: i64 = 365;
/// The cache never grows beyond this many days on either side.
const MAX_DAYS: i64 = 5 * 366;
/// Above this many changed series in one feed, refetch the whole window instead.
const SERIES_REFETCH_LIMIT: usize = 5;

fn desired_window() -> (i64, i64) {
    let t = today();
    (local_midnight(add_days(t, -PAST_DAYS)), local_midnight(add_days(t, FUTURE_DAYS)))
}

impl Core {
    // ------------------------------------------------------------------------------------------
    // Sync

    /// Syncs the calendar list and every calendar of a Google account.
    pub async fn sync_calendars(&self, account_id: &str) -> Result<()> {
        let api = Api::new(self, account_id);
        let list = api.calendar_list().await?;
        let id = account_id.to_string();
        self.db
            .write(Priority::Low, move |c| store::save_calendar_list(c, &id, &list))
            .await?;
        self.events.changed(ChangeSet::CALENDAR);

        let states = {
            let id = account_id.to_string();
            self.db.read(move |c| store::sync_states(c, &id)).await?
        };
        let mut first_error = None;
        for state in states {
            if let Err(e) = self.sync_calendar(account_id, &state).await {
                if matches!(e, Error::AuthRequired(_)) {
                    return Err(e);
                }
                tracing::warn!(calendar = %state.remote_id, "calendar sync failed: {e}");
                first_error.get_or_insert(e);
            }
        }
        match first_error {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    async fn sync_calendar(&self, account_id: &str, state: &SyncState) -> Result<()> {
        let api = Api::new(self, account_id);
        let (want_start, want_end) = desired_window();
        let window = match (state.window_start, state.window_end) {
            (Some(s), Some(e)) => (s.min(want_start), e.max(want_end)),
            _ => (want_start, want_end),
        };
        let window_ok = matches!((state.window_start, state.window_end), (Some(s), Some(e)) if s <= want_start && e >= want_end);

        let Some(token) = state.sync_token.clone().filter(|_| window_ok) else {
            return self.full_calendar_sync(account_id, state, window).await;
        };
        let (changes, next_token) = match api.changes(&state.remote_id, &token).await {
            Ok(r) => r,
            Err(Error::Google { status: 410, .. }) => {
                tracing::info!(calendar = %state.remote_id, "sync token expired; full resync");
                return self.full_calendar_sync(account_id, state, window).await;
            }
            Err(e) => return Err(e),
        };
        if changes.is_empty() {
            let id = state.id.clone();
            let t = next_token.or(Some(token));
            self.db
                .write(Priority::Low, move |c| store::save_sync_state(c, &id, t.as_deref(), None))
                .await?;
            return Ok(());
        }

        let mut series: HashSet<String> = HashSet::new();
        let mut singles: Vec<GEvent> = Vec::new();
        for e in changes {
            if let Some(master) = &e.recurring_event_id {
                series.insert(master.clone());
            } else if e.recurrence.is_some() {
                series.insert(e.id.clone());
            } else {
                singles.push(e);
            }
        }
        if series.len() > SERIES_REFETCH_LIMIT {
            return self.full_calendar_sync(account_id, state, window).await;
        }

        let (min, max) = (ts_to_rfc3339(window.0), ts_to_rfc3339(window.1));
        let mut refreshed: Vec<(String, Vec<GEvent>)> = Vec::new();
        for master in series {
            match api.series_instances(&state.remote_id, &master, &min, &max).await {
                Ok(instances) => refreshed.push((master, instances)),
                // The series was deleted.
                Err(Error::NotFound(_)) | Err(Error::Google { status: 410, .. }) => refreshed.push((master, vec![])),
                Err(e) => return Err(e),
            }
        }
        let id = state.id.clone();
        self.db
            .write(Priority::Low, move |c| {
                for e in &singles {
                    store::upsert_event(c, &id, e)?;
                }
                for (master, instances) in &refreshed {
                    store::delete_series(c, &id, master)?;
                    for e in instances {
                        store::upsert_event(c, &id, e)?;
                    }
                }
                store::save_sync_state(c, &id, next_token.as_deref(), None)
            })
            .await?;
        self.events.changed(ChangeSet::CALENDAR);
        Ok(())
    }

    async fn full_calendar_sync(&self, account_id: &str, state: &SyncState, window: (i64, i64)) -> Result<()> {
        let api = Api::new(self, account_id);
        // Take the token first: changes made while the window loads then show up next time.
        let token = api.initial_sync_token(&state.remote_id).await?;
        let events = api
            .instances_in_range(&state.remote_id, &ts_to_rfc3339(window.0), &ts_to_rfc3339(window.1))
            .await?;
        tracing::debug!(calendar = %state.remote_id, count = events.len(), "calendar window loaded");
        let id = state.id.clone();
        self.db
            .write(Priority::Low, move |c| {
                store::replace_all(c, &id, &events)?;
                store::save_sync_state(c, &id, token.as_deref(), Some(window))
            })
            .await?;
        self.events.changed(ChangeSet::CALENDAR);
        Ok(())
    }

    /// Loads instances for a range outside the cached window (the user navigated far away).
    async fn ensure_range(&self, start_ts: i64, end_ts: i64) -> Result<()> {
        let today_ts = local_midnight(today());
        let lo_cap = today_ts - MAX_DAYS * 86_400;
        let hi_cap = today_ts + MAX_DAYS * 86_400;
        let (start_ts, end_ts) = (start_ts.max(lo_cap), end_ts.min(hi_cap));
        if start_ts >= end_ts {
            return Ok(());
        }
        let rows: Vec<(String, String, String, i64, i64)> = self
            .db
            .read(|c| {
                let mut stmt = c.prepare(
                    "SELECT c.id, c.account_id, c.remote_id, c.window_start, c.window_end FROM calendars c
                     JOIN accounts a ON a.id = c.account_id
                     WHERE c.visible = 1 AND a.calendar_enabled = 1 AND a.status != 'needsAuth'
                       AND c.window_start IS NOT NULL",
                )?;
                Ok(stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
                    .collect::<rusqlite::Result<_>>()?)
            })
            .await?;
        for (id, account_id, remote_id, ws, we) in rows {
            let mut parts = Vec::new();
            if start_ts < ws {
                parts.push((start_ts, ws));
            }
            if end_ts > we {
                parts.push((we, end_ts));
            }
            if parts.is_empty() {
                continue;
            }
            let api = Api::new(self, &account_id);
            let mut events = Vec::new();
            for (s, e) in &parts {
                events.extend(api.instances_in_range(&remote_id, &ts_to_rfc3339(*s), &ts_to_rfc3339(*e)).await?);
            }
            let (nws, nwe) = (ws.min(start_ts), we.max(end_ts));
            self.db
                .write(Priority::High, move |c| {
                    for e in &events {
                        store::upsert_event(c, &id, e)?;
                    }
                    c.execute(
                        "UPDATE calendars SET window_start = ?2, window_end = ?3 WHERE id = ?1",
                        rusqlite::params![id, nws, nwe],
                    )?;
                    Ok(())
                })
                .await?;
        }
        Ok(())
    }

    /// Runs the change feed of one calendar right after an edit.
    async fn resync_calendar(&self, calendar_id: &str) {
        let id = calendar_id.to_string();
        let state = self
            .db
            .read(move |c| {
                use rusqlite::OptionalExtension;
                Ok(c.query_row(
                    "SELECT account_id, id, remote_id, sync_token, window_start, window_end FROM calendars WHERE id = ?1",
                    [&id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            SyncState {
                                id: r.get(1)?,
                                remote_id: r.get(2)?,
                                sync_token: r.get(3)?,
                                window_start: r.get(4)?,
                                window_end: r.get(5)?,
                            },
                        ))
                    },
                )
                .optional()?)
            })
            .await;
        if let Ok(Some((account_id, state))) = state
            && let Err(e) = self.sync_calendar(&account_id, &state).await
        {
            tracing::warn!("calendar refresh after edit failed: {e}");
        }
    }

    // ------------------------------------------------------------------------------------------
    // Queries

    pub async fn calendars(&self) -> Result<Vec<CalendarInfo>> {
        self.db.read(store::calendars).await
    }

    pub async fn set_calendar_visible(&self, calendar_id: &str, visible: bool) -> Result<()> {
        let id = calendar_id.to_string();
        self.db
            .write(Priority::High, move |c| {
                c.execute("UPDATE calendars SET visible = ?2 WHERE id = ?1", rusqlite::params![id, visible])?;
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet::CALENDAR);
        Ok(())
    }

    pub async fn set_account_calendars_visible(&self, account_id: &str, visible: bool) -> Result<()> {
        let id = account_id.to_string();
        self.db
            .write(Priority::High, move |c| {
                c.execute("UPDATE calendars SET visible = ?2 WHERE account_id = ?1", rusqlite::params![id, visible])?;
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet::CALENDAR);
        Ok(())
    }

    /// Instances overlapping [start, end) — each a date or an instant.
    pub async fn events_between(&self, start: &str, end: &str) -> Result<Vec<EventInstance>> {
        let (start_ts, start_date) =
            store::parse_bound(start).ok_or_else(|| Error::Invalid(format!("bad start '{start}'")))?;
        let (end_ts, end_date) = store::parse_bound(end).ok_or_else(|| Error::Invalid(format!("bad end '{end}'")))?;
        // Far-away ranges are fetched on demand; offline, the cache answers alone.
        if let Ok(Err(e)) = tokio::time::timeout(Duration::from_secs(15), self.ensure_range(start_ts, end_ts)).await {
            tracing::debug!("could not load calendar range: {e}");
        }
        self.db
            .read(move |c| store::events_in_range(c, start_ts, end_ts, &start_date, &end_date))
            .await
    }

    /// Meetings that are on now or start within `hours`, soonest first: timed, not declined,
    /// and not focus time, out of office or a working location. Read from the cache only.
    pub async fn upcoming_events(&self, hours: i64) -> Result<Vec<EventInstance>> {
        let now = jiff::Timestamp::now().as_second();
        let end = now + hours * 3600;
        let all = self.db.read(move |c| store::events_in_range(c, now, end, "", "")).await?;
        Ok(all
            .into_iter()
            .filter(|e| !e.all_day && e.event_type == "default" && e.self_response.as_deref() != Some("declined"))
            .collect())
    }

    /// Synced events whose title contains `query` (any case), in visible calendars, by start.
    /// Only what is cached is searched: the synced window plus any range the user has opened.
    pub async fn search_events(&self, query: &str) -> Result<Vec<EventInstance>> {
        let query = query.to_string();
        self.db.read(move |c| store::search_events(c, &query)).await
    }

    pub fn event_colors(&self) -> Vec<ColorOption> {
        store::EVENT_COLORS
            .iter()
            .map(|(id, bg)| ColorOption {
                id: id.to_string(),
                background: bg.to_string(),
                foreground: if *id == "5" { "#1d1d1d".into() } else { "#ffffff".into() },
            })
            .collect()
    }

    async fn calendar_info(&self, calendar_id: &str) -> Result<CalendarInfo> {
        let id = calendar_id.to_string();
        self.db
            .read(move |c| store::calendar(c, &id))
            .await?
            .ok_or_else(|| Error::NotFound("calendar".into()))
    }

    /// Full details, read live from Google (falls back to the cache when offline).
    pub async fn event_detail(&self, calendar_id: &str, event_id: &str) -> Result<EventDetail> {
        let cal = self.calendar_info(calendar_id).await?;
        let api = Api::new(self, &cal.account_id);
        match api.event(&cal.remote_id, event_id).await {
            Ok(e) => {
                let recurrence = match &e.recurring_event_id {
                    Some(master) => api.event(&cal.remote_id, master).await.ok().and_then(|m| m.recurrence).unwrap_or_default(),
                    None => e.recurrence.clone().unwrap_or_default(),
                };
                let instance = store::instance_from(&cal, &e).ok_or_else(|| Error::NotFound("event".into()))?;
                Ok(detail_from(instance, &e, recurrence))
            }
            Err(e) if e.is_transient() => {
                let (cid, eid) = (calendar_id.to_string(), event_id.to_string());
                let row = self.db.read(move |c| store::instance(c, &cid, &eid)).await?;
                let instance = row.ok_or(e)?;
                Ok(EventDetail {
                    instance,
                    description: None,
                    organizer: None,
                    attendees: vec![],
                    guests_can_modify: false,
                    recurrence: vec![],
                    use_default_reminders: true,
                    reminders: vec![],
                    color_id: None,
                    visibility: None,
                    time_zone: None,
                })
            }
            Err(e) => Err(e),
        }
    }

    // ------------------------------------------------------------------------------------------
    // Editing

    pub async fn create_event(&self, input: EventInput) -> Result<EventInstance> {
        let cal = self.calendar_info(&input.calendar_id).await?;
        if !cal.writable() {
            return Err(Error::Invalid(format!("You can't add events to {}", cal.name)));
        }
        let mut body = event_body(&input)?;
        if !input.recurrence.is_empty() {
            body["recurrence"] = json!(input.recurrence);
        }
        if input.add_conference {
            body["conferenceData"] = json!({
                "createRequest": { "requestId": uuid::Uuid::new_v4().to_string(), "conferenceSolutionKey": { "type": "hangoutsMeet" } }
            });
        }
        let api = Api::new(self, &cal.account_id);
        let mut q = vec![("conferenceDataVersion", "1".to_string())];
        if !input.attendees.is_empty() {
            q.push(("sendUpdates", "all".into()));
        }
        let created: GEvent = serde_json::from_value(
            api.send(reqwest::Method::POST, &format!("/calendars/{}/events", seg(&cal.remote_id)), &q, Some(&body))
                .await?,
        )?;
        let instance = store::instance_from(&cal, &created).ok_or_else(|| Error::Other("Google returned an incomplete event".into()))?;
        if created.recurrence.is_none() {
            let (cid, e) = (cal.id.clone(), created.clone());
            self.db.write(Priority::High, move |c| store::upsert_event(c, &cid, &e)).await?;
            self.events.changed(ChangeSet::CALENDAR);
        }
        self.resync_calendar(&cal.id).await;
        Ok(instance)
    }

    pub async fn update_event(&self, calendar_id: &str, event_id: &str, input: EventInput, scope: EditScope) -> Result<()> {
        let cal = self.calendar_info(calendar_id).await?;
        let api = Api::new(self, &cal.account_id);
        let current = api.event(&cal.remote_id, event_id).await?;
        let target_cal = self.calendar_info(&input.calendar_id).await.unwrap_or_else(|_| cal.clone());

        let mut body = event_body(&input)?;
        let (target_id, is_series) = match (&current.recurring_event_id, scope) {
            (Some(master), EditScope::All) => {
                // Shift the series by how much this occurrence moved.
                let master_event = api.event(&cal.remote_id, master).await?;
                shift_series_times(&mut body, &current, &master_event, &input)?;
                body["recurrence"] = json!(if input.recurrence.is_empty() {
                    master_event.recurrence.clone().unwrap_or_default()
                } else {
                    input.recurrence.clone()
                });
                (master.clone(), true)
            }
            (None, _) if current.recurrence.is_some() || !input.recurrence.is_empty() => {
                body["recurrence"] = json!(input.recurrence);
                (event_id.to_string(), true)
            }
            _ => (event_id.to_string(), false),
        };
        if input.add_conference && current.conference_url().is_none() {
            body["conferenceData"] = json!({
                "createRequest": { "requestId": uuid::Uuid::new_v4().to_string(), "conferenceSolutionKey": { "type": "hangoutsMeet" } }
            });
        }
        let notify = if current.attendees.as_ref().is_some_and(|a| !a.is_empty()) || !input.attendees.is_empty() { "all" } else { "none" };
        let q = vec![("conferenceDataVersion", "1".to_string()), ("sendUpdates", notify.to_string())];
        let path = format!("/calendars/{}/events/{}", seg(&cal.remote_id), seg(&target_id));
        let updated: GEvent = serde_json::from_value(api.send(reqwest::Method::PATCH, &path, &q, Some(&body)).await?)?;

        // Moving to another calendar of the same account.
        if target_cal.id != cal.id && target_cal.account_id == cal.account_id {
            api.send(
                reqwest::Method::POST,
                &format!("{path}/move"),
                &[("destination", target_cal.remote_id.clone()), ("sendUpdates", notify.into())],
                None,
            )
            .await?;
            let (cid, tid) = (cal.id.clone(), target_id.clone());
            self.db.write(Priority::High, move |c| store::delete_series(c, &cid, &tid)).await?;
            self.resync_calendar(&target_cal.id).await;
        } else if !is_series {
            let (cid, e) = (cal.id.clone(), updated);
            self.db.write(Priority::High, move |c| store::upsert_event(c, &cid, &e)).await?;
            self.events.changed(ChangeSet::CALENDAR);
        }
        self.resync_calendar(&cal.id).await;
        Ok(())
    }

    pub async fn delete_event(&self, calendar_id: &str, event_id: &str, scope: EditScope) -> Result<()> {
        let cal = self.calendar_info(calendar_id).await?;
        let api = Api::new(self, &cal.account_id);
        let current = api.event(&cal.remote_id, event_id).await?;
        let target = match (&current.recurring_event_id, scope) {
            (Some(master), EditScope::All) => master.clone(),
            _ => event_id.to_string(),
        };
        let notify = if current.organizer.as_ref().and_then(|o| o.is_self).unwrap_or(true)
            && current.attendees.as_ref().is_some_and(|a| !a.is_empty())
        {
            "all"
        } else {
            "none"
        };
        let r = api
            .send(
                reqwest::Method::DELETE,
                &format!("/calendars/{}/events/{}", seg(&cal.remote_id), seg(&target)),
                &[("sendUpdates", notify.to_string())],
                None,
            )
            .await;
        match r {
            Ok(_) | Err(Error::Google { status: 410, .. }) | Err(Error::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
        let (cid, tid, eid) = (cal.id.clone(), target, event_id.to_string());
        self.db
            .write(Priority::High, move |c| {
                store::delete_event(c, &cid, &eid)?;
                store::delete_series(c, &cid, &tid)
            })
            .await?;
        self.events.changed(ChangeSet::CALENDAR);
        self.resync_calendar(&cal.id).await;
        Ok(())
    }

    /// Answers an invitation: accepted, declined or tentative.
    pub async fn rsvp(&self, calendar_id: &str, event_id: &str, response: &str, scope: EditScope) -> Result<()> {
        if !matches!(response, "accepted" | "declined" | "tentative") {
            return Err(Error::Invalid(format!("unknown response '{response}'")));
        }
        let cal = self.calendar_info(calendar_id).await?;
        let api = Api::new(self, &cal.account_id);
        let mut event = api.event(&cal.remote_id, event_id).await?;
        if let (Some(master), EditScope::All) = (&event.recurring_event_id, scope) {
            event = api.event(&cal.remote_id, master).await?;
        }
        let mut attendees = event.attendees.clone().unwrap_or_default();
        let Some(me) = attendees.iter_mut().find(|a| a.is_self == Some(true)) else {
            return Err(Error::Invalid("You are not a guest of this event.".into()));
        };
        me.response_status = Some(response.to_string());
        api.send(
            reqwest::Method::PATCH,
            &format!("/calendars/{}/events/{}", seg(&cal.remote_id), seg(&event.id)),
            &[("sendUpdates", "all".to_string())],
            Some(&json!({ "attendees": attendees })),
        )
        .await?;
        let (cid, eid, resp) = (cal.id.clone(), event.id.clone(), response.to_string());
        self.db
            .write(Priority::High, move |c| {
                c.execute(
                    "UPDATE events SET self_response = ?3 WHERE calendar_id = ?1 AND (event_id = ?2 OR recurring_event_id = ?2)",
                    rusqlite::params![cid, eid, resp],
                )?;
                Ok(())
            })
            .await?;
        self.events.changed(ChangeSet::CALENDAR);
        self.resync_calendar(&cal.id).await;
        Ok(())
    }
}

fn detail_from(instance: EventInstance, e: &GEvent, recurrence: Vec<String>) -> EventDetail {
    let attendees = e
        .attendees
        .as_ref()
        .map(|list| {
            list.iter()
                .filter_map(|a| {
                    Some(Attendee {
                        email: a.email.clone()?,
                        name: a.display_name.clone(),
                        response: a.response_status.clone().unwrap_or_else(|| "needsAction".into()),
                        organizer: a.organizer.unwrap_or(false),
                        is_self: a.is_self.unwrap_or(false),
                        optional: a.optional.unwrap_or(false),
                        resource: a.resource.unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let reminders = e.reminders.clone().unwrap_or_default();
    EventDetail {
        instance,
        description: e.description.clone(),
        organizer: e.organizer.as_ref().and_then(|o| {
            Some(Address { name: o.display_name.clone(), email: o.email.clone()? })
        }),
        attendees,
        guests_can_modify: e.guests_can_modify.unwrap_or(false),
        recurrence,
        use_default_reminders: reminders.use_default.unwrap_or(true),
        reminders: reminders.overrides.unwrap_or_default(),
        color_id: e.color_id.clone(),
        visibility: e.visibility.clone(),
        time_zone: e.start.as_ref().and_then(|s| s.time_zone.clone()),
    }
}

/// The PATCH/POST body for the fields the editor controls.
fn event_body(input: &EventInput) -> Result<Value> {
    if input.title.trim().is_empty() && input.start.is_empty() {
        return Err(Error::Invalid("The event needs a start time.".into()));
    }
    let zone = input
        .time_zone
        .clone()
        .or_else(|| jiff::tz::TimeZone::system().iana_name().map(str::to_string))
        .unwrap_or_else(|| "UTC".into());
    let (start, end) = if input.all_day {
        let s = store::parse_date(&input.start).ok_or_else(|| Error::Invalid("bad start date".into()))?;
        let e = store::parse_date(&input.end).filter(|e| *e > s).unwrap_or_else(|| add_days(s, 1));
        (json!({ "date": s.to_string() }), json!({ "date": e.to_string() }))
    } else {
        let s = store::parse_instant(&input.start).ok_or_else(|| Error::Invalid("bad start time".into()))?;
        let e = store::parse_instant(&input.end).filter(|e| *e >= s).unwrap_or(s + 3600);
        (
            json!({ "dateTime": ts_to_rfc3339(s), "timeZone": zone }),
            json!({ "dateTime": ts_to_rfc3339(e), "timeZone": zone }),
        )
    };
    let reminders = if input.use_default_reminders {
        json!({ "useDefault": true })
    } else {
        json!({ "useDefault": false, "overrides": input.reminders })
    };
    Ok(json!({
        "summary": input.title.trim(),
        "description": input.description.clone().unwrap_or_default(),
        "location": input.location.clone().unwrap_or_default(),
        "start": start,
        "end": end,
        "attendees": input.attendees.iter().filter(|a| a.contains('@')).map(|a| json!({ "email": a.trim() })).collect::<Vec<_>>(),
        "reminders": reminders,
        "colorId": input.color_id,
        "transparency": if input.transparent { "transparent" } else { "opaque" },
    }))
}

/// For "all events" edits made from one occurrence: moves the master's start and end by the
/// difference between the occurrence's old and new times.
fn shift_series_times(body: &mut Value, occurrence: &GEvent, master: &GEvent, input: &EventInput) -> Result<()> {
    let (Some(occ_start), Some(m_start), Some(m_end)) = (occurrence.start.as_ref(), master.start.as_ref(), master.end.as_ref()) else {
        return Ok(());
    };
    if input.all_day != occ_start.date.is_some() || input.all_day != m_start.date.is_some() {
        // Switching between all-day and timed: the edited times start the series afresh.
        return Ok(());
    }
    if input.all_day {
        let (Some(old), Some(new_s), Some(new_e), Some(ms)) = (
            occ_start.date.as_deref().and_then(store::parse_date),
            store::parse_date(&input.start),
            store::parse_date(&input.end),
            m_start.date.as_deref().and_then(store::parse_date),
        ) else {
            return Ok(());
        };
        let delta = (local_midnight(new_s) - local_midnight(old)) / 86_400;
        let len = ((local_midnight(new_e) - local_midnight(new_s)) / 86_400).max(1);
        let s = add_days(ms, delta);
        body["start"] = json!({ "date": s.to_string() });
        body["end"] = json!({ "date": add_days(s, len).to_string() });
    } else {
        let (Some(old), Some(new_s), Some(new_e), Some(ms)) = (
            occ_start.date_time.as_deref().and_then(store::parse_instant),
            store::parse_instant(&input.start),
            store::parse_instant(&input.end),
            m_start.date_time.as_deref().and_then(store::parse_instant),
        ) else {
            return Ok(());
        };
        let s = ms + (new_s - old);
        let zone = m_start.time_zone.clone().or_else(|| m_end.time_zone.clone()).unwrap_or_else(|| "UTC".into());
        body["start"] = json!({ "dateTime": ts_to_rfc3339(s), "timeZone": zone });
        body["end"] = json!({ "dateTime": ts_to_rfc3339(s + (new_e - new_s).max(0)), "timeZone": zone });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn series_shift_keeps_master_date_and_moves_time() {
        let occ: GEvent = serde_json::from_value(json!({
            "id": "s_1", "recurringEventId": "s",
            "start": {"dateTime": "2026-12-09T10:00:00Z"}, "end": {"dateTime": "2026-12-09T10:30:00Z"}
        }))
        .unwrap();
        let master: GEvent = serde_json::from_value(json!({
            "id": "s", "recurrence": ["RRULE:FREQ=DAILY"],
            "start": {"dateTime": "2026-12-01T10:00:00Z", "timeZone": "Europe/Berlin"}, "end": {"dateTime": "2026-12-01T10:30:00Z"}
        }))
        .unwrap();
        let input = EventInput {
            start: "2026-12-09T11:00:00Z".into(),
            end: "2026-12-09T12:00:00Z".into(),
            title: "x".into(),
            ..Default::default()
        };
        let mut body = event_body(&input).unwrap();
        shift_series_times(&mut body, &occ, &master, &input).unwrap();
        assert_eq!(body["start"]["dateTime"], "2026-12-01T11:00:00Z");
        assert_eq!(body["end"]["dateTime"], "2026-12-01T12:00:00Z");
        assert_eq!(body["start"]["timeZone"], "Europe/Berlin");
    }

    #[test]
    fn all_day_body_defaults_to_one_day() {
        let input = EventInput { all_day: true, start: "2026-12-24".into(), end: "".into(), title: "Holiday".into(), use_default_reminders: true, ..Default::default() };
        let body = event_body(&input).unwrap();
        assert_eq!(body["start"]["date"], "2026-12-24");
        assert_eq!(body["end"]["date"], "2026-12-25");
        assert_eq!(body["reminders"]["useDefault"], true);
    }
}
