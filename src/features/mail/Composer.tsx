import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extension-placeholder";
import clsx from "clsx";
import {
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Quote,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { api, errorMessage, isTauri } from "@/lib/ipc";
import { useAccounts, useSettings } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { Account, Address, OutgoingAttachment, OutgoingMessage } from "@/lib/types";
import { Button, IconButton, Kbd } from "@/components/ui";
import { MessageFrame } from "@/components/MessageFrame";
import { isValidEmail } from "./address";
import { useComposer, type ComposerInit } from "./compose";
import { formatSize } from "./format";
import { mailboxAccount, useFolders } from "./queries";
import { RecipientInput, type RecipientInputHandle } from "./RecipientInput";
import { sendLater } from "./sendQueue";
import { useMail } from "./store";

const TITLES: Record<ComposerInit["mode"], string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function signatureHtml(account: Account | undefined): string {
  const sig = account?.signature?.trim();
  if (!sig) return "";
  return `<p>-- <br>${sig.split("\n").map(escapeHtml).join("<br>")}</p>`;
}

/** Replaces the last "-- " signature paragraph in the editor HTML (or appends one). */
function swapSignature(html: string, next: string): string {
  const idx = html.lastIndexOf("<p>-- ");
  if (idx >= 0) {
    const end = html.indexOf("</p>", idx);
    if (end >= 0) return html.slice(0, idx) + next + html.slice(end + 4);
  }
  return next ? html + next : html;
}

const EXT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  txt: "text/plain",
  csv: "text/csv",
  zip: "application/zip",
  ics: "text/calendar",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function mimeFor(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MIME[ext] ?? "application/octet-stream";
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function Toolbar({ editor }: { editor: Editor | null }) {
  if (!editor) return null;
  const btn = (label: string, active: boolean, run: () => void, icon: React.ReactNode) => (
    <IconButton
      size="sm"
      label={label}
      active={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {icon}
    </IconButton>
  );
  return (
    <div className="flex items-center gap-0.5">
      {btn("Bold (⌘B)", editor.isActive("bold"), () => editor.chain().focus().toggleBold().run(), <Bold className="size-3.5" />)}
      {btn("Italic (⌘I)", editor.isActive("italic"), () => editor.chain().focus().toggleItalic().run(), <Italic className="size-3.5" />)}
      {btn("Bulleted list", editor.isActive("bulletList"), () => editor.chain().focus().toggleBulletList().run(), <List className="size-3.5" />)}
      {btn("Numbered list", editor.isActive("orderedList"), () => editor.chain().focus().toggleOrderedList().run(), <ListOrdered className="size-3.5" />)}
      {btn("Quote", editor.isActive("blockquote"), () => editor.chain().focus().toggleBlockquote().run(), <Quote className="size-3.5" />)}
      {btn(
        "Link",
        editor.isActive("link"),
        () => {
          if (editor.isActive("link")) {
            editor.chain().focus().unsetLink().run();
            return;
          }
          const url = window.prompt("Link address", "https://");
          if (url && url !== "https://") editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
        },
        <Link2 className="size-3.5" />,
      )}
    </div>
  );
}

function ComposerPanel({ init }: { init: ComposerInit }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const close = useComposer((s) => s.close);
  const { data: accounts } = useAccounts();
  const { data: folders } = useFolders();
  const mailbox = useUi((s) => s.mailbox);

  const defaultAccount = init.accountId ?? mailboxAccount(mailbox, folders) ?? accounts?.[0]?.id ?? "";
  const [accountId, setAccountId] = useState(defaultAccount);
  const [to, setTo] = useState<Address[]>(init.to);
  const [cc, setCc] = useState<Address[]>(init.cc);
  const [bcc, setBcc] = useState<Address[]>(init.bcc);
  const [showCc, setShowCc] = useState(init.cc.length > 0);
  const [showBcc, setShowBcc] = useState(init.bcc.length > 0);
  const [subject, setSubject] = useState(init.subject);
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>(init.attachments);
  const [includeQuote, setIncludeQuote] = useState(init.includeQuote);
  const [draftId, setDraftId] = useState<string | null>(init.draftId);
  const [dirty, setDirty] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const toRef = useRef<RecipientInputHandle>(null);
  const ccRef = useRef<RecipientInputHandle>(null);
  const bccRef = useRef<RecipientInputHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const initialHtml = useMemo(() => {
    const body = init.html || "<p></p>";
    if (init.draftId) return body;
    const sig = signatureHtml(accounts?.find((a) => a.id === defaultAccount));
    return sig ? `${body}<p></p>${sig}` : body;
    // Initial content only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true }, heading: false }),
      Placeholder.configure({ placeholder: init.mode === "new" ? "Write your message…" : "Write your reply…" }),
    ],
    content: initialHtml,
    immediatelyRender: true,
    onUpdate: () => setDirty(true),
    editorProps: { attributes: { class: "selectable text-[14px] leading-[1.55] text-fg", "aria-label": "Message body" } },
  });

  // Focus: recipients for new messages, body for replies.
  useEffect(() => {
    if (!editor) return;
    if (init.to.length === 0) toRef.current?.focus();
    else editor.commands.focus("start");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  const build = useCallback((): OutgoingMessage => {
    const t = toRef.current?.commit() ?? to;
    const c = ccRef.current?.commit() ?? cc;
    const b = bccRef.current?.commit() ?? bcc;
    return {
      accountId,
      to: t,
      cc: c,
      bcc: b,
      subject,
      html: editor?.getHTML() ?? "",
      // One line per paragraph: a blank line in the editor is an empty paragraph of its own.
      text: editor?.getText({ blockSeparator: "\n" }) ?? "",
      replyToMessage: init.replyToMessage,
      forwardOf: init.forwardOf,
      // A reopened draft has no quote preview but keeps the choice it was saved with.
      includeQuote: init.quoteHtml ? includeQuote : init.includeQuote,
      attachments,
      draftId,
    };
  }, [accountId, to, cc, bcc, subject, editor, init, includeQuote, attachments, draftId]);

  const hasContent = () =>
    to.length + cc.length + bcc.length > 0 || subject.trim() !== "" || (editor?.getText().replace(/--[\s\S]*$/, "").trim() ?? "") !== "" || attachments.length > 0;

  const saveDraft = useCallback(async () => {
    try {
      const d = await api.mail.saveDraft(draftId, build());
      setDraftId(d.id);
      setDirty(false);
      setSavedAt(Date.now());
      qc.invalidateQueries({ queryKey: ["drafts"] });
      return d.id;
    } catch {
      return null;
    }
  }, [draftId, build, qc]);

  // Autosave while editing.
  useEffect(() => {
    if (!dirty || sending) return;
    const t = window.setTimeout(saveDraft, 3000);
    return () => window.clearTimeout(t);
  }, [dirty, sending, saveDraft, to, cc, bcc, subject, attachments]);

  const markDirty = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };

  const changeAccount = (id: string) => {
    const next = accounts?.find((a) => a.id === id);
    if (editor) editor.commands.setContent(swapSignature(editor.getHTML(), signatureHtml(next)));
    setAccountId(id);
    setDirty(true);
  };

  const send = async () => {
    const msg = build();
    setError(null);
    const all = [...msg.to, ...msg.cc, ...msg.bcc];
    if (all.length === 0) {
      setError("Add at least one recipient.");
      toRef.current?.focus();
      return;
    }
    const bad = all.find((a) => !isValidEmail(a.email));
    if (bad) {
      setError(`“${bad.email}” doesn't look like an email address.`);
      return;
    }
    setSending(true);
    const delay = settings.data?.undoSendSeconds ?? 10;
    if (delay > 0) {
      // Saved as a draft first, so Undo can reopen it and nothing is lost if Snail quits meanwhile.
      const id = await saveDraft();
      if (id) {
        close();
        const first = all[0];
        const label = all.length > 1 ? `${first.name || first.email} and ${all.length - 1} more` : first.name || first.email;
        sendLater(qc, { ...msg, draftId: id }, label, delay);
        return;
      }
    }
    try {
      await api.mail.send(msg);
      close();
      useMail.getState().pushToast({ message: "Message sent" });
      qc.invalidateQueries({ queryKey: ["threads"] });
      qc.invalidateQueries({ queryKey: ["thread"] });
      qc.invalidateQueries({ queryKey: ["drafts"] });
      qc.invalidateQueries({ queryKey: ["folders"] });
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  };

  const closeKeepingDraft = async () => {
    if (dirty && hasContent()) {
      await saveDraft();
      useMail.getState().pushToast({ message: "Draft saved" });
    }
    close();
  };

  const discard = async () => {
    if (draftId) {
      try {
        await api.mail.deleteDraft(draftId);
      } catch {
        /* already gone */
      }
      qc.invalidateQueries({ queryKey: ["drafts"] });
    }
    close();
  };

  const addFiles = async () => {
    if (isTauri) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ multiple: true, directory: false });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      setAttachments((a) => [
        ...a,
        ...paths.map((p) => {
          const filename = String(p).split(/[\\/]/).pop() ?? "file";
          return { filename, mimeType: mimeFor(filename), path: String(p), dataBase64: null };
        }),
      ]);
      setDirty(true);
    } else fileRef.current?.click();
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={TITLES[init.mode]}
      data-testid="composer"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          e.stopPropagation();
          send();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeKeepingDraft();
        }
      }}
      className="absolute inset-3 z-20 flex flex-col overflow-hidden rounded-xl border border-line bg-elevated shadow-pop"
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-line pl-4 pr-2">
        <span className="text-[13.5px] font-semibold">{TITLES[init.mode]}</span>
        <div className="flex items-center gap-2">
          {savedAt && !dirty && <span className="text-[11.5px] text-faint">Draft saved</span>}
          <IconButton label="Close (Esc)" onClick={closeKeepingDraft}>
            <X className="size-4" />
          </IconButton>
        </div>
      </div>

      <div className="flex min-h-[38px] items-center gap-2 border-b border-line px-4">
        <span className="w-12 shrink-0 text-[12.5px] text-muted">From</span>
        <select
          aria-label="From account"
          value={accountId}
          onChange={(e) => changeAccount(e.target.value)}
          className="h-7 min-w-0 flex-1 truncate rounded bg-transparent text-[13px] text-fg outline-none hover:bg-hover"
        >
          {accounts?.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name ? `${a.name} <${a.email}>` : a.email}
            </option>
          ))}
        </select>
      </div>
      <RecipientInput
        ref={toRef}
        label="To"
        value={to}
        onChange={markDirty(setTo)}
        trailing={
          <div className="flex shrink-0 gap-1 text-[12px]">
            {!showCc && (
              <button className="rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg" onClick={() => setShowCc(true)}>
                Cc
              </button>
            )}
            {!showBcc && (
              <button className="rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg" onClick={() => setShowBcc(true)}>
                Bcc
              </button>
            )}
          </div>
        }
      />
      {showCc && <RecipientInput ref={ccRef} label="Cc" value={cc} onChange={markDirty(setCc)} />}
      {showBcc && <RecipientInput ref={bccRef} label="Bcc" value={bcc} onChange={markDirty(setBcc)} />}
      <div className="flex min-h-[38px] items-center gap-2 border-b border-line px-4">
        <span className="w-12 shrink-0 text-[12.5px] text-muted">Subject</span>
        <input
          aria-label="Subject"
          value={subject}
          onChange={(e) => {
            setSubject(e.target.value);
            setDirty(true);
          }}
          className="h-7 min-w-0 flex-1 bg-transparent text-[13px] font-medium text-fg outline-none"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="compose-editor px-5 py-4" onClick={() => editor?.commands.focus()}>
          <EditorContent editor={editor} />
        </div>
        {init.quoteHtml && (
          <div className="px-5 pb-5">
            <label className="mb-2 flex items-center gap-2 text-[12px] text-muted">
              <input
                type="checkbox"
                checked={includeQuote}
                onChange={(e) => {
                  setIncludeQuote(e.target.checked);
                  setDirty(true);
                }}
              />
              {init.mode === "forward" ? "Include forwarded message" : "Include original message"}
            </label>
            {includeQuote && (
              <div className="pointer-events-none rounded-lg border border-dashed border-line p-2 opacity-90" data-testid="quote">
                <MessageFrame html={init.quoteHtml} title="Quoted message" />
              </div>
            )}
          </div>
        )}
      </div>

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-t border-line px-4 py-2">
          {attachments.map((a, i) => (
            <span key={`${a.filename}-${i}`} className="inline-flex h-7 items-center gap-1.5 rounded-md bg-sunken pl-2 pr-1 text-[12px]">
              <Paperclip className="size-3 text-muted" />
              <span className="max-w-[180px] truncate">{a.filename}</span>
              {a.dataBase64 && <span className="text-faint">{formatSize(Math.floor((a.dataBase64.length * 3) / 4))}</span>}
              <button
                aria-label={`Remove ${a.filename}`}
                onClick={() => {
                  setAttachments((list) => list.filter((_, j) => j !== i));
                  setDirty(true);
                }}
                className="flex size-5 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {error && <div className="border-t border-danger/30 bg-danger/10 px-4 py-2 text-[12.5px] text-danger">{error}</div>}

      <div className="flex h-12 shrink-0 items-center gap-2 border-t border-line px-3">
        <Button variant="primary" onClick={send} busy={sending} title="Send (⌘↵)" data-testid="send">
          {!sending && <Send className="size-3.5" />}
          Send
        </Button>
        <span className="hidden items-center gap-1 text-[11px] text-faint lg:inline-flex">
          <Kbd>⌘</Kbd>
          <Kbd>↵</Kbd>
        </span>
        <span className="mx-1 h-5 w-px bg-line" />
        <Toolbar editor={editor} />
        <IconButton size="sm" label="Attach files" onClick={addFiles}>
          <Paperclip className="size-3.5" />
        </IconButton>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? []);
            const added = await Promise.all(
              files.map(async (file) => ({
                filename: file.name,
                mimeType: file.type || mimeFor(file.name),
                path: null,
                dataBase64: await fileToBase64(file),
              })),
            );
            setAttachments((a) => [...a, ...added]);
            setDirty(true);
            e.target.value = "";
          }}
        />
        <span className="flex-1" />
        <IconButton label="Discard draft" onClick={discard} className={clsx("hover:text-danger")}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
    </div>
  );
}

/** The composer panel, shown over the reading pane while open. */
export function Composer() {
  const open = useComposer((s) => s.open);
  const init = useComposer((s) => s.init);
  const session = useComposer((s) => s.session);
  if (!open || !init) return null;
  return <ComposerPanel key={session} init={init} />;
}
