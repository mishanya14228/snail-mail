// Building blocks shared by the settings screens: grouped rows, selects, segmented controls
// and an awaitable confirmation dialog.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui";

/** A titled group of settings rows. */
export function SettingsGroup({
  title,
  description,
  action,
  children,
  testId,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <div className="flex items-end justify-between gap-3 px-1">
        <div>
          <h2 className="text-[13px] font-semibold text-fg">{title}</h2>
          {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
        </div>
        {action}
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-elevated">{children}</div>
    </section>
  );
}

/** One setting: label and explanation on the left, its control on the right. */
export function SettingsRow({
  label,
  description,
  children,
  htmlFor,
}: {
  label: string;
  description?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-6 px-4 py-3">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="block text-[13px] text-fg">
          {label}
        </label>
        {description && <div className="mt-0.5 text-[12px] text-muted">{description}</div>}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

const fieldCls =
  "h-8 rounded-md border border-line bg-elevated px-2.5 text-[13px] text-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25";

export function Select({
  value,
  onChange,
  label,
  id,
  className,
  children,
}: {
  value: string | number;
  onChange: (v: string) => void;
  label?: string;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={clsx("relative inline-flex", className)}>
      <select
        id={id}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={clsx(fieldCls, "w-full appearance-none pr-7")}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
    </span>
  );
}

/** A small set of mutually exclusive choices shown side by side. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-hover p-0.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={clsx(
            "h-7 rounded-md px-3 text-[12.5px] font-medium transition-colors",
            o.value === value ? "bg-elevated text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ErrorNote({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div role="alert" data-testid={testId} className="selectable rounded-md bg-danger/10 px-3 py-2 text-[12.5px] text-danger">
      {children}
    </div>
  );
}

export function InfoNote({ tone = "info", children }: { tone?: "info" | "warning"; children: ReactNode }) {
  return (
    <div
      className={clsx(
        "rounded-md px-3 py-2 text-[12.5px]",
        tone === "warning" ? "bg-warning/10 text-warning" : "bg-accent-soft text-fg",
      )}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Confirmation dialog

export interface ConfirmRequest {
  title: string;
  body?: ReactNode;
  confirm: string;
  danger?: boolean;
}

/** `const ok = await confirm({...})`; render the returned node somewhere in the tree. */
export function useConfirm(): [ReactNode, (r: ConfirmRequest) => Promise<boolean>] {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const ask = useCallback((r: ConfirmRequest) => {
    resolver.current?.(false);
    setReq(r);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const finish = useCallback((v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    setReq(null);
  }, []);

  return [req ? <ConfirmDialog req={req} onDone={finish} /> : null, ask];
}

function ConfirmDialog({ req, onDone }: { req: ConfirmRequest; onDone: (v: boolean) => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Destructive dialogs focus Cancel, so a stray Enter does no harm.
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onDone(false);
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
      onMouseDown={(e) => e.target === e.currentTarget && onDone(false)}
    >
      <div
        role="alertdialog"
        aria-modal
        aria-label={req.title}
        className="w-[380px] rounded-xl border border-line bg-elevated p-5 shadow-pop"
      >
        <h2 className="mb-2 text-[15px] font-medium">{req.title}</h2>
        {req.body && <div className="mb-4 space-y-2 text-[13px] text-muted">{req.body}</div>}
        <div className="flex justify-end gap-2">
          <Button ref={cancelRef} variant="ghost" onClick={() => onDone(false)}>
            Cancel
          </Button>
          <Button variant={req.danger ? "danger" : "primary"} onClick={() => onDone(true)}>
            {req.confirm}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** "Synced just now", "Synced 5 min ago", "Synced at 14:02", "Synced Dec 5". */
export function describeLastSync(lastSyncAt: number | null, now = Date.now()): string {
  if (!lastSyncAt) return "Not synced yet";
  const ms = lastSyncAt * 1000;
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return "Synced just now";
  if (diff < 60 * 60_000) return `Synced ${Math.floor(diff / 60_000)} min ago`;
  const d = new Date(ms);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) {
    return `Synced at ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  return `Synced ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}
