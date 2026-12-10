//! `snail-cli`: drives the Snail core without the UI, for testing against real accounts.
//!
//! By default it uses the same data folder and secrets file as `npm run tauri dev`, so accounts
//! added here show up in the dev app and the other way round. Don't run both at once.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use clap::{Parser, Subcommand, ValueEnum};
use snail_core::events::CoreEvent;
use snail_core::mail::actions::UNDO_SECONDS;
use snail_core::mail::sync::MailSyncRequest;
use snail_core::models::{
    Account, AccountKind, Address, FolderRole, ImapAccountInput, MailAction, Mailbox, OutgoingMessage, SearchScope,
};
use snail_core::secrets::SecretStoreKind;
use snail_core::{Core, CoreConfig};

#[derive(Parser)]
#[command(name = "snail-cli", about = "Snail's core without the UI", version)]
struct Cli {
    /// Data folder [default: the dev app's folder]
    #[arg(long, global = true, env = "SNAIL_DATA_DIR")]
    data_dir: Option<PathBuf>,
    /// Where account secrets live
    #[arg(long, global = true, value_enum, default_value_t = Secrets::File)]
    secrets: Secrets,
    /// Print every core event (data changes too)
    #[arg(long, short, global = true)]
    verbose: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Copy, ValueEnum)]
enum Secrets {
    File,
    Keychain,
}

#[derive(Subcommand)]
enum Command {
    /// List accounts
    Accounts,
    /// Save the Google OAuth client (the secret is read from stdin, not the command line)
    GoogleClient {
        client_id: String,
        /// Read a client secret from stdin
        #[arg(long)]
        secret_stdin: bool,
    },
    /// Add an account
    #[command(subcommand)]
    Auth(AuthCommand),
    /// Remove an account and its local data
    Remove { account: String },
    /// Mail commands
    #[command(subcommand)]
    Mail(MailCommand),
    /// Calendar commands
    #[command(subcommand)]
    Cal(CalCommand),
    /// Run background sync (IDLE, polling, reminders) and print events until Ctrl-C
    Run,
}

#[derive(Subcommand)]
enum AuthCommand {
    /// Sign in with Google in the browser (or sign in again)
    Google {
        /// Existing account to sign in again
        account: Option<String>,
    },
    /// Add an IMAP/SMTP account; asks for the password without echoing it
    Imap {
        email: String,
        #[arg(long, default_value = "")]
        name: String,
    },
}

#[derive(Subcommand)]
enum MailCommand {
    /// Sync all folders of one account (or all) once, including message bodies
    Sync {
        #[arg(long)]
        account: Option<String>,
    },
    /// Keep one account's INBOX open with IDLE and print what arrives, until Ctrl-C
    Idle { account: String },
    /// List threads
    List {
        #[arg(long, default_value = "inbox")]
        mailbox: String,
        #[arg(long)]
        account: Option<String>,
        #[arg(long, default_value_t = 20)]
        limit: i64,
    },
    /// Show a thread's messages, and the text of the newest one
    Show { thread: i64 },
    /// Apply an action to threads: done, pin, unpin, read, unread, trash, inbox, spam, delete
    Act {
        action: String,
        #[arg(required = true)]
        threads: Vec<i64>,
    },
    /// Search local mail; --server also asks the servers for older matches
    Search {
        query: String,
        #[arg(long)]
        server: bool,
        /// Where to look: sender, sender-subject or all
        #[arg(long, default_value = "all", value_parser = parse_scope)]
        scope: SearchScope,
    },
    /// Send a message; the body is read from stdin
    Send {
        #[arg(long)]
        from: String,
        #[arg(long, required = true)]
        to: Vec<String>,
        #[arg(long, default_value = "")]
        subject: String,
    },
}

#[derive(Subcommand)]
enum CalCommand {
    /// Sync the calendars of one Google account (or all)
    Sync {
        #[arg(long)]
        account: Option<String>,
    },
    /// List calendars and whether they are shown
    Calendars,
    /// List events from a day ("YYYY-MM-DD", default today) for a number of days
    List {
        #[arg(long)]
        from: Option<String>,
        #[arg(long, default_value_t = 7)]
        days: i64,
    },
}

fn default_data_dir() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/dev.snail.mail/dev")
    } else {
        home.join(".local/share/dev.snail.mail/dev")
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let filter = std::env::var("SNAIL_LOG").unwrap_or_else(|_| "warn".into());
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(filter))
        .with_target(false)
        .with_writer(std::io::stderr)
        .init();

    let data_dir = cli.data_dir.clone().unwrap_or_else(default_data_dir);
    let secrets = match cli.secrets {
        Secrets::File => SecretStoreKind::File,
        Secrets::Keychain => SecretStoreKind::Keychain,
    };
    let verbose = cli.verbose;
    let sink = Arc::new(move |e: CoreEvent| print_event(&e, verbose));
    let core = Core::open(CoreConfig::new(data_dir, secrets), sink)?;

    let result = run(&core, cli.command).await;
    // Let the last coalesced events reach the terminal.
    tokio::time::sleep(Duration::from_millis(400)).await;
    core.shutdown();
    result
}

async fn run(core: &Core, command: Command) -> Result<()> {
    match command {
        Command::Accounts => {
            let accounts = core.accounts().await?;
            if accounts.is_empty() {
                println!("No accounts. Add one with `snail-cli auth google` or `snail-cli auth imap <email>`.");
            }
            for a in accounts {
                let last = a.last_sync_at.map(fmt_ts).unwrap_or_else(|| "never".into());
                println!(
                    "{:<8} {:<34} {:<10} last sync {last}  id {}",
                    format!("{:?}", a.kind).to_lowercase(),
                    a.email,
                    a.status.as_str(),
                    a.id
                );
                if let Some(m) = a.status_message {
                    println!("         {m}");
                }
            }
        }
        Command::GoogleClient { client_id, secret_stdin } => {
            let secret = if secret_stdin {
                let mut s = String::new();
                std::io::stdin().read_to_string(&mut s)?;
                Some(s.trim().to_string())
            } else {
                None
            };
            let info = core.set_google_client(client_id, secret).await?;
            println!("Saved Google client {} (secret: {})", info.client_id, if info.has_secret { "yes" } else { "no" });
        }
        Command::Auth(AuthCommand::Google { account }) => {
            let opener: snail_core::accounts::UrlOpener = Arc::new(|url: &str| {
                eprintln!("Opening Google sign-in in your browser. If nothing opens, visit:\n{url}\n");
                open_in_browser(url);
                Ok(())
            });
            let sign_in = async {
                match &account {
                    Some(a) => core.reauth_account(&find_account(core, a).await?.id, opener).await,
                    None => core.add_google_account(opener).await,
                }
                .map_err(anyhow::Error::from)
            };
            let account = tokio::select! {
                r = sign_in => r?,
                _ = tokio::signal::ctrl_c() => {
                    core.cancel_auth();
                    bail!("cancelled");
                }
            };
            println!("Signed in as {} (id {})", account.email, account.id);
        }
        Command::Auth(AuthCommand::Imap { email, name }) => add_imap(core, email, name).await?,
        Command::Remove { account } => {
            let a = find_account(core, &account).await?;
            core.remove_account(&a.id).await?;
            println!("Removed {}", a.email);
        }
        Command::Mail(cmd) => mail(core, cmd).await?,
        Command::Cal(cmd) => cal(core, cmd).await?,
        Command::Run => {
            core.start().await;
            eprintln!("Background sync running. Press Ctrl-C to stop.");
            tokio::signal::ctrl_c().await?;
        }
    }
    Ok(())
}

async fn add_imap(core: &Core, email: String, name: String) -> Result<()> {
    let guess = core.detect_imap(&email).await?;
    println!("Servers ({}):", guess.source);
    println!("  IMAP {}:{} {:?} as {}", guess.imap.host, guess.imap.port, guess.imap.security, guess.imap.username);
    println!("  SMTP {}:{} {:?} as {}", guess.smtp.host, guess.smtp.port, guess.smtp.security, guess.smtp.username);
    if guess.google_hosted {
        println!("This address is hosted by Google; `snail-cli auth google` is the better choice.");
    }
    let password = rpassword::prompt_password("Password (not shown): ")?;
    let input = ImapAccountInput {
        email,
        name,
        imap: guess.imap,
        smtp: guess.smtp,
        password,
        smtp_password: None,
    };
    let test = core.test_imap(&input).await?;
    println!(
        "IMAP: {}\nSMTP: {}",
        test.imap_error.as_deref().unwrap_or("ok"),
        test.smtp_error.as_deref().unwrap_or("ok")
    );
    if !(test.imap_ok && test.smtp_ok) {
        bail!("connection test failed; account not added");
    }
    let account = core.add_imap_account(input).await?;
    core.stop_account(&account.id).await;
    println!("Added {} (id {})", account.email, account.id);
    Ok(())
}

async fn mail(core: &Core, cmd: MailCommand) -> Result<()> {
    match cmd {
        MailCommand::Sync { account } => {
            for a in accounts_for(core, account.as_deref()).await? {
                let started = std::time::Instant::now();
                let req = MailSyncRequest { inbox_only: false, list_folders: true, folders: vec![] };
                print!("{}: syncing… ", a.email);
                std::io::stdout().flush()?;
                let mut more = core.sync_mail_account(&a.id, &req).await?;
                while more {
                    more = core.body_pass(&a.id, Duration::from_secs(30)).await?;
                }
                println!("done in {:.1}s", started.elapsed().as_secs_f32());
                let folders = core.folders().await?;
                for f in folders.iter().filter(|f| f.account_id == a.id && f.selectable) {
                    let role = f.role.map(|r| format!("{r:?}").to_lowercase()).unwrap_or_default();
                    println!("  {:<40} {:<8} {:>6} messages {:>5} unread", f.path, role, f.total, f.unread);
                }
            }
            println!("Unread in inboxes: {}", core.unread_count().await?);
        }
        MailCommand::Idle { account } => {
            let a = find_account(core, &account).await?;
            core.start_account(&a.id).await;
            eprintln!("Watching {} (IDLE + polling). Press Ctrl-C to stop.", a.email);
            tokio::signal::ctrl_c().await?;
            core.stop_account(&a.id).await;
        }
        MailCommand::List { mailbox, account, limit } => {
            let mailbox = parse_mailbox(core, &mailbox, account.as_deref()).await?;
            let page = core.threads(mailbox, 0, limit).await?;
            for t in &page.threads {
                let from = t.participants.last().map(short_address).unwrap_or_default();
                println!(
                    "{:>7} {} {} {:<22} {:<50} {}",
                    t.id,
                    if t.unread_count > 0 { "●" } else { " " },
                    if t.flagged { "★" } else { " " },
                    truncate(&from, 22),
                    truncate(&t.subject, 50),
                    fmt_ts(t.last_date)
                );
            }
            if page.has_more {
                println!("… more (use --limit)");
            }
        }
        MailCommand::Show { thread } => {
            let detail = core.thread(thread, None).await?;
            println!("{}  ({} messages)", detail.thread.subject, detail.messages.len());
            for m in &detail.messages {
                let roles: Vec<String> = m.roles.iter().map(|r| format!("{r:?}").to_lowercase()).collect();
                println!(
                    "  #{:<7} {} {:<30} {} [{}]",
                    m.id,
                    if m.seen { " " } else { "●" },
                    m.from.as_ref().map(short_address).unwrap_or_default(),
                    fmt_ts(m.date),
                    roles.join(",")
                );
            }
            if let Some(last) = detail.messages.last() {
                let body = core.message_body(last.id, false).await?;
                println!("\n{}", body.text.as_deref().unwrap_or("(HTML only; open it in the app)").trim());
            }
        }
        MailCommand::Act { action, threads } => {
            let action = parse_action(&action)?;
            let r = core.thread_action(threads, action, None).await?;
            println!("{} message(s) changed locally", r.affected);
            if r.undo_token.is_some() {
                eprintln!("Waiting out the {UNDO_SECONDS}-second undo window…");
                tokio::time::sleep(Duration::from_secs(UNDO_SECONDS as u64 + 1)).await;
            }
            flush_all(core).await?;
            println!("Sent to the server.");
        }
        MailCommand::Search { query, server, scope } => {
            if server {
                let added = core.search_server(&query, None, scope).await?;
                println!("Server search added {added} older message(s).");
            }
            let page = core.threads(Mailbox::Search { query, account_id: None, scope }, 0, 50).await?;
            for t in &page.threads {
                println!("{:>7}  {:<50} {}", t.id, truncate(&t.subject, 50), fmt_ts(t.last_date));
            }
            println!("{} thread(s)", page.threads.len());
        }
        MailCommand::Send { from, to, subject } => {
            let account = find_account(core, &from).await?;
            let mut text = String::new();
            std::io::stdin().read_to_string(&mut text)?;
            let html = format!(
                "<div>{}</div>",
                text.lines().map(escape_html).collect::<Vec<_>>().join("<br>")
            );
            let message = OutgoingMessage {
                account_id: account.id.clone(),
                to: to.into_iter().map(|e| Address { name: None, email: e }).collect(),
                subject,
                html,
                text,
                ..Default::default()
            };
            core.send_message(message).await?;
            flush_all(core).await?;
            println!("Sent from {}", account.email);
        }
    }
    Ok(())
}

async fn cal(core: &Core, cmd: CalCommand) -> Result<()> {
    match cmd {
        CalCommand::Sync { account } => {
            for a in accounts_for(core, account.as_deref()).await? {
                if a.kind != AccountKind::Google {
                    continue;
                }
                let started = std::time::Instant::now();
                core.sync_calendars(&a.id).await?;
                println!("{}: calendars synced in {:.1}s", a.email, started.elapsed().as_secs_f32());
            }
        }
        CalCommand::Calendars => {
            for c in core.calendars().await? {
                println!(
                    "{} {:<40} {:<8} {}{}",
                    if c.visible { "[x]" } else { "[ ]" },
                    truncate(&c.name, 40),
                    c.access_role,
                    c.id,
                    if c.primary { "  (primary)" } else { "" }
                );
            }
        }
        CalCommand::List { from, days } => {
            let start: jiff::civil::Date = match from {
                Some(d) => d.parse().context("--from must be YYYY-MM-DD")?,
                None => jiff::Timestamp::now().to_zoned_datetime(jiff::tz::TimeZone::system()).date(),
            };
            let end = start.checked_add(jiff::Span::new().days(days.clamp(1, 366)))?;
            let calendars = core.calendars().await?;
            for e in core.events_between(&start.to_string(), &end.to_string()).await? {
                let cal = calendars.iter().find(|c| c.id == e.calendar_id).map(|c| c.name.as_str()).unwrap_or("");
                let when = if e.all_day {
                    format!("{} all day", e.start)
                } else {
                    let ts: jiff::Timestamp = e.start.parse()?;
                    ts.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%Y-%m-%d %H:%M").to_string()
                };
                let rsvp = e.self_response.as_deref().map(|r| format!(" ({r})")).unwrap_or_default();
                println!("{when:<17} {:<44} {}{rsvp}", truncate(&e.title, 44), truncate(cal, 24));
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Helpers

async fn find_account(core: &Core, needle: &str) -> Result<Account> {
    let accounts = core.accounts().await?;
    let matches: Vec<Account> = accounts
        .into_iter()
        .filter(|a| a.id == needle || a.email.eq_ignore_ascii_case(needle) || a.id.starts_with(needle))
        .collect();
    match matches.len() {
        1 => Ok(matches.into_iter().next().expect("one match")),
        0 => bail!("no account matches '{needle}' (see `snail-cli accounts`)"),
        _ => bail!("'{needle}' matches several accounts; use the email address"),
    }
}

async fn accounts_for(core: &Core, needle: Option<&str>) -> Result<Vec<Account>> {
    Ok(match needle {
        Some(n) => vec![find_account(core, n).await?],
        None => core.accounts().await?,
    })
}

/// Sends queued actions of every account now (the app's workers do this in the background).
async fn flush_all(core: &Core) -> Result<()> {
    for a in core.accounts().await? {
        core.flush_pending_ops(&a.id).await?;
    }
    Ok(())
}

async fn parse_mailbox(core: &Core, name: &str, account: Option<&str>) -> Result<Mailbox> {
    if name == "pins" {
        return Ok(Mailbox::Pins);
    }
    let role: FolderRole = serde_json::from_value(serde_json::Value::String(name.to_string()))
        .map_err(|_| anyhow!("unknown mailbox '{name}': inbox, sent, drafts, archive, trash, junk or pins"))?;
    Ok(match account {
        Some(a) => Mailbox::AccountRole { account_id: find_account(core, a).await?.id, role },
        None => Mailbox::Unified { role },
    })
}

fn parse_action(s: &str) -> Result<MailAction> {
    Ok(match s {
        "done" | "archive" => MailAction::Done,
        "pin" => MailAction::Pin,
        "unpin" => MailAction::Unpin,
        "read" => MailAction::MarkRead,
        "unread" => MailAction::MarkUnread,
        "trash" => MailAction::Trash,
        "inbox" => MailAction::MoveToInbox,
        "spam" => MailAction::Spam,
        "delete" => MailAction::Delete,
        other => bail!("unknown action '{other}'"),
    })
}

fn print_event(e: &CoreEvent, verbose: bool) {
    match e {
        CoreEvent::Changed(_) | CoreEvent::UnreadCount(_) if !verbose => {}
        CoreEvent::SyncStatus(s) if !verbose && s.syncing => {}
        CoreEvent::NewMail(items) => {
            for m in items {
                let from = m.from_name.clone().or_else(|| m.from_email.clone()).unwrap_or_default();
                eprintln!("[new mail] {} · {from}: {}", m.account_email, m.subject);
            }
        }
        CoreEvent::Reminder(r) => eprintln!("[reminder] {} ({} min before) · {}", r.title, r.minutes_before, r.calendar_name),
        CoreEvent::SyncStatus(s) => {
            let msg = s.message.as_deref().map(|m| format!(" · {m}")).unwrap_or_default();
            eprintln!(
                "[sync] {} {}{}{msg}",
                &s.account_id[..8.min(s.account_id.len())],
                s.status.as_str(),
                if s.syncing { " (running)" } else { "" }
            );
        }
        other => eprintln!("[event] {}", serde_json::to_string(other).unwrap_or_default()),
    }
}

fn open_in_browser(url: &str) {
    let program = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    let _ = std::process::Command::new(program).arg(url).spawn();
}

fn fmt_ts(ts: i64) -> String {
    jiff::Timestamp::from_second(ts)
        .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}

fn short_address(a: &Address) -> String {
    a.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| a.email.clone())
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn parse_scope(s: &str) -> Result<SearchScope, String> {
    match s {
        "sender" => Ok(SearchScope::Sender),
        "sender-subject" => Ok(SearchScope::SenderSubject),
        "all" => Ok(SearchScope::All),
        _ => Err("expected sender, sender-subject or all".into()),
    }
}
