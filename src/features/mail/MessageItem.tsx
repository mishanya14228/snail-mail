import { useState } from "react";
import clsx from "clsx";
import {
  CalendarDays,
  Download,
  File,
  FileArchive,
  FileImage,
  FileText,
  Forward,
  ImageOff,
  Reply,
  ReplyAll,
} from "lucide-react";
import { api, errorMessage, isTauri } from "@/lib/ipc";
import { useSettings } from "@/lib/queries";
import type { Account, Address, AttachmentInfo, MessageView } from "@/lib/types";
import { Avatar, IconButton, Spinner } from "@/components/ui";
import { MessageFrame } from "@/components/MessageFrame";
import { firstName, sameEmail, shortName } from "./address";
import { openReply } from "./compose";
import { formatListDate, formatMessageDate, formatSize } from "./format";
import { useMessageBody } from "./queries";
import { useMail } from "./store";

function recipientLine(m: MessageView, own: string | undefined): string {
  const name = (a: Address) => (own && sameEmail(a.email, own) ? "me" : firstName(a));
  const to = m.to.map(name);
  const parts = [to.length ? `to ${to.join(", ")}` : "to undisclosed recipients"];
  if (m.cc.length) parts.push(`cc ${m.cc.map(name).join(", ")}`);
  if (m.bcc.length) parts.push(`bcc ${m.bcc.map(name).join(", ")}`);
  return parts.join(" · ");
}

function attachmentIcon(a: AttachmentInfo) {
  const t = a.mimeType.toLowerCase();
  if (t.startsWith("image/")) return <FileImage className="size-4" />;
  if (t === "application/pdf" || t.startsWith("text/plain") || t.includes("word")) return <FileText className="size-4" />;
  if (t === "text/calendar") return <CalendarDays className="size-4" />;
  if (t.includes("zip") || t.includes("compressed")) return <FileArchive className="size-4" />;
  return <File className="size-4" />;
}

function Attachments({ messageId, attachments }: { messageId: number; attachments: AttachmentInfo[] }) {
  const visible = attachments.filter((a) => !a.inline);
  if (visible.length === 0) return null;

  const save = async (a: AttachmentInfo) => {
    try {
      if (isTauri) {
        const { save: saveDialog } = await import("@tauri-apps/plugin-dialog");
        const path = await saveDialog({ defaultPath: a.filename });
        if (!path) return;
        await api.mail.saveAttachment(messageId, a.index, path);
      } else {
        await api.mail.saveAttachment(messageId, a.index, a.filename);
      }
      useMail.getState().pushToast({ message: `Saved ${a.filename}` });
    } catch (e) {
      useMail.getState().pushToast({ message: errorMessage(e), tone: "error" });
    }
  };

  return (
    <div className="flex flex-wrap gap-2 px-5 pb-4" data-testid="attachments">
      {visible.map((a) => (
        <div
          key={a.index}
          className="group flex h-10 max-w-[260px] items-center gap-2 rounded-lg border border-line bg-sunken pl-2.5 pr-1 text-[12.5px]"
        >
          <button
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            title={`Open ${a.filename}`}
            onClick={() =>
              api.mail.openAttachment(messageId, a.index).catch((e) =>
                useMail.getState().pushToast({ message: errorMessage(e), tone: "error" }),
              )
            }
          >
            <span className="text-muted">{attachmentIcon(a)}</span>
            <span className="min-w-0">
              <span className="block truncate font-medium text-fg">{a.filename}</span>
              <span className="block text-[11px] text-faint">{formatSize(a.size)}</span>
            </span>
          </button>
          <IconButton size="sm" label={`Save ${a.filename}`} onClick={() => save(a)} className="opacity-0 group-hover:opacity-100">
            <Download className="size-3.5" />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

function Body({ message }: { message: MessageView }) {
  const settings = useSettings();
  const [allowRemote, setAllowRemote] = useState(settings.data?.remoteImages === "always");
  const body = useMessageBody(message.id, allowRemote);

  if (body.isLoading) {
    return (
      <div className="flex items-center gap-2 px-5 pb-5 text-[12.5px] text-faint">
        <Spinner className="size-3.5" /> Loading message…
      </div>
    );
  }
  if (body.isError || !body.data) {
    return <div className="px-5 pb-5 text-[12.5px] text-danger">Couldn't load this message: {errorMessage(body.error)}</div>;
  }
  const b = body.data;
  return (
    <>
      {b.hasRemoteContent && !b.remoteContentAllowed && (
        <div className="mx-5 mb-3 flex items-center gap-2 rounded-md bg-sunken px-3 py-2 text-[12px] text-muted" data-testid="remote-banner">
          <ImageOff className="size-3.5 shrink-0" />
          <span className="flex-1">Images are hidden to protect your privacy.</span>
          <button className="font-medium text-accent hover:underline" onClick={() => setAllowRemote(true)}>
            Load images
          </button>
        </div>
      )}
      <div className="px-5 pb-4" data-testid="message-body">
        {b.html ? (
          // Emails are designed for white paper; in dark mode give the sheet a margin so it reads as one.
          <div className="dark:rounded-lg dark:bg-white dark:p-3">
            <MessageFrame html={b.html} title={message.subject} />
          </div>
        ) : (
          <pre className="selectable whitespace-pre-wrap break-words font-sans text-[14px] leading-[1.55] text-fg">{b.text}</pre>
        )}
      </div>
      <Attachments messageId={message.id} attachments={b.attachments} />
    </>
  );
}

export function CollapsedMessage({ message, onExpand }: { message: MessageView; onExpand: () => void }) {
  return (
    <button
      onClick={onExpand}
      data-testid="message-collapsed"
      className="flex w-full items-center gap-3 rounded-xl border border-line bg-elevated px-4 py-2.5 text-left transition-colors hover:bg-hover"
    >
      <Avatar name={message.from?.name} email={message.from?.email ?? "?"} size={26} />
      <span className={clsx("w-36 shrink-0 truncate text-[13px]", message.seen ? "font-medium" : "font-semibold")}>
        {shortName(message.from)}
      </span>
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{message.snippet}</span>
      <span className="shrink-0 text-[11.5px] text-faint">{formatListDate(message.date)}</span>
    </button>
  );
}

export function ExpandedMessage({
  message,
  account,
  collapsible,
  onCollapse,
}: {
  message: MessageView;
  account: Account | undefined;
  collapsible: boolean;
  onCollapse: () => void;
}) {
  return (
    <article className="rounded-xl border border-line bg-elevated shadow-[0_1px_2px_rgba(0,0,0,0.03)]" data-testid="message">
      <header
        className={clsx("group flex items-start gap-3 px-5 pb-3 pt-4", collapsible && "cursor-pointer")}
        onClick={collapsible ? onCollapse : undefined}
      >
        <Avatar name={message.from?.name} email={message.from?.email ?? "?"} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-[13.5px] font-semibold">{shortName(message.from)}</span>
            {message.from?.name && <span className="selectable truncate text-[12px] text-faint">{message.from.email}</span>}
            {message.draft && <span className="rounded bg-warning/15 px-1 text-[10.5px] font-semibold text-warning">Draft</span>}
          </div>
          <div className="truncate text-[12px] text-muted">{recipientLine(message, account?.email)}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div className="hidden items-center group-hover:flex" onClick={(e) => e.stopPropagation()}>
            <IconButton size="sm" label="Reply" onClick={() => openReply(message.id, "reply")}>
              <Reply className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Reply all" onClick={() => openReply(message.id, "replyAll")}>
              <ReplyAll className="size-3.5" />
            </IconButton>
            <IconButton size="sm" label="Forward" onClick={() => openReply(message.id, "forward")}>
              <Forward className="size-3.5" />
            </IconButton>
          </div>
          <span className="text-[11.5px] text-faint">{formatMessageDate(message.date)}</span>
        </div>
      </header>
      <Body message={message} />
    </article>
  );
}
