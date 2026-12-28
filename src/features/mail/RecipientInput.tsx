import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import clsx from "clsx";
import { X } from "lucide-react";
import { Avatar } from "@/components/ui";
import { api } from "@/lib/ipc";
import type { Address, AddressSuggestion } from "@/lib/types";
import { dedupeAddresses, formatAddress, isValidEmail, parseAddressList } from "./address";

/** "2 days ago", "Last month": how long since the newest message with someone. */
export function agoText(ts: number, now = Date.now() / 1000): string {
  const days = Math.floor((now - ts) / 86_400);
  if (days < 1) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 14) return "Last week";
  if (days < 31) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 62) return "Last month";
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return days < 730 ? "Last year" : `${Math.floor(days / 365)} years ago`;
}

/** The typed text in bold where it starts the name, one of its words, or the address. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  const at = lower.startsWith(q) ? 0 : lower.indexOf(` ${q}`) + 1;
  if (!q || at < 0 || (at === 0 && !lower.startsWith(q))) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <b className="font-semibold text-fg">{text.slice(at, at + q.length)}</b>
      {text.slice(at + q.length)}
    </>
  );
}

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
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const listId = `${label.toLowerCase()}-suggestions`;

  useEffect(() => {
    const q = text.trim();
    if (!q || /[,;]/.test(q)) {
      setSuggestions([]);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      api.mail
        .suggestAddresses(q, 6 + value.length)
        .then((list) => {
          if (!live) return;
          const taken = new Set(value.map((a) => a.email.toLowerCase()));
          setSuggestions(list.filter((s) => !taken.has(s.email.toLowerCase())).slice(0, 6));
          setActive(0);
        })
        .catch(() => live && setSuggestions([]));
    }, 60);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [text, value]);

  const open = focused && !dismissed && suggestions.length > 0 && text.trim() !== "";

  const pick = (s: AddressSuggestion) => {
    onChange(dedupeAddresses([...value, { name: s.name, email: s.email }]));
    setText("");
    setSuggestions([]);
  };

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
      className="relative flex min-h-[38px] items-center gap-2 border-b border-line px-4"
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
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          onFocus={() => setFocused(true)}
          onChange={(e) => {
            setDismissed(false);
            const v = e.target.value;
            // Pasting a list commits it at once.
            if (/[,;\n]/.test(v) && parseAddressList(v).length > 1) {
              onChange(dedupeAddresses([...value, ...parseAddressList(v)]));
              setText("");
            } else setText(v);
          }}
          onKeyDown={(e) => {
            if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((i) => (i + step + suggestions.length) % suggestions.length);
              return;
            }
            if (open && (e.key === "Enter" || e.key === "Tab") && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              e.stopPropagation();
              pick(suggestions[active]);
              return;
            }
            if (open && e.key === "Escape") {
              // Close the list, not the composer.
              e.preventDefault();
              e.stopPropagation();
              setDismissed(true);
              return;
            }
            if ((e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && text.trim())) && !e.metaKey) {
              if (text.trim()) {
                e.preventDefault();
                commit();
              }
            } else if (e.key === "Backspace" && !text && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => {
            setFocused(false);
            commit();
          }}
          className="h-6 min-w-[120px] flex-1 bg-transparent text-[13px] text-fg outline-none"
        />
      </div>
      {trailing}
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Suggested addresses"
          data-testid="address-suggestions"
          className="absolute left-[68px] top-full z-30 mt-1 w-[380px] max-w-[calc(100%-84px)] rounded-[10px] border border-line-strong bg-elevated p-1 shadow-pop"
        >
          {suggestions.map((s, i) => (
            <div
              key={s.email}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // Keep focus in the field, so the pick lands in it and blur does not commit the text.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
              onMouseEnter={() => setActive(i)}
              className={clsx(
                "flex cursor-default items-center gap-2.5 rounded-[7px] px-2 py-1.5",
                i === active && "bg-accent-soft",
              )}
            >
              <Avatar name={s.name} email={s.email} size={28} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] text-fg">
                  <Highlight text={s.name ?? s.email} query={text} />
                </span>
                {s.name && (
                  <span className="truncate text-[12px] text-muted">
                    <Highlight text={s.email} query={text} />
                  </span>
                )}
              </span>
              <span className="shrink-0 text-[11.5px] text-muted">{s.sent ? agoText(s.lastDate) : "Wrote to you"}</span>
            </div>
          ))}
          <div className="mt-0.5 flex gap-3 border-t border-line px-2 pb-1 pt-1.5 text-[11.5px] text-muted">
            <span>↑ ↓ choose</span>
            <span>↵ or Tab add</span>
            <span>Esc keep typing</span>
          </div>
        </div>
      )}
    </div>
  );
});
