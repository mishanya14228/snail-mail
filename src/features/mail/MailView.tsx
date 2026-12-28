import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePaletteCommands, type PaletteCommand } from "@/lib/commands";
import { CommandPalette } from "@/features/command/CommandPalette";
import { shortcutKey, useHotkeys } from "@/lib/hotkeys";
import { useAccounts } from "@/lib/queries";
import { NoAccounts } from "@/features/settings/NoAccounts";
import { useUi } from "@/lib/store";
import type { ThreadDetail, ThreadSummary } from "@/lib/types";
import { useMailActions } from "./actions";
import { Composer } from "./Composer";
import { openComposer, openReply, useComposer } from "./compose";
import { latestCachedMessage, listedThreads } from "./queries";
import { ReadingPane } from "./ReadingPane";
import { ShortcutHelp } from "./ShortcutHelp";
import { saveConversationEml, saveMessageEml } from "./eml";
import { useMail } from "./store";
import { ThreadList } from "./ThreadList";
import { MailToasts } from "./Toasts";
import { undoSend } from "./sendQueue";
import type { ReplyMode } from "./reply";

function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** Mail keyboard shortcuts, active while Mail is shown and the composer is closed. */
function useMailHotkeys() {
  const qc = useQueryClient();
  const mode = useUi((s) => s.mode);
  const composerOpen = useComposer((s) => s.open);
  const { act, undo } = useMailActions();

  const list = (): ThreadSummary[] => {
    const { mailbox } = useUi.getState();
    return listedThreads(qc, mailbox, useMail.getState().listFilter, useUi.getState().selectedThreadId);
  };
  const targets = (): number[] => {
    const checked = useMail.getState().checked;
    if (checked.length) return checked;
    const sel = useUi.getState().selectedThreadId;
    return sel === null ? [] : [sel];
  };
  const move = (delta: number) => {
    const threads = list();
    if (threads.length === 0) return;
    const sel = useUi.getState().selectedThreadId;
    const idx = threads.findIndex((t) => t.id === sel);
    const next =
      idx < 0 ? (delta > 0 ? 0 : threads.length - 1) : Math.min(threads.length - 1, Math.max(0, idx + delta));
    useMail.getState().clearChecked();
    useUi.getState().selectThread(threads[next].id);
  };
  const latestMessage = (): number | null => {
    const sel = useUi.getState().selectedThreadId;
    return sel === null ? null : latestCachedMessage(qc, sel);
  };
  const reply = (mode: ReplyMode) => {
    const id = latestMessage();
    if (id !== null) openReply(id, mode);
  };
  const summaries = (ids: number[]) => list().filter((t) => ids.includes(t.id));
  const undoLast = () => {
    if (undoSend()) return;
    const toast = useMail.getState().toasts.at(-1);
    if (toast?.undoToken) {
      useMail.getState().dismissToast(toast.id);
      undo(toast.undoToken);
    }
  };

  const enabled = mode === "mail" && !composerOpen;
  useHotkeys(
    {
      j: () => move(1),
      arrowdown: () => move(1),
      k: () => move(-1),
      arrowup: () => move(-1),
      enter: () => {
        if (useUi.getState().selectedThreadId === null) move(1);
      },
      o: () => {
        if (useUi.getState().selectedThreadId === null) move(1);
      },
      e: () => act(targets(), { kind: "done" }),
      p: () => {
        const ids = targets();
        const allPinned = ids.length > 0 && summaries(ids).every((t) => t.flagged);
        act(ids, { kind: allPinned ? "unpin" : "pin" });
      },
      d: () => act(targets(), { kind: "trash" }),
      "#": () => act(targets(), { kind: "trash" }),
      delete: () => act(targets(), { kind: "trash" }),
      backspace: () => act(targets(), { kind: "trash" }),
      u: () => {
        const ids = targets();
        const anyUnread = summaries(ids).some((t) => t.unreadCount > 0);
        act(ids, { kind: anyUnread ? "markRead" : "markUnread" });
      },
      "!": () => act(targets(), { kind: "spam" }),
      z: undoLast,
      r: () => reply("reply"),
      "shift+r": () => reply("replyAll"),
      f: () => reply("forward"),
      c: () => openComposer(),
      "/": () => useMail.getState().focusSearch(),
      "?": () => useMail.getState().setHelpOpen(true),
      escape: () => {
        if (useMail.getState().checked.length) useMail.getState().clearChecked();
        else useUi.getState().selectThread(null);
      },
    },
    enabled,
  );

  // ⌘Z undoes the last mail action, but never steals text undo from a field.
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && !e.shiftKey && shortcutKey(e) === "z" && !isTyping(e.target)) {
        e.preventDefault();
        undoLast();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}

/** Palette commands that act on the open conversation. */
function useThreadCommands() {
  const qc = useQueryClient();
  const selected = useUi((s) => s.selectedThreadId);
  const { act } = useMailActions();
  const commands = useMemo<PaletteCommand[]>(() => {
    if (selected === null) return [];
    const messages = () =>
      (
        qc.getQueriesData<ThreadDetail>({ queryKey: ["thread", selected] }).find(([, d]) => d?.messages?.length)?.[1]
          ?.messages ?? []
      ).filter((m) => !m.draft);
    const flagged = () =>
      qc.getQueriesData<ThreadDetail>({ queryKey: ["thread", selected] }).find(([, d]) => d?.thread)?.[1]?.thread
        .flagged ?? false;
    return [
      {
        id: "thread-done",
        group: "Conversation",
        title: "Mark as done",
        shortcut: "E",
        run: () => act([selected], { kind: "done" }),
      },
      {
        id: "thread-pin",
        group: "Conversation",
        title: "Pin / unpin",
        shortcut: "P",
        keywords: ["flag", "star"],
        run: () => act([selected], { kind: flagged() ? "unpin" : "pin" }),
      },
      {
        id: "thread-trash",
        group: "Conversation",
        title: "Move to Trash",
        shortcut: "D",
        run: () => act([selected], { kind: "trash" }),
      },
      {
        id: "thread-unread",
        group: "Conversation",
        title: "Mark as unread",
        shortcut: "U",
        run: () => act([selected], { kind: "markUnread" }),
      },
      {
        id: "thread-spam",
        group: "Conversation",
        title: "Report spam",
        shortcut: "!",
        run: () => act([selected], { kind: "spam" }),
      },
      {
        id: "thread-save-eml",
        group: "Conversation",
        title: "Save message as .eml",
        keywords: ["export", "download", "eml", "source"],
        run: () => {
          const list = messages();
          if (list.length) void saveMessageEml(list[list.length - 1]);
        },
      },
      {
        id: "thread-save-all-eml",
        group: "Conversation",
        title: "Save conversation as .eml",
        keywords: ["export", "download", "eml", "all messages"],
        run: () => void saveConversationEml(messages()),
      },
    ];
  }, [selected, act, qc]);
  usePaletteCommands("mail-thread", commands);
}

/** Main mail area: thread list + reading pane, with the composer over the pane. */
export function MailView() {
  useMailHotkeys();
  useThreadCommands();
  const { data: accounts } = useAccounts();

  if (accounts && accounts.length === 0) return <NoAccounts area="mail" />;

  return (
    <div className="flex min-w-0 flex-1">
      <ThreadList />
      <div className="relative flex min-w-0 flex-1 bg-bg">
        <ReadingPane />
        <Composer />
      </div>
      <MailToasts />
      <ShortcutHelp />
      {/* No-op if App already mounts the palette. */}
      <CommandPalette />
    </div>
  );
}
