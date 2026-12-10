import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import clsx from "clsx";
import { X } from "lucide-react";
import type { Address } from "@/lib/types";
import { dedupeAddresses, formatAddress, isValidEmail, parseAddressList } from "./address";

export interface RecipientInputHandle {
  /** Turns any typed-but-uncommitted text into chips and returns the full list. */
  commit: () => Address[];
  focus: () => void;
}

export const RecipientInput = forwardRef<
  RecipientInputHandle,
  {
    label: string;
    value: Address[];
    onChange: (v: Address[]) => void;
    autoFocus?: boolean;
    trailing?: React.ReactNode;
  }
>(function RecipientInput({ label, value, onChange, autoFocus, trailing }, ref) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const commit = (): Address[] => {
    const parsed = parseAddressList(text);
    if (parsed.length === 0) return value;
    const next = dedupeAddresses([...value, ...parsed]);
    onChange(next);
    setText("");
    return next;
  };

  useImperativeHandle(ref, () => ({ commit, focus: () => inputRef.current?.focus() }));

  return (
    <div
      className="flex min-h-[38px] items-center gap-2 border-b border-line px-4"
      onClick={() => inputRef.current?.focus()}
    >
      <span className="w-12 shrink-0 text-[12.5px] text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1.5">
        {value.map((a, i) => {
          const valid = isValidEmail(a.email);
          return (
            <span
              key={`${a.email}-${i}`}
              title={formatAddress(a)}
              className={clsx(
                "inline-flex h-6 max-w-[240px] items-center gap-1 rounded-full pl-2.5 pr-1 text-[12.5px]",
                valid ? "bg-accent-soft text-fg" : "bg-danger/15 text-danger",
              )}
            >
              <span className="truncate">{a.name || a.email}</span>
              <button
                type="button"
                aria-label={`Remove ${a.email}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(value.filter((_, j) => j !== i));
                }}
                className="flex size-4 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          aria-label={label}
          autoFocus={autoFocus}
          value={text}
          onChange={(e) => {
            const v = e.target.value;
            // Pasting a list commits it at once.
            if (/[,;\n]/.test(v) && parseAddressList(v).length > 1) {
              onChange(dedupeAddresses([...value, ...parseAddressList(v)]));
              setText("");
            } else setText(v);
          }}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && text.trim())) && !e.metaKey) {
              if (text.trim()) {
                e.preventDefault();
                commit();
              }
            } else if (e.key === "Backspace" && !text && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => commit()}
          className="h-6 min-w-[120px] flex-1 bg-transparent text-[13px] text-fg outline-none"
        />
      </div>
      {trailing}
    </div>
  );
});
