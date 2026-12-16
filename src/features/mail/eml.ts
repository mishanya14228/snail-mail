import { api, errorMessage, isTauri } from "@/lib/ipc";
import type { MessageView } from "@/lib/types";
import { useMail } from "./store";

type Named = Pick<MessageView, "date" | "subject" | "from">;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * File name (without .eml) for a saved message: "2026-12-14 Offer letter". With `time` and
 * `sender`, for several messages in one folder: "2026-12-14 09.12 Offer letter — Priya Shah".
 */
export function emlName(m: Named, opts: { time?: boolean; sender?: boolean } = {}): string {
  const d = new Date(m.date * 1000);
  let name = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (opts.time) name += ` ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  name += ` ${m.subject.trim() || "(no subject)"}`;
  if (opts.sender && m.from) name += ` — ${m.from.name || m.from.email}`;
  // The save dialog would read "/" as a folder; ":" shows as "/" in Finder.
  return name
    .replace(/[/:\\\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

function savedToast(message: string, reveal: string | null) {
  useMail.getState().pushToast({
    message,
    action:
      reveal && isTauri ? { label: "Show in Finder", run: () => void api.mail.revealInFinder(reveal) } : undefined,
  });
}

function failed(e: unknown) {
  useMail.getState().pushToast({ message: `Couldn't save: ${errorMessage(e)}`, tone: "error" });
}

/** Asks where to save one message and writes its original source there. */
export async function saveMessageEml(m: MessageView): Promise<void> {
  const fileName = `${emlName(m)}.eml`;
  try {
    let path = fileName;
    if (isTauri) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const picked = await save({ defaultPath: fileName, filters: [{ name: "Email message", extensions: ["eml"] }] });
      if (!picked) return;
      path = picked;
    }
    await api.mail.saveEml(m.id, path);
    savedToast(`Saved “${baseName(path)}”`, isTauri ? path : null);
  } catch (e) {
    failed(e);
  }
}

/** Saves every message of a conversation (drafts aside): one file, or a folder of files. */
export async function saveConversationEml(messages: MessageView[]): Promise<void> {
  const list = messages.filter((m) => !m.draft);
  if (list.length === 0) return;
  if (list.length === 1) return saveMessageEml(list[0]);
  try {
    let dir = "Downloads";
    if (isTauri) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, title: `Choose a folder for ${list.length} messages` });
      if (typeof picked !== "string") return;
      dir = picked;
    }
    const items = list.map((m) => ({ messageId: m.id, name: emlName(m, { time: true, sender: true }) }));
    const written = await api.mail.saveEmls(items, dir);
    savedToast(`Saved ${written.length} messages to “${baseName(dir)}”`, written[0] ?? null);
  } catch (e) {
    failed(e);
  }
}
