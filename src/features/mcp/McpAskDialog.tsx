// The prompt for MCP tools set to "Ask": an app waits until the user allows or declines the call.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plug } from "lucide-react";
import { api, isTauri } from "@/lib/ipc";
import type { McpAsk, McpDecision } from "@/lib/types";
import { Button } from "@/components/ui";

export const MCP_ASK_EVENT = "snail://mcp-ask";
export const MCP_ASK_DONE_EVENT = "snail://mcp-ask-done";

/** Keeps the list of waiting requests current: pushed by the backend, polled in the browser preview. */
function useAsks() {
  const qc = useQueryClient();
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const refresh = () => qc.invalidateQueries({ queryKey: ["mcpAsks"] });
      const subs = await Promise.all([listen(MCP_ASK_EVENT, refresh), listen(MCP_ASK_DONE_EVENT, refresh)]);
      if (disposed) subs.forEach((u) => u());
      else unlisten.push(...subs);
    })();
    return () => {
      disposed = true;
      unlisten.forEach((u) => u());
    };
  }, [qc]);
  return useQuery({ queryKey: ["mcpAsks"], queryFn: api.mcp.asks, refetchInterval: isTauri ? false : 1000 });
}

export function McpAskDialog() {
  const { data: asks = [] } = useAsks();
  const ask = asks[0];
  return ask ? <AskDialog key={ask.id} ask={ask} more={asks.length - 1} /> : null;
}

function AskDialog({ ask, more }: { ask: McpAsk; more: number }) {
  const qc = useQueryClient();
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState(false);
  const denyRef = useRef<HTMLButtonElement>(null);

  const answer = async (decision: McpDecision) => {
    setBusy(true);
    try {
      await api.mcp.answer(ask.id, decision);
    } finally {
      qc.setQueryData<McpAsk[]>(["mcpAsks"], (list) => (list ?? []).filter((a) => a.id !== ask.id));
      qc.invalidateQueries({ queryKey: ["mcpAsks"] });
      if (decision === "always") qc.invalidateQueries({ queryKey: ["mcpSettings"] });
      qc.invalidateQueries({ queryKey: ["mcpActivity"] });
    }
  };

  useEffect(() => {
    // Focus starts on Deny, so a stray Return does not allow anything.
    denyRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        void answer("deny");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/25"
      data-floating-layer
      data-modal-layer
      data-hotkeys-blocked
    >
      <div
        role="alertdialog"
        aria-modal
        aria-labelledby="mcp-ask-title"
        className="flex w-[440px] flex-col gap-3.5 rounded-xl border border-line bg-elevated p-5 shadow-pop"
        data-testid="mcp-ask"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
            <Plug className="size-[17px]" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 id="mcp-ask-title" className="text-[14px] font-semibold">
              {ask.title}
            </h2>
            <div className="mt-px truncate text-[12px] text-muted">
              Tool: {ask.toolName}
              {ask.account ? ` · ${ask.account}` : ""}
            </div>
          </div>
        </div>

        {(ask.fields.length > 0 || ask.preview) && (
          <div className="overflow-hidden rounded-lg border border-line">
            {ask.fields.length > 0 && (
              <div
                className={`grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 bg-sunken px-3 py-2.5 text-[12px] ${ask.preview ? "border-b border-line" : ""}`}
              >
                {ask.fields.map((f) => (
                  <div key={f.label} className="contents">
                    <span className="text-muted">{f.label}</span>
                    <span className="selectable whitespace-pre-line break-words">{f.value}</span>
                  </div>
                ))}
              </div>
            )}
            {ask.preview && (
              <div className="selectable max-h-48 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 text-[12px] leading-normal text-fg/85">
                {ask.preview}
              </div>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 text-[12px] text-fg/80">
          <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="m-0" />
          Don’t ask again: set “{ask.toolName}” to Allow
        </label>

        <div className="flex items-center justify-between gap-3">
          <span className="text-[11.5px] text-muted">
            {more > 0 ? `${more} more waiting · ` : ""}Declined after 2 minutes without an answer.
          </span>
          <div className="flex shrink-0 gap-2">
            <Button ref={denyRef} disabled={busy} onClick={() => answer("deny")}>
              Deny
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => answer(always ? "always" : "allow")}>
              Allow
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
