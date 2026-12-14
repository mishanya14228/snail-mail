import { useMemo, useState } from "react";
import clsx from "clsx";
import {
  AlertTriangle,
  Archive,
  ChevronRight,
  FileText,
  Folder as FolderIcon,
  Inbox,
  Layers,
  Pencil,
  Pin,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import { useAccounts } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { Account, Folder, FolderRole, Mailbox } from "@/lib/types";
import { Spinner } from "@/components/ui";
import { openComposer } from "./compose";
import { baseMailbox, ROLE_LABELS, sameMailbox, useDrafts, useFolders } from "./queries";
import { useMail } from "./store";

const ROLE_ORDER: FolderRole[] = ["inbox", "drafts", "sent", "archive", "all", "junk", "trash"];

const ROLE_ICONS: Partial<Record<FolderRole, React.ReactNode>> = {
  inbox: <Inbox className="size-4" />,
  sent: <Send className="size-4" />,
  drafts: <FileText className="size-4" />,
  archive: <Archive className="size-4" />,
  all: <Layers className="size-4" />,
  trash: <Trash2 className="size-4" />,
  junk: <ShieldAlert className="size-4" />,
};

const UNIFIED: { role: FolderRole | "pins"; label: string }[] = [
  { role: "inbox", label: "Inbox" },
  { role: "pins", label: "Pins" },
  { role: "drafts", label: "Drafts" },
  { role: "sent", label: "Sent" },
  { role: "archive", label: "Archive" },
  { role: "trash", label: "Trash" },
  { role: "junk", label: "Spam" },
];

function Item({
  icon,
  label,
  count,
  countMuted,
  active,
  depth = 0,
  onClick,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  count?: number;
  countMuted?: boolean;
  active: boolean;
  depth?: number;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      onClick={onClick}
      data-testid={testId}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "group flex h-[30px] w-full items-center gap-2.5 rounded-md pr-2 text-left text-[13px] transition-colors",
        active ? "bg-selected text-accent font-medium" : "text-fg hover:bg-hover",
      )}
      style={{ paddingLeft: 10 + depth * 14 }}
    >
      <span className={clsx("shrink-0", active ? "text-accent" : "text-muted")}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {!!count && count > 0 && (
        <span className={clsx("text-[11.5px] tabular-nums", countMuted ? "text-faint" : active ? "text-accent" : "font-semibold text-muted")}>
          {count > 999 ? "999+" : count}
        </span>
      )}
    </button>
  );
}

/** Non-role folders as a tree: hides selectable=false containers with nothing visible below. */
function userFolders(all: Folder[]): Folder[] {
  const visible = all.filter((f) => !f.role).sort((a, b) => a.path.localeCompare(b.path));
  const hasSelectableBelow = (f: Folder) =>
    visible.some((o) => o !== f && o.selectable && o.path.startsWith(f.path) && o.depth > f.depth);
  return visible.filter((f) => f.selectable || hasSelectableBelow(f));
}

function AccountGroup({
  account,
  folders,
  multi,
  localDrafts,
}: {
  account: Account;
  folders: Folder[];
  multi: boolean;
  localDrafts: number;
}) {
  // A sender filter keeps its mailbox highlighted.
  const mailbox = baseMailbox(useUi((s) => s.mailbox));
  const setMailbox = useUi((s) => s.setMailbox);
  const open = useMail((s) => s.openAccounts.includes(account.id));
  const [reauthBusy, setReauthBusy] = useState(false);
  const roleFolders = ROLE_ORDER.map((r) => folders.find((f) => f.role === r)).filter((f): f is Folder => !!f);
  const others = userFolders(folders);

  const select = (m: Mailbox, lazyFolder?: Folder) => {
    setMailbox(m);
    useMail.getState().clearChecked();
    if (lazyFolder) api.mail.openFolder(lazyFolder.id).catch(() => {});
  };

  const reauth = async () => {
    if (account.kind !== "google") {
      useUi.getState().openSettings("accounts");
      return;
    }
    setReauthBusy(true);
    try {
      await api.accounts.reauth(account.id);
    } catch (e) {
      useMail.getState().pushToast({ message: errorMessage(e), tone: "error" });
    } finally {
      setReauthBusy(false);
    }
  };

  return (
    <div className="mt-1">
      <button
        onClick={() => useMail.getState().toggleAccount(account.id)}
        aria-expanded={open}
        className="flex h-[28px] w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] font-medium text-muted hover:bg-hover"
        title={account.email}
      >
        <ChevronRight className={clsx("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        {multi && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />}
        <span className="min-w-0 flex-1 truncate">{account.email}</span>
        {account.status === "syncing" && <Spinner className="size-3 text-faint" />}
        {account.status === "needsAuth" && <AlertTriangle className="size-3.5 text-warning" aria-label="Sign-in needed" />}
        {account.status === "error" && (
          <span className="size-2 rounded-full bg-danger" title={account.statusMessage ?? "Sync error"} />
        )}
      </button>
      {account.status === "needsAuth" && (
        <div className="mx-1.5 mb-1 rounded-md bg-warning/10 px-2.5 py-2 text-[11.5px] text-fg">
          <div className="mb-1.5 text-muted">{account.statusMessage ?? "Snail needs you to sign in again."}</div>
          <button
            onClick={reauth}
            disabled={reauthBusy}
            className="inline-flex items-center gap-1 rounded bg-elevated px-2 py-1 font-medium text-accent shadow-sm disabled:opacity-60"
          >
            {reauthBusy && <Spinner className="size-3" />}
            Sign in again
          </button>
        </div>
      )}
      {open && (
        <div className="space-y-px">
          {roleFolders.map((f) => {
            const m: Mailbox =
              f.role === "all"
                ? { kind: "folder", folderId: f.id }
                : { kind: "accountRole", accountId: account.id, role: f.role! };
            return (
              <Item
                key={f.id}
                icon={ROLE_ICONS[f.role!]}
                label={ROLE_LABELS[f.role!] ?? f.name}
                count={f.role === "inbox" ? f.unread : f.role === "drafts" ? f.total + localDrafts : undefined}
                countMuted={f.role === "drafts"}
                active={sameMailbox(mailbox, m)}
                depth={1}
                onClick={() => select(m)}
              />
            );
          })}
          {others.map((f) => {
            const m: Mailbox = { kind: "folder", folderId: f.id };
            return (
              <Item
                key={f.id}
                icon={<FolderIcon className="size-4" />}
                label={f.name}
                count={f.unread}
                active={sameMailbox(mailbox, m)}
                depth={1 + f.depth}
                onClick={() => (f.selectable ? select(m, f) : undefined)}
                testId={`folder-${f.path}`}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Mail section of the left sidebar: Compose, unified mailboxes, then each account's folders. */
export function MailSidebar() {
  // A sender filter keeps its mailbox highlighted.
  const mailbox = baseMailbox(useUi((s) => s.mailbox));
  const setMailbox = useUi((s) => s.setMailbox);
  const { data: accounts } = useAccounts();
  const { data: folders } = useFolders();
  const { data: drafts } = useDrafts();

  const byAccount = useMemo(() => {
    const map = new Map<string, Folder[]>();
    folders?.forEach((f) => map.set(f.accountId, [...(map.get(f.accountId) ?? []), f]));
    return map;
  }, [folders]);

  const unifiedCount = (role: FolderRole) =>
    (folders ?? []).filter((f) => f.role === role).reduce((n, f) => n + (role === "drafts" ? f.total : f.unread), 0) +
    (role === "drafts" ? (drafts?.length ?? 0) : 0);

  const multi = (accounts?.length ?? 0) > 1;

  return (
    <nav className="px-2 pb-3" aria-label="Mailboxes">
      <button
        onClick={() => openComposer()}
        className="mb-3 mt-1 flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent text-[13px] font-semibold text-accent-fg shadow-sm transition hover:brightness-110 active:brightness-95"
        title="Compose (C)"
      >
        <Pencil className="size-4" />
        Compose
      </button>

      <div className="space-y-px">
        {UNIFIED.map(({ role, label }) => {
          const m: Mailbox = role === "pins" ? { kind: "pins" } : { kind: "unified", role };
          const icon = role === "pins" ? <Pin className="size-4" /> : ROLE_ICONS[role];
          return (
            <Item
              key={role}
              icon={icon}
              label={label}
              count={role === "inbox" ? unifiedCount("inbox") : role === "drafts" ? unifiedCount("drafts") : undefined}
              countMuted={role === "drafts"}
              active={sameMailbox(mailbox, m)}
              onClick={() => {
                setMailbox(m);
                useMail.getState().clearChecked();
              }}
              testId={`mailbox-${role}`}
            />
          );
        })}
      </div>

      {accounts && accounts.length > 0 && (
        <div className="mt-4">
          <div className="mb-0.5 px-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-faint">Accounts</div>
          {accounts.map((a) => (
            <AccountGroup
              key={a.id}
              account={a}
              folders={byAccount.get(a.id) ?? []}
              multi={multi}
              localDrafts={drafts?.filter((d) => d.message.accountId === a.id).length ?? 0}
            />
          ))}
        </div>
      )}
    </nav>
  );
}
