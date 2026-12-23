import { useEffect, useMemo, useRef, useState } from "react";
import { Popover } from "radix-ui";
import {
  Check,
  Folder as FolderIcon,
  FolderInput,
  Forward,
  Inbox,
  MailOpen,
  MessagesSquare,
  Pin,
  Reply,
  ReplyAll,
  Trash2,
  Download,
} from "lucide-react";
import { errorMessage } from "@/lib/ipc";
import { useAccountMap } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { Folder, MessageView, ThreadDetail } from "@/lib/types";
import { DragBar, EmptyState, IconButton, Kbd, Spinner } from "@/components/ui";
import { saveConversationEml } from "./eml";
import { useMailActions } from "./actions";
import { openReply } from "./compose";
import { CollapsedMessage, ExpandedMessage } from "./MessageItem";
import { ROLE_LABELS, useFolders, useThread } from "./queries";
import { LinkPreview, useHoveredLink } from "./LinkPreview";

function MoveMenu({ thread, folders }: { thread: ThreadDetail; folders: Folder[] }) {
  const { act } = useMailActions();
  const [open, setOpen] = useState(false);
  const targets = folders
    .filter((f) => f.accountId === thread.thread.accountId && f.selectable)
    .filter((f) => !f.role || ["inbox", "archive", "junk", "trash"].includes(f.role))
    .sort((a, b) => (a.role ? 0 : 1) - (b.role ? 0 : 1) || a.path.localeCompare(b.path));

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label="Move to…">
          <FolderInput className="size-4" />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          data-hotkeys-blocked
          className="z-50 max-h-80 w-56 overflow-y-auto rounded-lg border border-line bg-elevated p-1 shadow-pop"
        >
          <div className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-faint">Move to</div>
          {targets.map((f) => (
            <button
              key={f.id}
              onClick={() => {
                setOpen(false);
                if (f.role === "inbox") act([thread.thread.id], { kind: "moveToInbox" });
                else if (f.role === "trash") act([thread.thread.id], { kind: "trash" });
                else if (f.role === "junk") act([thread.thread.id], { kind: "spam" });
                else if (f.role === "archive") act([thread.thread.id], { kind: "done" });
                else act([thread.thread.id], { kind: "move", folderId: f.id });
              }}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover"
              style={{ paddingLeft: 8 + (f.role ? 0 : f.depth * 12) }}
            >
              {f.role === "inbox" ? <Inbox className="size-3.5 text-muted" /> : <FolderIcon className="size-3.5 text-muted" />}
              <span className="truncate">{f.role ? ROLE_LABELS[f.role] : f.name}</span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type Block = { kind: "expanded" | "collapsed"; message: MessageView } | { kind: "more"; messages: MessageView[] };

/** Expanded: unread messages and the newest one. Long runs of read messages fold into "N more". */
function buildBlocks(messages: MessageView[], expanded: Set<number>, showAll: boolean): Block[] {
  const blocks: Block[] = [];
  const last = messages.length - 1;
  let run: MessageView[] = [];
  const flush = () => {
    if (run.length > 3 && !showAll) {
      blocks.push({ kind: "collapsed", message: run[0] });
      blocks.push({ kind: "more", messages: run.slice(1, -1) });
      blocks.push({ kind: "collapsed", message: run[run.length - 1] });
    } else run.forEach((m) => blocks.push({ kind: "collapsed", message: m }));
    run = [];
  };
  messages.forEach((m, i) => {
    if (expanded.has(m.id) || i === last) {
      flush();
      blocks.push({ kind: "expanded", message: m });
    } else run.push(m);
  });
  flush();
  return blocks;
}

export function ReadingPane() {
  const selectedId = useUi((s) => s.selectedThreadId);
  const mailbox = useUi((s) => s.mailbox);
  const thread = useThread(selectedId, mailbox);
  const { data: folders } = useFolders();
  const accounts = useAccountMap();
  const { act, markReadQuietly } = useMailActions();

  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const initFor = useRef<number | null>(null);
  const markedFor = useRef<number | null>(null);
  // A link preview belongs to the conversation it was hovered in.
  useEffect(() => () => useHoveredLink.getState().set(null), [selectedId]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const data = thread.data;
  useEffect(() => {
    if (!data || initFor.current === data.thread.id) return;
    initFor.current = data.thread.id;
    setExpanded(new Set(data.messages.filter((m) => !m.seen).map((m) => m.id)));
    setShowAll(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [data]);

  useEffect(() => {
    if (!data || markedFor.current === data.thread.id) return;
    markedFor.current = data.thread.id;
    if (data.thread.unreadCount > 0) markReadQuietly(data.thread.id);
  }, [data, markReadQuietly]);

  const blocks = useMemo(() => (data ? buildBlocks(data.messages, expanded, showAll) : []), [data, expanded, showAll]);

  if (selectedId === null || thread.isLoading || thread.isError || !data) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <DragBar />
        <div className="min-h-0 flex-1 pb-[52px]">
          {selectedId === null ? (
            <EmptyState icon={<MessagesSquare className="size-10" strokeWidth={1.5} />} title="No conversation selected">
              <span className="inline-flex items-center gap-1.5">
                Use <Kbd>J</Kbd> <Kbd>K</Kbd> to move, <Kbd>E</Kbd> to mark done, <Kbd>?</Kbd> for all shortcuts.
              </span>
            </EmptyState>
          ) : thread.isLoading ? (
            <div className="flex h-full items-center justify-center text-faint">
              <Spinner />
            </div>
          ) : (
            <EmptyState title="Couldn't open this conversation">{errorMessage(thread.error)}</EmptyState>
          )}
        </div>
      </div>
    );
  }

  const t = data.thread;
  const account = accounts.get(t.accountId);
  const latest = data.messages[data.messages.length - 1];
  const inInbox = data.messages.some((m) => m.roles.includes("inbox"));

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <DragBar className="justify-end gap-0.5 border-b border-line px-3">
        {inInbox ? (
          <IconButton label="Done (E)" onClick={() => act([t.id], { kind: "done" })}>
            <Check className="size-[18px]" />
          </IconButton>
        ) : (
          <IconButton label="Move to Inbox" onClick={() => act([t.id], { kind: "moveToInbox" })}>
            <Inbox className="size-4" />
          </IconButton>
        )}
        <IconButton
          label={t.flagged ? "Unpin (P)" : "Pin (P)"}
          active={t.flagged}
          onClick={() => act([t.id], { kind: t.flagged ? "unpin" : "pin" })}
        >
          <Pin className={t.flagged ? "size-4 fill-current text-accent" : "size-4"} />
        </IconButton>
        <IconButton label="Trash (D)" onClick={() => act([t.id], { kind: "trash" })}>
          <Trash2 className="size-4" />
        </IconButton>
        <IconButton label="Mark as unread (U)" onClick={() => act([t.id], { kind: "markUnread" })}>
          <MailOpen className="size-4" />
        </IconButton>
        {folders && <MoveMenu thread={data} folders={folders} />}
        <SaveConversationButton messages={data.messages} />
        <span className="mx-1.5 h-5 w-px bg-line" />
        <IconButton label="Reply (R)" onClick={() => openReply(latest.id, "reply")}>
          <Reply className="size-4" />
        </IconButton>
        <IconButton label="Reply all (⇧R)" onClick={() => openReply(latest.id, "replyAll")}>
          <ReplyAll className="size-4" />
        </IconButton>
        <IconButton label="Forward (F)" onClick={() => openReply(latest.id, "forward")}>
          <Forward className="size-4" />
        </IconButton>
      </DragBar>

      <div className="relative flex min-h-0 flex-1 flex-col">
      <LinkPreview />
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-sunken">
        <div className="mx-auto max-w-[860px] px-6 pb-16 pt-5">
          <div className="mb-4 px-1">
            <h2 className="selectable text-[20px] font-semibold leading-snug" data-testid="thread-subject">
              {t.subject || "(no subject)"}
            </h2>
            <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
              {accounts.size > 1 && account && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ backgroundColor: account.color }} />
                  {account.email}
                </span>
              )}
              {data.messages.length > 1 && <span>{data.messages.length} messages</span>}
              {t.flagged && (
                <span className="inline-flex items-center gap-1 font-medium text-accent">
                  <Pin className="size-3 fill-current" /> Pinned
                </span>
              )}
            </div>
          </div>
          <div className="space-y-2">
            {blocks.map((b, i) =>
              b.kind === "more" ? (
                <button
                  key={`more-${i}`}
                  onClick={() => setShowAll(true)}
                  className="flex w-full items-center gap-3 px-4 py-1 text-[12px] font-medium text-accent"
                >
                  <span className="h-px flex-1 bg-line" />
                  {b.messages.length} more {b.messages.length === 1 ? "message" : "messages"}
                  <span className="h-px flex-1 bg-line" />
                </button>
              ) : b.kind === "collapsed" ? (
                <CollapsedMessage
                  key={b.message.id}
                  message={b.message}
                  onExpand={() => setExpanded((s) => new Set(s).add(b.message.id))}
                />
              ) : (
                <ExpandedMessage
                  key={b.message.id}
                  message={b.message}
                  account={account}
                  collapsible={b.message.id !== latest.id}
                  onCollapse={() =>
                    setExpanded((s) => {
                      const n = new Set(s);
                      n.delete(b.message.id);
                      return n;
                    })
                  }
                />
              ),
            )}
          </div>
          <div className="mt-4 flex gap-2 px-1">
            <button
              onClick={() => openReply(latest.id, "reply")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-elevated px-3.5 text-[12.5px] font-medium text-fg hover:bg-hover"
            >
              <Reply className="size-3.5" /> Reply
            </button>
            <button
              onClick={() => openReply(latest.id, "replyAll")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-elevated px-3.5 text-[12.5px] font-medium text-fg hover:bg-hover"
            >
              <ReplyAll className="size-3.5" /> Reply all
            </button>
            <button
              onClick={() => openReply(latest.id, "forward")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-elevated px-3.5 text-[12.5px] font-medium text-fg hover:bg-hover"
            >
              <Forward className="size-3.5" /> Forward
            </button>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

function SaveConversationButton({ messages }: { messages: MessageView[] }) {
  const [busy, setBusy] = useState(false);
  const count = messages.filter((m) => !m.draft).length;
  if (count === 0) return null;
  return (
    <IconButton
      label={count > 1 ? `Save conversation as .eml (${count} files)` : "Save as .eml"}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await saveConversationEml(messages);
        setBusy(false);
      }}
    >
      {busy ? <Spinner className="size-4" /> : <Download className="size-4" />}
    </IconButton>
  );
}
