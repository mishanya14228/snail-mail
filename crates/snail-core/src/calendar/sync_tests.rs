//! Calendar sync against a mock Google Calendar API (wiremock).

use std::sync::Arc;

use serde_json::json;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::store::{add_days, today};
use crate::db::{Priority, now_ts};
use crate::events::NullSink;
use crate::models::AccountStatus;
use crate::secrets::SecretStoreKind;
use crate::{Core, CoreConfig, Error};

const ACCOUNT: &str = "acc";
const CAL: &str = "primarycal";

struct Fixture {
    core: Core,
    server: MockServer,
    _dir: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    let server = MockServer::start().await;
    let dir = tempfile::tempdir().unwrap();
    let config = CoreConfig {
        data_dir: dir.path().to_path_buf(),
        secret_store: SecretStoreKind::File,
        google_api_base: Some(server.uri()),
    };
    let core = Core::open(config, Arc::new(NullSink)).unwrap();
    core.db
        .write(Priority::High, |c| {
            c.execute(
                "INSERT INTO accounts(id, kind, email, color, created_at) VALUES (?1, 'google', 'me@example.com', '#000', 0)",
                [ACCOUNT],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    // A valid access token, so no OAuth refresh is attempted.
    *core.tokens.slot(ACCOUNT).lock().await = Some(("token".into(), now_ts() + 3600));
    Fixture { core, server, _dir: dir }
}

/// "YYYY-MM-DDTHH:MM:00Z" on the day `days` from today.
fn at(days: i64, hour: u32) -> String {
    format!("{}T{hour:02}:00:00Z", add_days(today(), days))
}

fn timed(id: &str, title: &str, days: i64, hour: u32) -> serde_json::Value {
    json!({ "id": id, "status": "confirmed", "summary": title,
            "start": { "dateTime": at(days, hour) }, "end": { "dateTime": at(days, hour + 1) } })
}

fn instance(id: &str, title: &str, days: i64) -> serde_json::Value {
    let mut e = timed(id, title, days, 9);
    e["recurringEventId"] = json!("s");
    e
}

async fn mount_calendar_list(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/users/me/calendarList"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [{ "id": CAL, "summary": "Me", "accessRole": "owner", "primary": true,
                        "selected": true, "backgroundColor": "#9fe1e7",
                        "defaultReminders": [{ "method": "popup", "minutes": 10 }] }]
        })))
        .mount(server)
        .await;
}

/// Mocks for one full sync: the token listing and the instance window.
async fn mount_full_sync(server: &MockServer, token: &str, items: serde_json::Value, times: u64) {
    Mock::given(method("GET"))
        .and(path(format!("/calendars/{CAL}/events")))
        .and(query_param("fields", "nextPageToken,nextSyncToken,items(id)"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [], "nextSyncToken": token })))
        .expect(times)
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(format!("/calendars/{CAL}/events")))
        .and(query_param("singleEvents", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": items })))
        .expect(times)
        .mount(server)
        .await;
}

async fn titles(core: &Core) -> Vec<String> {
    let start = today().to_string();
    let end = add_days(today(), 7).to_string();
    let mut t: Vec<String> = core.events_between(&start, &end).await.unwrap().into_iter().map(|e| e.title).collect();
    t.sort();
    t
}

#[tokio::test]
async fn full_then_incremental_sync() {
    let f = fixture().await;
    mount_calendar_list(&f.server).await;
    mount_full_sync(
        &f.server,
        "t1",
        json!([timed("e1", "Lunch", 1, 12), timed("e2", "Dentist", 2, 15), instance("s_1", "Standup", 1), instance("s_2", "Standup", 2)]),
        1,
    )
    .await;

    f.core.sync_calendars(ACCOUNT).await.unwrap();
    assert_eq!(titles(&f.core).await, ["Dentist", "Lunch", "Standup", "Standup"]);
    let cals = f.core.calendars().await.unwrap();
    assert_eq!(cals.len(), 1);
    assert_eq!(cals[0].color, "#039be5", "old palette color mapped to the modern one");
    assert!(cals[0].visible);

    // The change feed: e1 renamed, e2 cancelled, the series' master changed.
    Mock::given(method("GET"))
        .and(path(format!("/calendars/{CAL}/events")))
        .and(query_param("syncToken", "t1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [
                timed("e1", "Lunch (moved)", 1, 13),
                { "id": "e2", "status": "cancelled" },
                { "id": "s", "status": "confirmed", "summary": "Standup v2", "recurrence": ["RRULE:FREQ=DAILY"],
                  "start": { "dateTime": at(1, 9) }, "end": { "dateTime": at(1, 10) } }
            ],
            "nextSyncToken": "t2"
        })))
        .expect(1)
        .mount(&f.server)
        .await;
    Mock::given(method("GET"))
        .and(path(format!("/calendars/{CAL}/events/s/instances")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [instance("s_1", "Standup v2", 1)] })))
        .expect(1)
        .mount(&f.server)
        .await;

    f.core.sync_calendars(ACCOUNT).await.unwrap();
    assert_eq!(titles(&f.core).await, ["Lunch (moved)", "Standup v2"]);

    // The next sync uses the new token.
    Mock::given(method("GET"))
        .and(path(format!("/calendars/{CAL}/events")))
        .and(query_param("syncToken", "t2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [], "nextSyncToken": "t3" })))
        .expect(1)
        .mount(&f.server)
        .await;
    f.core.sync_calendars(ACCOUNT).await.unwrap();
    assert_eq!(titles(&f.core).await, ["Lunch (moved)", "Standup v2"]);
}

#[tokio::test]
async fn expired_sync_token_triggers_full_resync() {
    let f = fixture().await;
    mount_calendar_list(&f.server).await;
    // Two full syncs: the first one, and the one after the 410.
    mount_full_sync(&f.server, "t1", json!([timed("e1", "Lunch", 1, 12)]), 2).await;
    f.core.sync_calendars(ACCOUNT).await.unwrap();

    Mock::given(method("GET"))
        .and(path(format!("/calendars/{CAL}/events")))
        .and(query_param("syncToken", "t1"))
        .respond_with(ResponseTemplate::new(410).set_body_json(json!({
            "error": { "code": 410, "message": "Sync token is no longer valid, a full sync is required." }
        })))
        .expect(1)
        .mount(&f.server)
        .await;
    f.core.sync_calendars(ACCOUNT).await.unwrap();
    assert_eq!(titles(&f.core).await, ["Lunch"]);
}

#[tokio::test]
async fn rate_limit_is_retried() {
    let f = fixture().await;
    Mock::given(method("GET"))
        .and(path("/users/me/calendarList"))
        .respond_with(ResponseTemplate::new(429).set_body_json(json!({ "error": { "code": 429, "message": "Rate Limit Exceeded" } })))
        .up_to_n_times(1)
        .with_priority(1)
        .expect(1)
        .mount(&f.server)
        .await;
    mount_calendar_list(&f.server).await;
    mount_full_sync(&f.server, "t1", json!([]), 1).await;
    f.core.sync_calendars(ACCOUNT).await.unwrap();
    assert_eq!(f.core.calendars().await.unwrap().len(), 1);
}

#[tokio::test]
async fn revoked_access_marks_account_needs_sign_in() {
    let f = fixture().await;
    // Every request is rejected; the token refresh finds no saved sign-in.
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(401).set_body_json(json!({ "error": { "code": 401, "message": "Invalid Credentials" } })))
        .mount(&f.server)
        .await;
    let err = f.core.sync_calendars(ACCOUNT).await.unwrap_err();
    assert!(matches!(err, Error::AuthRequired(_)), "got {err:?}");
    let account = f.core.account(ACCOUNT).await.unwrap();
    assert_eq!(account.status, AccountStatus::NeedsAuth);
}

#[tokio::test]
async fn calendars_can_be_hidden() {
    let f = fixture().await;
    mount_calendar_list(&f.server).await;
    mount_full_sync(&f.server, "t1", json!([timed("e1", "Lunch", 1, 12)]), 1).await;
    f.core.sync_calendars(ACCOUNT).await.unwrap();
    let id = format!("{ACCOUNT}:{CAL}");

    f.core.set_calendar_visible(&id, false).await.unwrap();
    assert!(titles(&f.core).await.is_empty());
    f.core.set_account_calendars_visible(ACCOUNT, true).await.unwrap();
    assert_eq!(titles(&f.core).await, ["Lunch"]);
}
