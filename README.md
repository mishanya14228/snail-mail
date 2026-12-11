# Snail

A macOS mail and calendar app: a Spark-style mail client and a Google-Calendar-style calendar
over several accounts (Google Workspace / Gmail and any IMAP/SMTP server), with a Rust core and
a Tauri + React interface.

It is light: with three accounts (two Google, one IMAP) syncing in the background, the app
process uses about 75 MB of memory (Activity Monitor's Memory column).

![Mail: pinned shelf, unified inbox and an open conversation](docs/screenshots/mail.png)

| Calendar | Dark mode |
|---|---|
| ![Calendar week view with several Google calendars](docs/screenshots/calendar.png) | ![Mail in dark mode with a conversation unfolded in the list](docs/screenshots/mail-dark.png) |

Screenshots show the built-in mock data (`npm run dev`), not real accounts.

## Layout

| Path | What |
|---|---|
| `crates/snail-core` | Everything that isn't UI: SQLite store, IMAP/SMTP, Google OAuth and Calendar sync, the background scheduler, reminders |
| `crates/snail-cli` | `snail-cli`, the core without the UI, for trying it against real accounts |
| `src-tauri` | The desktop shell: window, tray, notifications, Dock badge, IPC commands |
| `src` | The React interface; `src/lib/mock` answers every command in a plain browser |
| `docs/google-oauth-setup.md` | How to create the Google OAuth client Snail signs in with |

## Running

```sh
npm install
npm run tauri dev          # the app, with a separate dev data folder and file-based secrets
npm run dev                # the interface alone in a browser, on mock data
```

Development builds keep their data in `~/Library/Application Support/dev.snail.mail/dev` and
account secrets in a private file there; release builds use the parent folder and the macOS
Keychain. `SNAIL_DATA_DIR` and `SNAIL_SECRET_STORE=file|keychain` override both, and
`SNAIL_LOG=debug` turns up logging.

A release bundle: `npm run tauri build` (or `npm run tauri build -- --debug` for a quicker one).

`npm run install-app` builds the release app, signs it with the local self-signed
"Snail Local Signing" certificate when the login keychain has it, installs it into
`/Applications` and restarts it. A stable signature keeps the Keychain trusting Snail across
updates; with an ad-hoc signature every rebuild counts as a new app and asks again.

## Adding accounts

- **Google:** create your OAuth client first ([docs/google-oauth-setup.md](docs/google-oauth-setup.md)),
  then Settings → Accounts → Add account → Google.
- **IMAP/SMTP:** Settings → Accounts → Add account → IMAP. Server settings are looked up from the
  address's domain in Mozilla's public ISP database (only the domain is sent), and can be edited.

## The CLI

`snail-cli` uses the dev app's data folder by default, so accounts are shared with
`npm run tauri dev` (don't run both at once).

```sh
cargo run -p snail-cli -- google-client <id>.apps.googleusercontent.com --secret-stdin  # paste the secret, then Ctrl-D
cargo run -p snail-cli -- auth google            # or: auth imap you@example.com
cargo run -p snail-cli -- accounts
cargo run -p snail-cli -- mail sync
cargo run -p snail-cli -- mail list --mailbox inbox
cargo run -p snail-cli -- mail act done 42
cargo run -p snail-cli -- cal sync && cargo run -p snail-cli -- cal list --days 7
cargo run -p snail-cli -- run                    # background sync, IDLE and reminders until Ctrl-C
```

## Tests

```sh
cargo test --workspace     # Rust unit tests, including the Google Calendar API against wiremock
npm test                   # interface logic (vitest)
npm run e2e -- --project=chromium   # interface smoke tests (Playwright, mock backend);
                                    # the webkit project needs a recent macOS

# IMAP/SMTP end to end against Dovecot and Mailpit in Docker:
docker compose -f docker-compose.test.yml up -d
cargo test -p snail-core --test imap_integration -- --ignored
docker compose -f docker-compose.test.yml down
```
