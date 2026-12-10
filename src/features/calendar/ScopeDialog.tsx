import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import type { EditScope } from "@/lib/types";
import { Button } from "@/components/ui";

export interface Ask {
  title: string;
  confirm: string;
  /** Only the plain "are you sure" form, without the This / All choice. */
  plain?: boolean;
  body?: string;
  danger?: boolean;
}

export type AskFn = (a: Ask) => Promise<EditScope | null>;

/**
 * "Edit recurring event: This event / All events" and plain confirmations, as an awaitable
 * prompt: `const scope = await ask({...})` resolves to the choice, or null when cancelled.
 */
export function useScopePrompt(): [React.ReactNode, (a: Ask) => Promise<EditScope | null>] {
  const [ask, setAsk] = useState<Ask | null>(null);
  const resolver = useRef<((v: EditScope | null) => void) | null>(null);

  const open = useCallback((a: Ask) => {
    resolver.current?.(null);
    setAsk(a);
    return new Promise<EditScope | null>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const finish = (v: EditScope | null) => {
    resolver.current?.(v);
    resolver.current = null;
    setAsk(null);
  };

  const node = ask ? <ScopeDialog ask={ask} onDone={finish} /> : null;
  return [node, open];
}

function ScopeDialog({ ask, onDone }: { ask: Ask; onDone: (v: EditScope | null) => void }) {
  const [scope, setScope] = useState<EditScope>("this");
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onDone(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onDone]);

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/25"
      data-floating-layer
      data-modal-layer
      data-hotkeys-blocked
      onMouseDown={(e) => e.target === e.currentTarget && onDone(null)}
    >
      <div role="alertdialog" aria-label={ask.title} className="w-[340px] rounded-xl border border-line bg-elevated p-5 shadow-pop">
        <h2 className="mb-3 text-[15px] font-medium">{ask.title}</h2>
        {ask.body && <p className="mb-3 text-[13px] text-muted">{ask.body}</p>}
        {!ask.plain && (
          <div className="mb-4 space-y-2" role="radiogroup">
            {(
              [
                ["this", "This event"],
                ["all", "All events"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex cursor-default items-center gap-2.5 text-[13px]">
                <span
                  role="radio"
                  aria-checked={scope === value}
                  tabIndex={0}
                  onClick={() => setScope(value)}
                  onKeyDown={(e) => e.key === " " && setScope(value)}
                  className={clsx(
                    "flex size-[16px] items-center justify-center rounded-full border-2",
                    scope === value ? "border-accent" : "border-line-strong",
                  )}
                >
                  {scope === value && <span className="size-[8px] rounded-full bg-accent" />}
                </span>
                <span onClick={() => setScope(value)}>{label}</span>
              </label>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onDone(null)}>
            Cancel
          </Button>
          <Button ref={okRef} variant={ask.danger ? "danger" : "primary"} onClick={() => onDone(scope)}>
            {ask.confirm}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
