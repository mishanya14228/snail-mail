<p align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="Snail app icon">
</p>

<h1 align="center">Snail</h1>

<p align="center">
  <b>An AI-friendly mail and calendar app for macOS, with a built-in MCP server and a CLI.</b><br>
  Gmail and any IMAP/SMTP account, Google Calendar, keyboard first. Everything stays on your Mac.
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#for-ai-agents-mcp-and-cli">MCP and CLI</a> ·
  <a href="#install">Install</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <img alt="macOS 13+" src="https://img.shields.io/badge/macOS-13%2B-black?logo=apple">
  <img alt="Rust" src="https://img.shields.io/badge/core-Rust-b7410e?logo=rust">
  <img alt="Tauri 2" src="https://img.shields.io/badge/shell-Tauri%202-24c8db?logo=tauri">
  <a href="#for-ai-agents-mcp-and-cli"><img alt="MCP server" src="https://img.shields.io/badge/MCP-server-8a5cf6"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

![Snail: pinned shelf, one inbox for two accounts and an open conversation](docs/screenshots/mail.png)

Snail is a home project: one person's daily mail and calendar app, written to be quick, quiet
and pleasant to use from the keyboard. There is no company, server, account or subscription
behind it. It talks straight to your mail server and to Google, keeps its data in a local
SQLite file, and uses about 75 MB of memory with three accounts syncing in the background
(Activity Monitor's Memory column).

It is built to work with AI agents as well as with you: Claude Code, Claude Desktop or any
other MCP client can search and read your mail, look at your calendar, triage conversations
and write drafts through Snail, and Snail asks you before anything changes. See
[For AI agents](#for-ai-agents-mcp-and-cli).

It is not trying to cover everything. See [Status](#status) for what it does not do.

Screenshots show the built-in mock data (`npm run dev`), not real accounts.

## Features

### Mail

- **One inbox for every account** (Gmail, Google Workspace and any IMAP/SMTP server), with each
  account's own folders below it. A colored ring on each avatar shows which account a
  conversation came to.
- **Triage from the keyboard.** Pin (`P`) keeps a conversation on the shelf at the top, Done
  (`E`) archives it, Delete (`D`) moves it to Trash, and `Z` undoes any of them.
- **Address suggestions** from the people you wrote to, then the people who wrote to you.
  Mailing lists and no-reply senders are left out, and nothing is read from Contacts.
- **Undo send.** A sent message waits 5, 10 or 20 seconds (your choice in Settings, or off)
  before it leaves, and Undo puts it back in the composer.
- **One-click unsubscribe** for newsletters that support it (RFC 8058), without opening the
  browser. Others get an unsubscribe email from your account, or their page opens.
- **See where a link goes** before you click: hovering a link shows its address, with the
  domain in bold.
- **Right-click menu** with every action, including Move with the folders listed right there.
- **Sender logos** for company mail, from the domain's BIMI record or site icon. Personal
  domains (Gmail, iCloud and so on) are never looked up.
- Remote images stay blocked until you choose Load images.
- Search across synced mail, plus a search on the server for older mail.
- Save a message or a whole conversation as `.eml`.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/autocomplete.png" alt="Address suggestions in the To field, people you wrote to first"></td>
    <td width="50%"><img src="docs/screenshots/unsubscribe.png" alt="Unsubscribe from Weekly Byte? Snail tells the sender to stop, nothing opens in the browser"></td>
  </tr>
  <tr>
    <td align="center">Address suggestions</td>
    <td align="center">One-click unsubscribe</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/undo-send.png" alt="Sending to Sarah Morgan in 8 s, with Undo"><br><br><img src="docs/screenshots/link-preview.png" alt="Hovering a button in an email shows the link's address at the bottom of the reading pane"></td>
    <td><img src="docs/screenshots/menu.png" alt="Right-click menu with Done, Pin, Trash, the folders to move to, and replies"></td>
  </tr>
  <tr>
    <td align="center">Undo send · where a link goes</td>
    <td align="center">Right-click menu</td>
  </tr>
</table>

### Calendar

- Every calendar of every Google account, each with its own color and visibility toggle.
- Day, 4 days, week, month and schedule views; create, edit, delete and RSVP to events.
- **Join meetings in one click.** The event shows "Join Google Meet" (or Zoom, Teams, Webex)
  and when it starts; reminders get a Join button; the menu bar shows the next meeting with a
  countdown in its last hour.
- Search events by title, with results laid out like the schedule view.

| Week view | Joining a meeting |
|---|---|
| ![Calendar week view with several Google calendars](docs/screenshots/calendar.png) | <img src="docs/screenshots/join.png" alt="Event popover with Join Google Meet, the start time, the link and Copy link" width="420"> |

### Everything else

- **Command palette** (`⌘K`) for every action, and `?` for the list of shortcuts.
- **MCP server and CLI** for AI agents; see [the next section](#for-ai-agents-mcp-and-cli).
- **Pages:** pin web pages next to Mail and Calendar.
- Notifications for new mail and event reminders, a Dock badge with the unread count, and a
  menu bar icon. Closing the window keeps Snail syncing; `⌘Q` quits.
- Refreshes when the window comes back to the front; IMAP IDLE keeps the inbox current.
- Shortcuts work on any keyboard layout, Cyrillic included.
- Follows the system light or dark appearance.

| Command palette | Dark mode |
|---|---|
| ![The command palette listing Go to Inbox, Sent, Drafts and more](docs/screenshots/palette.png) | ![A flight confirmation in dark mode, with sender logos in the list](docs/screenshots/mail-dark.png) |

## For AI agents: MCP and CLI

### MCP server

Settings → MCP turns on a [Model Context Protocol](https://modelcontextprotocol.io) server
inside Snail (it is off until you do). Apps on your Mac connect to it through the app's own
binary, so there is nothing else to install or keep running:

```sh
claude mcp add --scope user snail -- /Applications/Snail.app/Contents/MacOS/snail mcp
```

The same page has the snippet for Claude Desktop's config, and one for an agent on another
machine that reaches your Mac over SSH (for example over Tailscale).

| Tools | Default |
|---|---|
| `list_threads`, `search_mail`, `get_thread`, `list_folders` | Allow |
| `list_events`, `search_events` | Allow |
| `mark_read` | Allow |
| `mark_done`, `pin`, `move_threads`, `trash_threads`, `create_draft` | Ask |
| `send_message` | Off |

- **Off, Ask or Allow for every tool.** Off hides the tool from apps; Ask shows what the app
  wants to do (for a draft: from, to, subject and the text) and waits for you, declining after
  two minutes without an answer.
- **Accounts can be hidden** from apps entirely.
- **An activity list** shows which app called what, and whether you allowed it, for the last week.
- Mail reaches the agent as plain text, without quoted replies or remote images.
- The server talks over a socket on your Mac only, and exists only while Snail runs.

| Settings → MCP | An app asking first |
|---|---|
| ![MCP settings: the server is running with Claude Code connected, accounts and a level for each tool](docs/screenshots/mcp-settings.png) | ![Claude Code wants to create a draft: the draft's sender, recipient, subject and text, with Deny and Allow](docs/screenshots/mcp-ask.png) |

### CLI

`snail-cli` is the same core without the window: add accounts, sync, list, read, search,
triage and send mail, and sync and list events, from a terminal or a script. It keeps its own
data folder (the dev app's by default, or `--data-dir`), so it is meant for scripts and
trying the core, while the MCP server is the way to reach the app you use every day. See
[The CLI](#the-cli) for the commands.

## Install

There is no download: Snail is built on the Mac it runs on.

You need macOS 13 or newer, the Xcode Command Line Tools (`xcode-select --install`), Rust 1.98
or newer ([rustup](https://rustup.rs)) and Node.js 20.19+ or 22.12+.

```sh
git clone https://github.com/mishanya14228/snail-mail.git
cd snail-mail
npm install
npm run install-app
```

`npm run install-app` builds the release app, copies it to `/Applications/Snail.app` and starts
it. The first build takes a few minutes. To update later, run `git pull && npm run install-app`.
Accounts, settings and downloaded mail live in `~/Library/Application Support/dev.snail.mail`
and are kept.

### Adding accounts

- **Google:** create your own OAuth client first ([docs/google-oauth-setup.md](docs/google-oauth-setup.md)
  walks through it), then Settings → Accounts → Add account → Google.
- **IMAP/SMTP:** Settings → Accounts → Add account → IMAP. Server settings are looked up from the
  address's domain in Mozilla's public ISP database (only the domain is sent), and can be edited.

### Optional: no Keychain prompts after updates

Without a signing certificate each build gets an ad-hoc signature, macOS treats it as a new
app, and the Keychain asks "Always Allow" again for every account. To avoid that, create a
certificate once: open Keychain Access, choose Keychain Access → Certificate Assistant → Create
a Certificate…, enter the name `Snail Local Signing`, Identity Type "Self Signed Root",
Certificate Type "Code Signing", and click Create. `npm run install-app` signs with it from
then on. The certificate stays on your Mac and is not trusted for anything else.

## Keyboard shortcuts

| Mail | | Calendar | |
|---|---|---|---|
| `J` / `K` | next / previous conversation | `D` `X` `W` `M` `A` | day, 4 days, week, month, schedule |
| `E` | done (archive) | `T` | today |
| `P` | pin or unpin | `J` / `K` | next / previous period |
| `D` or `#` | move to Trash | `C` | new event |
| `U` | mark read or unread | `/` | search events |
| `!` | spam | | |
| `Z` or `⌘Z` | undo, including a send | **Everywhere** | |
| `R` / `⇧R` / `F` | reply, reply all, forward | `⌘K` | command palette |
| `C` | compose | `⌘1` `⌘2` `⌘3` | Mail, Calendar, Pages |
| `/` | search mail | `⌘,` | settings |
| `⌘↵` | send | `?` | all shortcuts |

## Privacy

- Snail has no server of its own and sends no analytics or crash reports.
- Mail, events and settings are kept in a local SQLite database. Passwords and Google tokens
  are kept in the macOS Keychain.
- Messages are shown in a sandboxed frame with no scripts, and their HTML is sanitized first.
  Remote images load only when you ask.
- The only lookups that leave your Mac besides your mail and calendar servers send a domain,
  never an address: server autodiscovery (Mozilla's ISP database) and sender logos (the
  sender's own domain).
- Google sign-in uses your own OAuth client, so no third party holds access to your account.
- The MCP server is off until you turn it on, listens only on your Mac, and each tool can be
  off or ask you first.

## Status

Snail is used every day by its author and works well for that, but it is a personal project:
expect rough edges, and no support promises.

What it does not do, on purpose or not yet:

- macOS only. The core is portable Rust, but there is no Windows or Linux build.
- No prebuilt download, notarization or auto-update.
- Calendars come from Google only (no CalDAV, iCloud or Exchange calendars).
- No Exchange, Microsoft 365 or Outlook.com sign-in (Microsoft accounts need OAuth for IMAP).
- Drafts are local and are not synced to the server's Drafts folder.
- No snooze, send later, rules or shared inboxes.

Issues and pull requests are welcome, but answers may take a while.

## Development

| Path | What |
|---|---|
| `crates/snail-core` | Everything that isn't UI: SQLite store, IMAP/SMTP, Google OAuth and Calendar sync, the background scheduler, reminders, the MCP server |
| `crates/snail-cli` | `snail-cli`, the core without the UI, for trying it against real accounts |
| `src-tauri` | The desktop shell: window, menu bar item, notifications, Dock badge, IPC commands |
| `src` | The React interface; `src/lib/mock` answers every command in a plain browser |
| `scripts` | `install-app.sh` and `screenshots.mjs`, which retakes the screenshots above |

```sh
npm install
npm run tauri dev          # the app, with a separate dev data folder and file-based secrets
npm run dev                # the interface alone in a browser, on mock data
npm run screenshots        # retake docs/screenshots from the mock data, in WebKit
```

Development builds keep their data in `~/Library/Application Support/dev.snail.mail/dev` and
account secrets in a private file there; release builds use the parent folder and the macOS
Keychain. `SNAIL_DATA_DIR` and `SNAIL_SECRET_STORE=file|keychain` override both, and
`SNAIL_LOG=debug` turns up logging. A release bundle: `npm run tauri build`.

### The CLI

`snail-cli` uses the dev app's data folder by default, so accounts are shared with
`npm run tauri dev` (don't run both at once).

```sh
cargo run -p snail-cli -- google-client <id>.apps.googleusercontent.com --secret-stdin  # paste the secret, then Ctrl-D
cargo run -p snail-cli -- auth google            # or: auth imap you@example.com
cargo run -p snail-cli -- accounts
cargo run -p snail-cli -- mail sync
cargo run -p snail-cli -- mail list --mailbox inbox
cargo run -p snail-cli -- mail search "invoice" --server
cargo run -p snail-cli -- mail show 42
cargo run -p snail-cli -- mail act done 42
echo "Thanks!" | cargo run -p snail-cli -- mail send --from you@example.com --to sam@example.com --subject "Re: Friday"
cargo run -p snail-cli -- cal sync && cargo run -p snail-cli -- cal list --days 7
cargo run -p snail-cli -- run                    # background sync, IDLE and reminders until Ctrl-C
```

### Tests

```sh
cargo test --workspace     # Rust unit tests, including the Google Calendar API against wiremock
npm test                   # interface logic (vitest)
npm run e2e                # interface tests (Playwright, mock backend) in Chromium and WebKit

# IMAP/SMTP end to end against Dovecot and Mailpit in Docker:
docker compose -f docker-compose.test.yml up -d
cargo test -p snail-core --test imap_integration -- --ignored
docker compose -f docker-compose.test.yml down
```

## License

[MIT](LICENSE).
