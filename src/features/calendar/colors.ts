import type { CalendarInfo, EventInstance } from "@/lib/types";

/** Google Calendar's event colors (ids 1–11), used when the backend list is not loaded yet. */
export const GOOGLE_EVENT_COLORS: { id: string; name: string; background: string }[] = [
  { id: "1", name: "Lavender", background: "#7986cb" },
  { id: "2", name: "Sage", background: "#33b679" },
  { id: "3", name: "Grape", background: "#8e24aa" },
  { id: "4", name: "Flamingo", background: "#e67c73" },
  { id: "5", name: "Banana", background: "#f6bf26" },
  { id: "6", name: "Tangerine", background: "#f4511e" },
  { id: "7", name: "Peacock", background: "#039be5" },
  { id: "8", name: "Graphite", background: "#616161" },
  { id: "9", name: "Blueberry", background: "#3f51b5" },
  { id: "10", name: "Basil", background: "#0b8043" },
  { id: "11", name: "Tomato", background: "#d50000" },
];

export function eventColor(ev: EventInstance, cal: CalendarInfo | undefined): string {
  return ev.color ?? cal?.color ?? "#039be5";
}

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** Readable text color on a solid event background. */
export function textOn(bg: string): string {
  return luminance(bg) > 0.5 ? "#1f1f1f" : "#ffffff";
}
