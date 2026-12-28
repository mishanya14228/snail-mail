use rusqlite::Connection;

use crate::error::Result;

/// Ordered schema migrations. `PRAGMA user_version` records how many have run.
/// Never edit a migration that has shipped; append a new one instead.
const MIGRATIONS: &[&str] = &[
    // 1: initial schema
    r#"
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    -- Google Cloud OAuth "Desktop app" clients the user created. Google documents the client
    -- secret of installed apps as not confidential, so it lives here and not in the Keychain.
    CREATE TABLE google_clients (
        id            TEXT PRIMARY KEY,
        client_id     TEXT NOT NULL,
        client_secret TEXT,
        label         TEXT NOT NULL DEFAULT '',
        created_at    INTEGER NOT NULL
    );

    CREATE TABLE accounts (
        id                TEXT PRIMARY KEY,
        kind              TEXT NOT NULL CHECK (kind IN ('google', 'imap')),
        email             TEXT NOT NULL,
        name              TEXT NOT NULL DEFAULT '',
        color             TEXT NOT NULL,
        position          INTEGER NOT NULL DEFAULT 0,
        google_client     TEXT REFERENCES google_clients(id),
        imap_host         TEXT,
        imap_port         INTEGER,
        imap_security     TEXT,
        imap_username     TEXT,
        smtp_host         TEXT,
        smtp_port         INTEGER,
        smtp_security     TEXT,
        smtp_username     TEXT,
        signature         TEXT NOT NULL DEFAULT '',
        notify_mail       INTEGER NOT NULL DEFAULT 1,
        calendar_enabled  INTEGER NOT NULL DEFAULT 1,
        status            TEXT NOT NULL DEFAULT 'ok',
        status_message    TEXT,
        last_sync_at      INTEGER,
        created_at        INTEGER NOT NULL
    );

    CREATE TABLE folders (
        id              INTEGER PRIMARY KEY,
        account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        path            TEXT NOT NULL,
        name            TEXT NOT NULL,
        delimiter       TEXT,
        role            TEXT,
        attributes      TEXT NOT NULL DEFAULT '',
        selectable      INTEGER NOT NULL DEFAULT 1,
        sync_mode       TEXT NOT NULL DEFAULT 'lazy',
        uidvalidity     INTEGER,
        uidnext         INTEGER,
        highest_modseq  INTEGER,
        oldest_uid      INTEGER,
        complete        INTEGER NOT NULL DEFAULT 0,
        unread_count    INTEGER NOT NULL DEFAULT 0,
        total_count     INTEGER NOT NULL DEFAULT 0,
        last_synced_at  INTEGER,
        last_opened_at  INTEGER,
        UNIQUE (account_id, path)
    );
    CREATE INDEX folders_role ON folders(role);

    CREATE TABLE threads (
        id               INTEGER PRIMARY KEY,
        account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        subject          TEXT NOT NULL DEFAULT '',
        snippet          TEXT NOT NULL DEFAULT '',
        participants     TEXT NOT NULL DEFAULT '[]',
        last_date        INTEGER NOT NULL DEFAULT 0,
        message_count    INTEGER NOT NULL DEFAULT 0,
        unread_count     INTEGER NOT NULL DEFAULT 0,
        flagged          INTEGER NOT NULL DEFAULT 0,
        has_attachments  INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX threads_account_date ON threads(account_id, last_date DESC);
    CREATE INDEX threads_date ON threads(last_date DESC);

    -- Message-IDs seen in each thread, used to attach replies to the right thread.
    CREATE TABLE thread_keys (
        account_id  TEXT NOT NULL,
        key         TEXT NOT NULL,
        thread_id   INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        PRIMARY KEY (account_id, key)
    ) WITHOUT ROWID;
    CREATE INDEX thread_keys_thread ON thread_keys(thread_id);

    -- On Gmail one row per Gmail message id (it may sit in several folders);
    -- elsewhere one row per folder copy.
    CREATE TABLE messages (
        id               INTEGER PRIMARY KEY,
        account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        thread_id        INTEGER REFERENCES threads(id) ON DELETE SET NULL,
        gm_msgid         INTEGER,
        message_id       TEXT,
        in_reply_to      TEXT,
        refs             TEXT NOT NULL DEFAULT '',
        subject          TEXT NOT NULL DEFAULT '',
        from_name        TEXT,
        from_email       TEXT,
        to_json          TEXT NOT NULL DEFAULT '[]',
        cc_json          TEXT NOT NULL DEFAULT '[]',
        bcc_json         TEXT NOT NULL DEFAULT '[]',
        reply_to_json    TEXT NOT NULL DEFAULT '[]',
        date             INTEGER NOT NULL,
        size             INTEGER NOT NULL DEFAULT 0,
        snippet          TEXT NOT NULL DEFAULT '',
        has_attachments  INTEGER NOT NULL DEFAULT 0,
        seen             INTEGER NOT NULL DEFAULT 0,
        flagged          INTEGER NOT NULL DEFAULT 0,
        answered         INTEGER NOT NULL DEFAULT 0,
        draft            INTEGER NOT NULL DEFAULT 0,
        labels           TEXT NOT NULL DEFAULT '[]',
        body_state       INTEGER NOT NULL DEFAULT 0,  -- 0 none, 1 text parts only, 2 full source on disk
        structure        TEXT,                         -- JSON: text part sections from BODYSTRUCTURE
        list_unsubscribe TEXT,
        notified         INTEGER NOT NULL DEFAULT 0,
        created_at       INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX messages_gm ON messages(account_id, gm_msgid) WHERE gm_msgid IS NOT NULL;
    CREATE INDEX messages_thread ON messages(thread_id, date);
    CREATE INDEX messages_msgid ON messages(account_id, message_id);
    CREATE INDEX messages_body_pending ON messages(account_id, body_state, date DESC);

    CREATE TABLE message_locations (
        folder_id   INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
        uid         INTEGER NOT NULL,
        message_id  INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        modseq      INTEGER,
        PRIMARY KEY (folder_id, uid)
    ) WITHOUT ROWID;
    CREATE INDEX locations_message ON message_locations(message_id);

    -- Full-text index; rowid = messages.id.
    CREATE VIRTUAL TABLE message_fts USING fts5(
        subject, participants, body,
        content = '', contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 2'
    );

    -- Server changes made locally and not yet applied on the server.
    CREATE TABLE pending_ops (
        id          INTEGER PRIMARY KEY,
        account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        payload     TEXT NOT NULL,
        undo        TEXT,
        attempts    INTEGER NOT NULL DEFAULT 0,
        last_error  TEXT,
        not_before  INTEGER NOT NULL DEFAULT 0,
        created_at  INTEGER NOT NULL
    );
    CREATE INDEX pending_ops_account ON pending_ops(account_id, id);

    CREATE TABLE drafts (
        id          TEXT PRIMARY KEY,
        account_id  TEXT REFERENCES accounts(id) ON DELETE CASCADE,
        payload     TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
    );

    CREATE TABLE calendars (
        id                 TEXT PRIMARY KEY,
        account_id         TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        remote_id          TEXT NOT NULL,
        name               TEXT NOT NULL,
        description        TEXT,
        color              TEXT NOT NULL,
        fg_color           TEXT NOT NULL,
        access_role        TEXT NOT NULL,
        is_primary         INTEGER NOT NULL DEFAULT 0,
        visible            INTEGER NOT NULL DEFAULT 1,
        time_zone          TEXT,
        default_reminders  TEXT NOT NULL DEFAULT '[]',
        sync_token         TEXT,
        window_start       INTEGER,
        window_end         INTEGER,
        last_synced_at     INTEGER,
        position           INTEGER NOT NULL DEFAULT 0,
        UNIQUE (account_id, remote_id)
    );

    -- Expanded event instances (Google's singleEvents=true view) inside each calendar's window.
    CREATE TABLE events (
        calendar_id         TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
        event_id            TEXT NOT NULL,
        recurring_event_id  TEXT,
        ical_uid            TEXT,
        status              TEXT NOT NULL,
        title               TEXT NOT NULL DEFAULT '',
        location            TEXT,
        description         TEXT,
        all_day             INTEGER NOT NULL,
        start_date          TEXT,
        end_date            TEXT,
        start_ts            INTEGER,
        end_ts              INTEGER,
        time_zone           TEXT,
        color_id            TEXT,
        self_response       TEXT,
        organizer_email     TEXT,
        organizer_self      INTEGER NOT NULL DEFAULT 0,
        attendee_count      INTEGER NOT NULL DEFAULT 0,
        conference_url      TEXT,
        html_link           TEXT,
        event_type          TEXT NOT NULL DEFAULT 'default',
        transparency        TEXT,
        reminders           TEXT,
        guests_can_modify   INTEGER NOT NULL DEFAULT 0,
        updated             TEXT,
        PRIMARY KEY (calendar_id, event_id)
    ) WITHOUT ROWID;
    CREATE INDEX events_timed ON events(start_ts, end_ts) WHERE all_day = 0;
    CREATE INDEX events_allday ON events(start_date, end_date) WHERE all_day = 1;
    CREATE INDEX events_series ON events(calendar_id, recurring_event_id);

    CREATE TABLE fired_reminders (
        calendar_id  TEXT NOT NULL,
        event_id     TEXT NOT NULL,
        start_key    TEXT NOT NULL,
        minutes      INTEGER NOT NULL,
        fired_at     INTEGER NOT NULL,
        PRIMARY KEY (calendar_id, event_id, start_key, minutes)
    ) WITHOUT ROWID;
    "#,
    // 2: download every message of an account in the background, not only the newest.
    r#"
    ALTER TABLE accounts ADD COLUMN full_sync INTEGER NOT NULL DEFAULT 1;
    "#,
    // 3: an index of senders alone, so a search can look only at who sent a message.
    r#"
    CREATE VIRTUAL TABLE sender_fts USING fts5(
        sender,
        content = '', contentless_delete = 1,
        tokenize = 'unicode61 remove_diacritics 2'
    );
    INSERT INTO sender_fts(rowid, sender)
        SELECT id, COALESCE(from_name, '') || ' ' || COALESCE(from_email, '') FROM messages;
    "#,
    // 4: logos published by senders' domains, shown in place of initials.
    r#"
    CREATE TABLE sender_logos (
        domain      TEXT PRIMARY KEY,
        mime        TEXT,
        data        BLOB,
        full_bleed  INTEGER NOT NULL DEFAULT 0,
        fetched_at  INTEGER NOT NULL,
        retry_at    INTEGER NOT NULL
    ) WITHOUT ROWID;
    "#,
    // 5: calls AI apps made through the MCP server, kept for a week.
    r#"
    CREATE TABLE mcp_activity (
        id       INTEGER PRIMARY KEY,
        at       INTEGER NOT NULL,
        client   TEXT NOT NULL,
        tool     TEXT NOT NULL,
        summary  TEXT NOT NULL,
        result   TEXT NOT NULL
    );
    CREATE INDEX mcp_activity_at ON mcp_activity(at);
    "#,
    // 6: senders the user unsubscribed from, so their mail shows "Unsubscribed".
    r#"
    CREATE TABLE unsubscribed (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        email      TEXT NOT NULL,
        at         INTEGER NOT NULL,
        PRIMARY KEY (account_id, email)
    ) WITHOUT ROWID;
    "#,
];

pub fn run(conn: &mut Connection) -> Result<()> {
    let current: usize = conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (index + 1) as i64)?;
        tx.commit()?;
        tracing::info!(version = index + 1, "applied database migration");
    }
    Ok(())
}
