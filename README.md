# Snail

A macOS mail and calendar app: a Spark-style mail client and a Google-Calendar-style calendar
over several accounts (Google Workspace / Gmail and any IMAP/SMTP server), with a Rust core and
a Tauri + React interface.

It is light: with three accounts (two Google, one IMAP) syncing in the background, the app
process uses about 75 MB of memory (Activity Monitor's Memory column).

![Mail: pinned shelf, unified inbox across two accounts and an open conversation](docs/screenshots/mail.png)

| Calendar | Dark mode |
|---|---|
| ![Calendar week view with several Google calendars](docs/screenshots/calendar.png) | ![A flight confirmation in dark mode, with sender logos in the list](docs/screenshots/mail-dark.png) |

<img src="docs/screenshots/menu.png" alt="Right-click menu on a conversation, with the folders to move it to listed inline" width="480" align="right">

Screenshots show the built-in mock data (`npm run dev`), not real accounts.

## What it does

**Mail**

- One inbox for every account, with each account's own folders below it; a colored ring on
  each avatar shows which account a conversation came to.
- Pin (`D`) keeps a conversation on the shelf at the top; Done (`E`) archives it; Trash (`#`)
  and Done can be undone from the toast.
- Right-click a conversation, or a whole selection, for every action in one menu, including
  Move with the folders listed right there.
- Sender logos instead of initials for company mail, from the domain's BIMI record or its site
  icon. Personal addresses (Gmail, iCloud and so on) are never looked up, only the domain is
  sent, and Settings → General turns it off.
- Remote images stay blocked until you choose Load images.
- Search across synced mail, with a search on the server for older mail.
- Save conversations as `.eml` files.

**Calendar**

- Every calendar of every Google account, each with its own color and visibility toggle.
- Day, 4 days, week, month and schedule views; create, edit, delete and RSVP to events.
- Search events by title, with results laid out like the schedule view.

**Everything else**

- Pages: pin web pages next to Mail and Calendar.
- A built-in MCP server (Settings → MCP, off by default) lets Claude Code, Claude Desktop and
  other MCP clients read your mail and calendar. Each tool is Off, Ask or Allow; Ask shows a
  prompt in Snail, and accounts can be hidden from it.
- Notifications for new mail and event reminders, a Dock badge with the unread count, and a
  menu bar icon. Closing the window keeps Snail syncing; ⌘Q quits.
- Refreshes when the window comes back to the front, and keeps the inbox current with IMAP IDLE.
- ⌘K opens the command palette; `?` lists the keyboard shortcuts.
- Follows the system light or dark appearance.

## Install

There is no download yet: Snail is built on the Mac it runs on.

You need macOS 13 or newer, the Xcode Command Line Tools (`xcode-select --install`), Rust 1.98
or newer ([rustup](https://rustup.rs)) and Node.js 20.19+ or 22.12+.

```sh
git clone git@github.com:mishanya14228/snail-mail.git
cd snail-mail
npm install
npm run install-app
```

`npm run install-app` builds the release app, copies it to `/Applications/Snail.app` and starts
it. The first build takes a few minutes. To update later, run `git pull && npm run install-app`:
accounts, settings and downloaded mail live in `~/Library/Application Support/dev.snail.mail`
and stay as they are.

Then add your accounts (see [Adding accounts](#adding-accounts)). Google accounts need your own
OAuth client first; [docs/google-oauth-setup.md](docs/google-oauth-setup.md) walks through it.

**Optional: no Keychain prompts after updates.** Without a signing certificate each build gets
an ad-hoc signature, macOS treats it as a new app, and the Keychain asks "Always Allow" again for
every account. To avoid that, create a certificate once: open Keychain Access, choose
Keychain Access → Certificate Assistant → Create a Certificate…, enter the name
`Snail Local Signing`, Identity Type "Self Signed Root", Certificate Type "Code Signing", and
click Create. `npm run install-app` signs with it from then on. The certificate stays on your
Mac and is not trusted for anything else.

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

`npm run install-app` builds, signs and installs it; see [Install](#install).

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
