import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";

export interface PopoverAnchor {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * A floating panel placed beside an anchor rectangle (to the right if it fits, else left; or
 * below/above with `side="vertical"`), kept inside the window. Closes on Escape and on a click
 * outside. With no anchor it is centered.
 */
export function Popover({
  anchor,
  onClose,
  children,
  width = 400,
  side = "horizontal",
  className,
  label,
  closeOnOutside = true,
}: {
  anchor: PopoverAnchor | null;
  /** "outside": a click outside the panel; "escape": the Escape key. */
  onClose: (reason: "outside" | "escape") => void;
  children: ReactNode;
  width?: number;
  side?: "horizontal" | "vertical";
  className?: string;
  label?: string;
  closeOnOutside?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const h = el.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;
      const gap = 8;
      let top: number;
      let left: number;
      if (!anchor) {
        top = (vh - h) / 2;
        left = (vw - width) / 2;
      } else if (side === "horizontal") {
        const right = anchor.left + anchor.width + gap;
        left = right + width <= vw - margin ? right : anchor.left - gap - width;
        if (left < margin) left = Math.min(vw - width - margin, Math.max(margin, anchor.left + anchor.width / 2 - width / 2));
        top = anchor.top + Math.min(anchor.height, 40) / 2 - 40;
      } else {
        left = anchor.left + anchor.width / 2 - width / 2;
        const below = anchor.top + anchor.height + gap;
        top = below + h <= vh - margin ? below : anchor.top - gap - h;
      }
      top = Math.max(margin, Math.min(vh - h - margin, top));
      left = Math.max(margin, Math.min(vw - width - margin, left));
      setPos({ top, left });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, width, side]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // A menu or dialog opened from inside this popover closes first.
        const active = document.activeElement;
        if (active && !ref.current?.contains(active) && active.closest("[data-floating-layer]")) return;
        if (document.querySelector("[data-modal-layer]")) return;
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current("escape");
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!closeOnOutside) return;
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      // Clicks inside other floating layers (menus, nested dialogs) don't close this one.
      if ((target as Element).closest?.("[data-floating-layer]")) return;
      onCloseRef.current("outside");
    };
    window.addEventListener("keydown", onKey, true);
    // Defer so the click that opened the popover does not close it.
    const t = window.setTimeout(() => window.addEventListener("mousedown", onDown), 0);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown);
      window.clearTimeout(t);
    };
  }, [closeOnOutside]);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      data-floating-layer
      style={{ width, top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? "visible" : "hidden" }}
      className={clsx(
        "fixed z-50 rounded-xl border border-line bg-elevated text-fg shadow-pop",
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}
