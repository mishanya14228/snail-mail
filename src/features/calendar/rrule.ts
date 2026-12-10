// Repeat presets of the event editor and their RRULE lines.

export type RepeatPreset = "none" | "daily" | "weekly" | "monthly" | "weekdays" | "yearly" | "custom";

const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const weekdayName = (d: Date) => new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(d);
const monthDay = (d: Date) => new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(d);

export function buildRecurrence(preset: RepeatPreset, start: Date, keep: string[] = []): string[] {
  switch (preset) {
    case "none":
      return [];
    case "daily":
      return ["RRULE:FREQ=DAILY"];
    case "weekly":
      return [`RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[start.getDay()]}`];
    case "monthly":
      return [`RRULE:FREQ=MONTHLY;BYMONTHDAY=${start.getDate()}`];
    case "weekdays":
      return ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"];
    case "yearly":
      return ["RRULE:FREQ=YEARLY"];
    case "custom":
      return keep;
  }
}

function ruleParts(lines: string[]): Record<string, string> | null {
  const rrules = lines.filter((l) => l.toUpperCase().startsWith("RRULE:"));
  if (rrules.length !== 1 || lines.length !== 1) return null;
  const parts: Record<string, string> = {};
  for (const kv of rrules[0].slice(6).split(";")) {
    const [k, v] = kv.split("=");
    if (k && v) parts[k.toUpperCase()] = v.toUpperCase();
  }
  return parts;
}

/** Maps existing recurrence lines back to a preset; anything else is "custom". */
export function detectPreset(lines: string[], start: Date): RepeatPreset {
  if (lines.length === 0) return "none";
  const p = ruleParts(lines);
  if (!p) return "custom";
  const extra = Object.keys(p).filter((k) => !["FREQ", "BYDAY", "BYMONTHDAY", "WKST"].includes(k));
  if (extra.length > 0 || (p.INTERVAL && p.INTERVAL !== "1")) return "custom";
  switch (p.FREQ) {
    case "DAILY":
      return p.BYDAY || p.BYMONTHDAY ? "custom" : "daily";
    case "WEEKLY":
      if (p.BYDAY === "MO,TU,WE,TH,FR") return "weekdays";
      if (!p.BYDAY || p.BYDAY === BYDAY[start.getDay()]) return "weekly";
      return "custom";
    case "MONTHLY":
      if (!p.BYDAY && (!p.BYMONTHDAY || p.BYMONTHDAY === String(start.getDate()))) return "monthly";
      return "custom";
    case "YEARLY":
      return p.BYDAY || p.BYMONTHDAY ? "custom" : "yearly";
    default:
      return "custom";
  }
}

export function presetLabel(preset: RepeatPreset, start: Date): string {
  switch (preset) {
    case "none":
      return "Does not repeat";
    case "daily":
      return "Daily";
    case "weekly":
      return `Weekly on ${weekdayName(start)}`;
    case "monthly":
      return `Monthly on day ${start.getDate()}`;
    case "weekdays":
      return "Every weekday (Monday to Friday)";
    case "yearly":
      return `Annually on ${monthDay(start)}`;
    case "custom":
      return "Custom (unchanged)";
  }
}

/** Short human text for the event popover, e.g. "Weekly on Tuesday". */
export function describeRecurrence(lines: string[], start: Date): string | null {
  if (lines.length === 0) return null;
  const preset = detectPreset(lines, start);
  if (preset !== "custom" && preset !== "none") return presetLabel(preset, start);
  const p = ruleParts(lines);
  if (!p) return "Repeats";
  const interval = p.INTERVAL && p.INTERVAL !== "1" ? Number(p.INTERVAL) : 1;
  const unit = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" }[p.FREQ] ?? "";
  let text = unit ? (interval > 1 ? `Every ${interval} ${unit}s` : `Every ${unit}`) : "Repeats";
  if (p.BYDAY && p.FREQ === "WEEKLY") {
    const names = p.BYDAY.split(",").map((code) => {
      const i = BYDAY.indexOf(code.slice(-2));
      return i >= 0 ? new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(new Date(2023, 0, 1 + i)) : code;
    });
    text += ` on ${names.join(", ")}`;
  }
  if (p.COUNT) text += `, ${p.COUNT} times`;
  if (p.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(p.UNTIL);
    if (m) text += `, until ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(+m[1], +m[2] - 1, +m[3]))}`;
  }
  return text;
}

export const REPEAT_PRESETS: RepeatPreset[] = ["none", "daily", "weekly", "monthly", "yearly", "weekdays"];
