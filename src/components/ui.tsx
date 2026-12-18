import clsx from "clsx";
import { forwardRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { useSenderLogo } from "@/lib/queries";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize; busy?: boolean }
>(function Button({ variant = "secondary", size = "md", busy, className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      disabled={disabled || busy}
      className={clsx(
        "inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors",
        "disabled:opacity-50 disabled:pointer-events-none",
        size === "sm" ? "h-7 px-2.5 text-[12px]" : "h-8 px-3.5 text-[13px]",
        variant === "primary" && "bg-accent text-accent-fg hover:brightness-110 active:brightness-95",
        variant === "secondary" && "bg-elevated border border-line text-fg hover:bg-hover shadow-[0_1px_0_rgba(0,0,0,0.03)]",
        variant === "ghost" && "text-fg hover:bg-hover",
        variant === "danger" && "bg-danger text-white hover:brightness-110",
        className,
      )}
      {...rest}
    >
      {busy && <Spinner className="size-3.5" />}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; size?: "sm" | "md" }
>(function IconButton({ label, active, size = "md", className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      aria-label={label}
      title={label}
      className={clsx(
        "inline-flex items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg",
        "disabled:opacity-40 disabled:pointer-events-none",
        size === "sm" ? "size-7" : "size-8",
        active && "bg-selected text-accent",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={clsx("animate-spin", className ?? "size-4")} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[18px] h-[18px] items-center justify-center rounded border border-line bg-sunken px-1 text-[10.5px] font-medium text-muted">
      {children}
    </kbd>
  );
}

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput(
  { className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      className={clsx(
        "h-8 w-full rounded-md border border-line bg-elevated px-2.5 text-[13px] text-fg placeholder:text-faint",
        "focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25",
        className,
      )}
      {...rest}
    />
  );
});

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] text-faint">{hint}</span>}
    </label>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors disabled:opacity-50",
        checked ? "bg-accent" : "bg-line-strong",
      )}
    >
      <span
        className={clsx(
          "inline-block size-3.5 rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-[15px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

/** A colored checkbox, like Google Calendar's calendar list. */
export function ColorCheck({
  checked,
  color,
  onChange,
  label,
}: {
  checked: boolean;
  color: string;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="inline-flex size-[16px] shrink-0 items-center justify-center rounded-[4px] border-2 transition-colors"
      style={{ borderColor: color, backgroundColor: checked ? color : "transparent" }}
    >
      {checked && (
        <svg viewBox="0 0 12 12" className="size-[10px]" fill="none" aria-hidden>
          <path d="M2.5 6.2 5 8.6 9.6 3.6" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}

const AVATAR_COLORS = ["#e8710a", "#1a73e8", "#188038", "#a142f4", "#d93025", "#12b5cb", "#e52592", "#9334e6", "#f29900", "#4285f4"];

export function colorFor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initials(name: string | null | undefined, email: string): string {
  const source = (name && name.trim()) || email.split("@")[0];
  const parts = source.replace(/["'()]/g, "").split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * The sender's logo when Snail has one for their domain, otherwise initials. `framed`: the
 * caller draws a ring around it, so the logo needs no edge of its own.
 */
export function Avatar({
  name,
  email,
  size = 32,
  framed = false,
}: {
  name: string | null | undefined;
  email: string;
  size?: number;
  framed?: boolean;
}) {
  const logo = useSenderLogo(email);
  const [broken, setBroken] = useState<string | null>(null);
  if (logo && broken !== logo.dataUrl) {
    return (
      <span
        className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-white"
        style={{ width: size, height: size }}
        aria-hidden
        data-testid="avatar-logo"
      >
        <img
          src={logo.dataUrl}
          alt=""
          draggable={false}
          onError={() => setBroken(logo.dataUrl)}
          className={logo.fullBleed ? "size-full object-cover" : "object-contain"}
          style={logo.fullBleed ? undefined : { width: size * 0.62, height: size * 0.62 }}
        />
        {/* A white logo on a white list still needs an edge. */}
        {!framed && (
          <span className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.09)]" />
        )}
      </span>
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, backgroundColor: colorFor(email.toLowerCase()), fontSize: size * 0.38 }}
      aria-hidden
    >
      {initials(name, email)}
    </span>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      {icon && <div className="mb-1 text-faint">{icon}</div>}
      <div className="text-[14px] font-medium text-fg">{title}</div>
      {children && <div className="max-w-sm text-[12.5px] text-muted">{children}</div>}
    </div>
  );
}

/** Top strip of a pane that doubles as the window drag area under the overlay title bar. */
export function DragBar({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <div data-tauri-drag-region className={clsx("flex h-[52px] shrink-0 items-center", className)}>
      {children}
    </div>
  );
}
