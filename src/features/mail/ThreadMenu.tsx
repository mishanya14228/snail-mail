import { useState, type ReactNode } from "react";
import { ContextMenu } from "radix-ui";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  Archive,
  Check,
  Download,
  Folder as FolderIcon,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  OctagonAlert,
  Pin,
  PinOff,
  Reply,
  ReplyAll,
  Trash2,
} from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import { useUi } from "@/lib/store";
import type { Folder, FolderRole, MailAction, Mailbox, MessageView, ThreadSummary } from "@/lib/types";
import { useMailActions } from "./actions";
import { openReply } from "./compose";
import { saveConversationEml } from "./eml";
import { baseMailbox, isInboxLike, ROLE_LABELS, threadKey, useFolders } from "./queries";
import type { ReplyMode } from "./reply";
import { useMail } from "./store";

/** Folders a conversation can move to straight from the menu; Trash has its own item. */
const MOVE_ROLES: FolderRole[] = ["inbox", "archive", "junk"];

export interface MoveTarget {
  key: string;
  label: string;
  role: FolderRole | null;
  depth: number;
  action: MailAction;
}

function roleAction(role: FolderRole, folderId: number): MailAction {
  if (role === "inbox") return { kind: "moveToInbox" };
  if (role === "archive") return { kind: "done" };
  if (role === "junk") return { kind: "spam" };
  return { kind: "move", folderId };
}

/** Where the shown mailbox lives, so the menu doesn't offer moving there. */
function shownPlace(shown: Mailbox, folders: Folder[]): { role: FolderRole | null; folderId: number | null } {
  if (shown.kind === "unified" || shown.kind === "accountRole") return { role: shown.role, folderId: null };
  if (shown.kind === "folder")
    return { role: folders.find((f) => f.id === shown.folderId)?.role ?? null, folderId: shown.folderId };
  return { role: null, folderId: null };
}

/**
 * The Move to list: Inbox, Archive, Spam, then the account's own folders. Conversations from
 * several accounts can only go to the folders every account has, by role.
 */
export function moveTargets(folders: Folder[], accountIds: string[], shown: Mailbox): MoveTarget[] {
  const here = shownPlace(shown, folders);
  const rank = (r: FolderRole | null) => (r ? MOVE_ROLES.indexOf(r) : MOVE_ROLES.length);
  const accounts = new Set(accountIds);
  if (accounts.size !== 1) {
    return MOVE_ROLES.filter((r) => r !== here.role)
      .filter((r) => accountIds.every((a) => folders.some((f) => f.accountId === a && f.role === r && f.selectable)))
      .map((r) => ({ key: r, label: ROLE_LABELS[r], role: r, depth: 0, action: roleAction(r, 0) }));
  }
  return folders
    .filter((f) => accounts.has(f.accountId) && f.selectable)
    .filter((f) => (f.role ? MOVE_ROLES.includes(f.role) : true))
    .filter((f) => f.id !== here.folderId && !(f.role && f.role === here.role))
    .sort((a, b) => rank(a.role) - rank(b.role) || a.path.localeCompare(b.path))
    .map((f) => ({
      key: String(f.id),
      label: f.role ? ROLE_LABELS[f.role] : f.name,
      role: f.role,
      depth: f.role ? 0 : f.depth,
      action: f.role ? roleAction(f.role, f.id) : { kind: "move", folderId: f.id },
    }));
}

/** Every message of the given conversations, loaded if they aren't yet. */
async function loadMessages(qc: QueryClient, ids: number[], shown: Mailbox): Promise<MessageView[]> {
  const mailbox = baseMailbox(shown);
  const details = await Promise.all(
    ids.map((id) =>
      qc.fetchQuery({
        queryKey: [...threadKey(id), mailbox],
        queryFn: () => api.mail.thread(id, mailbox),
        staleTime: 10_000,
      }),
    ),
  );
  return details.flatMap((d) => d.messages);
}

function couldNot(e: unknown) {
  useMail.getState().pushToast({ message: `Couldn't open the conversation: ${errorMessage(e)}`, tone: "error" });
}

const itemClass =
  "flex h-7 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 text-[13px] text-fg outline-none data-[highlighted]:bg-hover";

function Item({
  icon,
  label,
  keys,
  onSelect,
}: {
  icon: ReactNode;
  label: string;
  keys?: string;
  onSelect: () => void;
}) {
  return (
    <ContextMenu.Item className={itemClass} onSelect={onSelect}>
      <span className="flex size-4 items-center justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {keys && <span className="text-[11.5px] text-faint">{keys}</span>}
    </ContextMenu.Item>
  );
}

const Separator = () => <ContextMenu.Separator className="mx-2 my-1 h-px bg-line" />;

/** What a right-click on a conversation offers: the reading-pane toolbar, with folders inline. */
function ThreadMenuContent({ thread, threads }: { thread: ThreadSummary; threads: ThreadSummary[] }) {
  const qc = useQueryClient();
  const { act } = useMailActions();
  const shown = useUi((s) => s.mailbox);
  const checked = useMail((s) => s.checked);
  const { data: folders } = useFolders();

  // Right-clicking inside a selection acts on all of it; elsewhere on that row alone.
  const ids = checked.length > 1 && checked.includes(thread.id) ? checked : [thread.id];
  const chosen = ids.length === 1 ? [thread] : threads.filter((t) => ids.includes(t.id));
  const single = ids.length === 1;
  const anyUnread = chosen.some((t) => t.unreadCount > 0);
  const allPinned = chosen.every((t) => t.flagged);
  const accountIds = [...new Set(chosen.map((t) => t.accountId))];
  const targets = folders ? moveTargets(folders, accountIds, shown) : [];
  const archiveView = shownPlace(shown, folders ?? []).role;
  const offerDone = !archiveView || archiveView === "inbox" || isInboxLike(shown);

  const run = (action: MailAction) => void act(ids, action);
  const reply = async (mode: ReplyMode) => {
    try {
      const messages = (await loadMessages(qc, [thread.id], shown)).filter((m) => !m.draft);
      const latest = messages[messages.length - 1];
      if (latest) await openReply(latest.id, mode);
    } catch (e) {
      couldNot(e);
    }
  };
  const save = async () => {
    try {
      await saveConversationEml(await loadMessages(qc, ids, shown));
    } catch (e) {
      couldNot(e);
    }
  };

  return (
    <ContextMenu.Portal>
      <ContextMenu.Content
        data-hotkeys-blocked
        data-testid="thread-menu"
        aria-label={single ? "Conversation actions" : `Actions for ${ids.length} conversations`}
        className="z-50 w-60 rounded-[10px] border border-line bg-elevated p-1 shadow-pop"
      >
        {!single && (
          <ContextMenu.Label className="flex h-[26px] items-center px-2.5 text-[12px] font-semibold text-muted">
            {ids.length} conversations
          </ContextMenu.Label>
        )}
        {offerDone ? (
          <Item icon={<Check className="size-[15px]" />} label="Done" keys="E" onSelect={() => run({ kind: "done" })} />
        ) : (
          <Item
            icon={<Inbox className="size-[15px]" />}
            label="Move to Inbox"
            onSelect={() => run({ kind: "moveToInbox" })}
          />
        )}
        <Item
          icon={allPinned ? <PinOff className="size-[15px]" /> : <Pin className="size-[15px]" />}
          label={allPinned ? "Unpin" : "Pin"}
          keys="D"
          onSelect={() => run({ kind: allPinned ? "unpin" : "pin" })}
        />
        <Item
          icon={<Trash2 className="size-[15px]" />}
          label="Trash"
          keys="#"
          onSelect={() => run({ kind: "trash" })}
        />
        <Item
          icon={anyUnread ? <MailOpen className="size-[15px]" /> : <Mail className="size-[15px]" />}
          label={anyUnread ? "Mark as read" : "Mark as unread"}
          keys="U"
          onSelect={() => run({ kind: anyUnread ? "markRead" : "markUnread" })}
        />

        {targets.length > 0 && (
          <>
            <Separator />
            <ContextMenu.Label className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-faint">
              Move to
            </ContextMenu.Label>
            <ContextMenu.Group className="max-h-[232px] overflow-y-auto" data-testid="thread-menu-folders">
              {targets
                .filter((t) => !(t.role === "inbox" && !offerDone))
                .map((t) => (
                  <ContextMenu.Item
                    key={t.key}
                    className={itemClass}
                    style={{ paddingLeft: 10 + t.depth * 12 }}
                    onSelect={() => run(t.action)}
                  >
                    <span className="flex size-4 items-center justify-center text-muted">
                      {t.role === "inbox" ? (
                        <Inbox className="size-[15px]" />
                      ) : t.role === "archive" ? (
                        <Archive className="size-[15px]" />
                      ) : t.role === "junk" ? (
                        <OctagonAlert className="size-[15px]" />
                      ) : (
                        <FolderIcon className="size-[15px]" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{t.label}</span>
                  </ContextMenu.Item>
                ))}
            </ContextMenu.Group>
          </>
        )}

        <Separator />
        <Item
          icon={<Download className="size-[15px]" />}
          label={single ? "Save as .eml…" : `Save ${ids.length} as .eml…`}
          onSelect={() => void save()}
        />

        {single && (
          <>
            <Separator />
            <Item
              icon={<Reply className="size-[15px]" />}
              label="Reply"
              keys="⇧R"
              onSelect={() => void reply("reply")}
            />
            <Item
              icon={<ReplyAll className="size-[15px]" />}
              label="Reply all"
              keys="R"
              onSelect={() => void reply("replyAll")}
            />
            <Item
              icon={<Forward className="size-[15px]" />}
              label="Forward"
              keys="F"
              onSelect={() => void reply("forward")}
            />
          </>
        )}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}

/** Wraps a conversation row so a right-click opens Snail's menu instead of the system one. */
export function ThreadMenu({
  thread,
  threads,
  children,
}: {
  thread: ThreadSummary;
  threads: ThreadSummary[];
  children: ReactNode;
}) {
  // The menu's queries and folder list are only worked out for the row that was clicked.
  const [open, setOpen] = useState(false);
  return (
    <ContextMenu.Root onOpenChange={setOpen}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      {open && <ThreadMenuContent thread={thread} threads={threads} />}
    </ContextMenu.Root>
  );
}
