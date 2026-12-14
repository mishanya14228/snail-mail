import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowLeft, ExternalLink, Globe, RotateCw } from "lucide-react";
import { api, isTauri, type PageBounds } from "@/lib/ipc";
import { useUi } from "@/lib/store";
import { Button, DragBar, EmptyState, IconButton } from "@/components/ui";
import { hostOf, usePages, type PinnedPage } from "./store";

// Page webviews are native views above the app's own page, so the order of show and hide
// matters: run them one after another, never concurrently.
let queue: Promise<unknown> = Promise.resolve();
function enqueue(task: () => Promise<unknown>) {
  queue = queue.then(task, task).catch(() => undefined);
}

/**
 * True while a dialog, menu or popover is open. A page webview would cover it, so the page
 * steps aside until it closes.
 */
function useOverlayOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const selector = '[data-floating-layer], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
    const check = () => setOpen(!!document.querySelector(selector));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return open;
}

export function PagesView() {
  const pages = usePages((s) => s.pages);
  const selectedId = usePages((s) => s.selectedId);
  const page = pages.find((p) => p.id === selectedId) ?? null;

  // Leaving the section hides whichever page was showing.
  useEffect(() => () => enqueue(() => api.pages.hideAll()), []);

  if (!page) {
    return (
      <div className="flex min-w-0 flex-1 flex-col" data-testid="pages-view">
        <DragBar className="border-b border-line" />
        <EmptyState icon={<Globe className="size-8" />} title="Pin a web page">
          <p className="mb-4">
            Keep a page you check often next to your mail, such as a Claude artifact or a dashboard. It stays signed in
            and loaded in the background.
          </p>
          <Button variant="primary" onClick={() => usePages.getState().setAdding(true)}>
            Add page
          </Button>
        </EmptyState>
      </div>
    );
  }
  return <PageFrame key={page.id} page={page} />;
}

function PageFrame({ page }: { page: PinnedPage }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const live = usePages((s) => s.live[page.id]);
  const overlay = useOverlayOpen();
  const paletteOpen = useUi((s) => s.commandOpen);
  const covered = overlay || paletteOpen;

  useEffect(() => {
    const el = hostRef.current;
    if (!isTauri || !el) return;
    if (covered) {
      enqueue(() => api.pages.hideAll());
      return;
    }
    let frame = 0;
    const place = () => {
      const r = el.getBoundingClientRect();
      const bounds: PageBounds = { x: r.left, y: r.top, width: r.width, height: r.height };
      enqueue(() => api.pages.show(page.id, page.url, bounds));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    place();
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [page.id, page.url, covered]);

  const loading = live?.loading ?? false;
  const shownUrl = live?.url ?? page.url;

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="pages-view">
      <DragBar className="gap-1 border-b border-line pl-3 pr-3">
        <IconButton label="Back" onClick={() => enqueue(() => api.pages.back(page.id))}>
          <ArrowLeft className="size-4" />
        </IconButton>
        <IconButton label="Reload" onClick={() => enqueue(() => api.pages.reload(page.id))}>
          <RotateCw className={clsx("size-4", loading && "animate-spin")} />
        </IconButton>
        <div className="ml-2 flex min-w-0 items-baseline gap-2" data-tauri-drag-region>
          <h1 className="truncate text-[14px] font-medium text-fg" data-testid="page-title">
            {page.name}
          </h1>
          <span className="truncate text-[12px] text-faint" title={shownUrl}>
            {hostOf(shownUrl)}
          </span>
        </div>
        <div className="flex-1 self-stretch" data-tauri-drag-region />
        <Button variant="ghost" size="sm" onClick={() => enqueue(() => api.pages.openInBrowser(page.id, page.url))}>
          <ExternalLink className="size-3.5" />
          Open in browser
        </Button>
      </DragBar>
      <div ref={hostRef} className="relative min-h-0 flex-1 bg-bg" data-testid="page-host">
        {!isTauri && (
          <EmptyState icon={<Globe className="size-8" />} title={page.name}>
            {page.url}
            <br />
            Pages open inside the Snail app; the browser preview shows this placeholder.
          </EmptyState>
        )}
      </div>
    </div>
  );
}
