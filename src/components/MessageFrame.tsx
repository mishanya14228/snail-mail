import { useEffect, useRef, useState } from "react";

export interface HoveredLink {
  href: string;
  text: string;
}

/**
 * Renders an email's HTML in a sandboxed iframe.
 *
 * - No `allow-scripts`: nothing in the email can run code or reach the app's IPC.
 * - `allow-same-origin` only so this component can read the document height and size the
 *   frame to its content; the frame still cannot run scripts.
 * - The document carries its own Content-Security-Policy (added by the core) that blocks
 *   remote loads unless the user allowed images for this message.
 * - Link clicks navigate the frame; the Rust navigation guard cancels them and opens the
 *   link in the system browser instead (WebKit does not deliver click events from a
 *   script-less sandboxed frame to the parent page). The app CSP's `frame-src` must list
 *   https:, http: and mailto:, or WebKit drops the navigation before the guard sees it.
 * - For the same reason hovering a link raises no event the page can hear. `onLinkHover`
 *   instead reads which link is under the pointer (`a:hover`, set by the engine without
 *   scripts) or has keyboard focus (`:focus-visible`), polling only while the pointer or
 *   focus is in the frame.
 */
export function MessageFrame({
  html,
  title = "Message",
  onLinkHover,
}: {
  html: string;
  title?: string;
  /** The link under the pointer or focused in the frame, or null when there is none. */
  onLinkHover?: (link: HoveredLink | null) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const onHover = useRef(onLinkHover);
  onHover.current = onLinkHover;
  const tracking = !!onLinkHover;

  useEffect(() => {
    const frame = ref.current;
    if (!frame || !tracking) return;
    let timer = 0;
    let last: Element | null = null;
    const report = (a: HTMLAnchorElement | null) => {
      if (a === last) return;
      last = a;
      const href = a?.getAttribute("href")?.trim();
      onHover.current?.(a && href ? { href, text: a.textContent ?? "" } : null);
    };
    const check = () => {
      const doc = frame.contentDocument;
      if (!doc || doc.URL !== "about:srcdoc") return report(null);
      const hovered = doc.querySelectorAll("a[href]:hover");
      // Keyboard focus only: a clicked link keeps focus, and its preview should not linger.
      const focused = doc.querySelector("a[href]:focus-visible");
      report(((hovered[hovered.length - 1] ?? focused) as HTMLAnchorElement | null) ?? null);
    };
    const start = () => {
      if (!timer) timer = window.setInterval(check, 80);
      check();
    };
    const stop = () => {
      // Focus can stay inside after the pointer leaves (and the other way around).
      if (frame.matches(":hover") || document.activeElement === frame) return;
      window.clearInterval(timer);
      timer = 0;
      report(null);
    };
    frame.addEventListener("mouseenter", start);
    frame.addEventListener("mouseleave", stop);
    frame.addEventListener("focus", start);
    frame.addEventListener("blur", stop);
    return () => {
      frame.removeEventListener("mouseenter", start);
      frame.removeEventListener("mouseleave", stop);
      frame.removeEventListener("focus", start);
      frame.removeEventListener("blur", stop);
      window.clearInterval(timer);
      if (last) onHover.current?.(null);
    };
  }, [tracking, html]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const measure = () => {
      const doc = frame.contentDocument;
      // Skip the empty about:blank the frame starts with.
      if (!doc?.body || doc.URL !== "about:srcdoc") return;
      const h = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight);
      if (h > 0) setHeight((prev) => (Math.abs(prev - h) > 1 ? h : prev));
    };

    // `load` waits for every remote image, which can take seconds, so the height is measured
    // while the document loads as well, and for a while after, as images and fonts settle.
    let afterLoad = 0;
    const started = Date.now();
    const timer = window.setInterval(() => {
      measure();
      const complete = frame.contentDocument?.URL === "about:srcdoc" && frame.contentDocument.readyState === "complete";
      if ((complete && ++afterLoad > 50) || Date.now() - started > 60_000) window.clearInterval(timer);
    }, 100);
    measure();

    frame.addEventListener("load", measure);
    return () => {
      frame.removeEventListener("load", measure);
      window.clearInterval(timer);
    };
  }, [html]);

  return (
    <iframe
      ref={ref}
      title={title}
      sandbox="allow-same-origin"
      srcDoc={html}
      style={{ height }}
      className="block w-full border-0 bg-white rounded-md"
    />
  );
}
