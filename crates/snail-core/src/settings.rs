//! App-wide settings, stored as JSON in the `settings` table.

use rusqlite::{OptionalExtension, params};

use crate::Core;
use crate::db::Priority;
use crate::error::Result;
use crate::models::AppSettings;

const KEY: &str = "app";

impl Core {
    pub async fn settings(&self) -> Result<AppSettings> {
        self.db
            .read(|c| {
                let json: Option<String> =
                    c.query_row("SELECT value FROM settings WHERE key = ?1", [KEY], |r| r.get(0)).optional()?;
                Ok(json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
            })
            .await
    }

    pub async fn save_settings(&self, mut settings: AppSettings) -> Result<()> {
        settings.poll_minutes = settings.poll_minutes.clamp(1, 120);
        settings.week_start = settings.week_start.min(6);
        if ![0, 5, 10, 20].contains(&settings.undo_send_seconds) {
            settings.undo_send_seconds = 10;
        }
        if settings.remote_images != "always" {
            settings.remote_images = "never".into();
        }
        let json = serde_json::to_string(&settings)?;
        self.db
            .write(Priority::High, move |c| {
                c.execute(
                    "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![KEY, json],
                )?;
                Ok(())
            })
            .await?;
        // A new poll interval applies from the next wake-up.
        self.wake_all_workers();
        // Logos switched on start downloading now.
        self.scheduler.logo_wake.notify_one();
        Ok(())
    }
}
