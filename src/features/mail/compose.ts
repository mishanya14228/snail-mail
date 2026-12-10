import { create } from "zustand";
import { api, errorMessage } from "@/lib/ipc";
import { useUi } from "@/lib/store";
import type { Address, OutgoingAttachment, OutgoingMessage } from "@/lib/types";
import { parseMailto } from "./mailto";
import type { ReplyMode } from "./reply";
import { useMail } from "./store";

export type ComposerMode = "new" | ReplyMode;

/** Everything the composer starts from. */
export interface ComposerInit {
  mode: ComposerMode;
  draftId: string | null;
  accountId: string | null;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  /** Initial editor HTML (without signature). */
  html: string;
  quoteHtml: string;
  includeQuote: boolean;
  replyToMessage: number | null;
  forwardOf: number | null;
  attachments: OutgoingAttachment[];
}

interface ComposerState {
  open: boolean;
  /** Changes on every open so the composer remounts with fresh state. */
  session: number;
  init: ComposerInit | null;
  show: (init: ComposerInit) => void;
  close: () => void;
}

export const useComposer = create<ComposerState>((set) => ({
  open: false,
  session: 0,
  init: null,
  show: (init) => set((s) => ({ open: true, init, session: s.session + 1 })),
  close: () => set({ open: false, init: null }),
}));

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function textToHtml(text: string): string {
  if (!text) return "";
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * Opens the composer, switching to Mail if needed. `seed` may prefill any field of an
 * outgoing message; `quoteHtml` shows a read-only quoted original under the editor.
 */
export function openComposer(seed: Partial<OutgoingMessage> & { quoteHtml?: string; mode?: ComposerMode; draftId?: string } = {}) {
  const ui = useUi.getState();
  if (ui.mode !== "mail") ui.setMode("mail");
  const mode: ComposerMode = seed.mode ?? (seed.forwardOf ? "forward" : seed.replyToMessage ? "reply" : "new");
  useComposer.getState().show({
    mode,
    draftId: seed.draftId ?? null,
    accountId: seed.accountId ?? null,
    to: seed.to ?? [],
    cc: seed.cc ?? [],
    bcc: seed.bcc ?? [],
    subject: seed.subject ?? "",
    html: seed.html ?? (seed.text ? textToHtml(seed.text) : ""),
    quoteHtml: seed.quoteHtml ?? "",
    includeQuote: seed.includeQuote ?? true,
    replyToMessage: seed.replyToMessage ?? null,
    forwardOf: seed.forwardOf ?? null,
    attachments: seed.attachments ?? [],
  });
}

/** Reply / reply all / forward to a message, prefilled by the backend. */
export async function openReply(messageId: number, mode: ReplyMode) {
  try {
    const seed = await api.mail.composeSeed(messageId, mode);
    openComposer({
      mode,
      accountId: seed.accountId,
      to: seed.to,
      cc: seed.cc,
      subject: seed.subject,
      quoteHtml: seed.quoteHtml,
      replyToMessage: seed.replyToMessage,
      forwardOf: seed.forwardOf,
      includeQuote: true,
    });
  } catch (e) {
    useMail.getState().pushToast({ message: errorMessage(e), tone: "error" });
  }
}

/** Opens the composer for a `mailto:` link. */
export function openMailto(url: string) {
  const s = parseMailto(url);
  openComposer({ to: s.to, cc: s.cc, bcc: s.bcc, subject: s.subject, text: s.body });
}

/** Reopens a saved local draft. */
export function openDraft(draft: { id: string; message: OutgoingMessage }) {
  const m = draft.message;
  openComposer({ ...m, draftId: draft.id, html: m.html });
}
