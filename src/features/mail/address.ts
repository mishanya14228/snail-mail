import type { Address } from "@/lib/types";

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email.trim());
}

/** Splits on commas / semicolons that are not inside quotes or angle brackets. */
function splitList(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = 0;
  for (const ch of input) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle++;
    else if (!quoted && ch === ">") angle = Math.max(0, angle - 1);
    if (!quoted && angle === 0 && (ch === "," || ch === ";" || ch === "\n")) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function unquote(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/\\"/g, '"').trim();
  return t;
}

/** Parses one address: `Name <a@b>`, `"Last, First" <a@b>`, `<a@b>` or `a@b`. */
export function parseAddress(input: string): Address | null {
  const s = input.trim();
  if (!s) return null;
  const m = s.match(/^(.*)<([^<>]+)>\s*$/);
  if (m) {
    const email = m[2].trim();
    const name = unquote(m[1]);
    return { name: name || null, email };
  }
  const bare = s.replace(/^mailto:/i, "");
  return { name: null, email: bare };
}

/** Parses a comma/semicolon separated list of addresses. Invalid entries are kept (the UI marks them). */
export function parseAddressList(input: string): Address[] {
  return splitList(input)
    .map(parseAddress)
    .filter((a): a is Address => a !== null);
}

export function formatAddress(a: Address): string {
  if (!a.name) return a.email;
  const needsQuotes = /[,;<>"@]/.test(a.name);
  return needsQuotes ? `"${a.name.replace(/"/g, '\\"')}" <${a.email}>` : `${a.name} <${a.email}>`;
}

/** Short name for lists: display name, or the part before @. */
export function shortName(a: Address | null | undefined): string {
  if (!a) return "Unknown";
  const n = a.name?.trim();
  if (n) return n;
  return a.email.split("@")[0] || a.email;
}

/** First name only, for compact sender lists ("Anna, Bob, me"). */
export function firstName(a: Address): string {
  const n = shortName(a);
  if (n.includes("@")) return n;
  return n.split(/\s+/)[0];
}

export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function dedupeAddresses(list: Address[], exclude: string[] = []): Address[] {
  const seen = new Set(exclude.map((e) => e.toLowerCase()));
  const out: Address[] = [];
  for (const a of list) {
    const key = a.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}
