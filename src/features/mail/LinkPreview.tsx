// The real address of the link under the pointer in an email, at the bottom-left of the
// reading pane, like a browser's status bar.

import { create } from "zustand";
import { AlertTriangle, Globe, Mail } from "lucide-react";
import type { HoveredLink } from "@/components/MessageFrame";
import { describeLink } from "@/lib/links";

export const useHoveredLink = create<{ link: HoveredLink | null; set: (l: HoveredLink | null) => void }>((set) => ({
  link: null,
  set: (link) => set({ link }),
}));

const pill =
  "pointer-events-none absolute bottom-3 left-3 z-20 flex max-w-[min(640px,calc(100%-24px))] items-center gap-2 rounded-[7px] border px-2.5 py-1.5 text-[12px] leading-[1.35] shadow-[0_4px_14px_rgba(15,23,42,0.10),0_1px_3px_rgba(15,23,42,0.06)]";

export function LinkPreview() {
  const link = useHoveredLink((s) => s.link);
  const info = link ? describeLink(link.href, link.text) : null;
  if (!info) return null;

  if ((info.kind === "web" || info.kind === "mail") && info.warn) {
    const target = info.kind === "web" ? info.host : info.address;
    const full = info.kind === "web" ? info.full : `mailto:${info.address}`;
    return (
      <div
        role="status"
        className={`${pill} border-warning/40 bg-[#fff4e5] text-[#6e3c00] dark:bg-[#3a2a12] dark:text-[#fdd663]`}
        data-testid="link-preview"
        data-warn
      >
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0">
          <span className="block">
            Opens <span className="font-semibold">{target}</span>, not the address shown
          </span>
          <span className="block truncate opacity-85">{full}</span>
        </span>
      </div>
    );
  }

  return (
    <div role="status" className={`${pill} border-line-strong bg-elevated`} data-testid="link-preview">
      {info.kind === "mail" ? (
        <>
          <Mail className="size-3.5 shrink-0 text-muted" aria-hidden />
          <span className="truncate">
            <span className="text-muted">Email </span>
            <span className="font-semibold text-fg">{info.address}</span>
          </span>
        </>
      ) : info.kind === "web" ? (
        <>
          <Globe className="size-3.5 shrink-0 text-muted" aria-hidden />
          <span className="truncate">
            <span className="text-muted">{info.scheme}</span>
            <span className="font-semibold text-fg">{info.host}</span>
            <span className="text-muted">{info.rest}</span>
          </span>
        </>
      ) : (
        <span className="truncate text-fg">{info.full}</span>
      )}
    </div>
  );
}
