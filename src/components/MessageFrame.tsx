import { useEffect, useRef, useState } from "react";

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
 */
export function MessageFrame({ html, title = "Message" }: { html: string; title?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let timer: number | undefined;
    let ticks = 0;

    const measure = () => {
      const doc = frame.contentDocument;
      if (!doc?.documentElement) return;
      const h = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0);
      if (h > 0) setHeight((prev) => (Math.abs(prev - h) > 1 ? h : prev));
    };

    // Images and fonts change the height after load; keep measuring for a while.
    const onLoad = () => {
      measure();
      ticks = 0;
      window.clearInterval(timer);
      timer = window.setInterval(() => {
        measure();
        if (++ticks > 40) window.clearInterval(timer);
      }, 250);
    };

    frame.addEventListener("load", onLoad);
    return () => {
      frame.removeEventListener("load", onLoad);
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
