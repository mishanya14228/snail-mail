import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Globe, Pencil, Plus, X } from "lucide-react";
import { api } from "@/lib/ipc";
import { useUi } from "@/lib/store";
import { useScopePrompt } from "@/features/calendar/ScopeDialog";
import { usePages, type PinnedPage } from "./store";

/** Pages section of the sidebar: the pinned pages and "Add page". */
export function PagesSidebar() {
  const pages = usePages((s) => s.pages);
  const selectedId = usePages((s) => s.selectedId);
  const [prompt, ask] = useScopePrompt();

  const remove = async (page: PinnedPage) => {
    const ok = await ask({
      title: `Remove “${page.name}”?`,
      body: "It disappears from the sidebar. Sign-ins made inside it are kept.",
      confirm: "Remove",
      plain: true,
      danger: true,
    });
    if (!ok) return;
    usePages.getState().remove(page.id);
    void api.pages.close(page.id);
  };

  return (
    <nav className="px-2 pb-3" aria-label="Pages">
      <div className="mb-0.5 mt-1 px-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-faint">
        Pinned pages
      </div>
      <ul data-testid="pages-list">
        {pages.map((p) => (
          <PageRow key={p.id} page={p} active={p.id === selectedId} onRemove={() => void remove(p)} />
        ))}
      </ul>
      <button
        onClick={() => usePages.getState().setAdding(true)}
        className="mt-0.5 flex h-[30px] w-full items-center gap-2.5 rounded-md pl-[10px] pr-2 text-left text-[13px] text-muted transition-colors hover:bg-hover hover:text-fg"
      >
        <Plus className="size-4" />
        Add page
      </button>
      {pages.length > 0 && (
        <p className="mt-3 px-2.5 text-[11.5px] leading-snug text-faint">
          Pages stay loaded while you use Mail and Calendar, so you come back to where you were.
        </p>
      )}
      {prompt}
    </nav>
  );
}

function PageRow({ page, active, onRemove }: { page: PinnedPage; active: boolean; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const loading = usePages((s) => s.live[page.id]?.loading ?? false);

  const open = () => {
    usePages.getState().select(page.id);
    useUi.getState().setMode("pages");
  };

  if (editing) {
    return (
      <li>
        <RenameField
          name={page.name}
          onDone={(name) => {
            if (name !== null) usePages.getState().rename(page.id, name);
            setEditing(false);
          }}
        />
      </li>
    );
  }

  return (
    <li className="group relative" data-testid="page-row">
      <button
        onClick={open}
        onDoubleClick={() => setEditing(true)}
        aria-current={active ? "page" : undefined}
        title={page.url}
        className={clsx(
          "flex h-[30px] w-full items-center gap-2.5 rounded-md pl-[10px] pr-2 text-left group-hover:pr-14 text-[13px] transition-colors",
          active ? "bg-selected font-medium text-accent" : "text-fg hover:bg-hover",
        )}
      >
        <Globe className={clsx("size-4 shrink-0", active ? "text-accent" : "text-muted", loading && "animate-pulse")} />
        <span className="min-w-0 flex-1 truncate">{page.name}</span>
      </button>
      <div className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center group-hover:flex">
        <button
          aria-label={`Rename ${page.name}`}
          title="Rename"
          onClick={() => setEditing(true)}
          className="flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          aria-label={`Remove ${page.name}`}
          title="Remove"
          onClick={onRemove}
          className="flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </li>
  );
}

function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  return (
    <input
      ref={ref}
      aria-label="Page name"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(value);
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone(null);
        }
      }}
      className="h-[30px] w-full rounded-md border border-accent bg-elevated px-2.5 text-[13px] text-fg outline-none"
    />
  );
}
