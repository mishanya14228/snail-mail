// What a link in an email really opens, for the preview shown while hovering it.

export type LinkInfo =
  | { kind: "web"; scheme: string; host: string; rest: string; full: string; warn: boolean }
  | { kind: "mail"; address: string; warn: boolean }
  | { kind: "other"; full: string };

const DOMAIN_TEXT = /^(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?::\d+)?(?:[/?#]\S*)?$/i;
const EMAIL_TEXT = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i;

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** Whether two hosts belong together: equal, or one a subdomain of the other. */
function related(a: string, b: string): boolean {
  const x = bare(a);
  const y = bare(b);
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/** Shortens the middle of a long string, keeping its start and end. */
export function cutMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.ceil((max - 1) * 0.6);
  const tail = max - 1 - head;
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`;
}

/**
 * Describes a link: its scheme, host and the rest for web links, the address for mailto.
 * `warn` is set when the link's text reads as another web or email address than the one
 * it opens ("www.bank.example" linking to bank-login.example).
 */
export function describeLink(href: string, text: string, maxRest = 48): LinkInfo | null {
  const raw = href.trim();
  if (!raw || raw.startsWith("#")) return null;
  const shown = text.trim();

  if (/^mailto:/i.test(raw)) {
    let address = raw.slice(7).split("?")[0];
    try {
      address = decodeURIComponent(address);
    } catch {
      /* keep it as written */
    }
    const warn = EMAIL_TEXT.test(shown) && shown.toLowerCase() !== address.toLowerCase();
    return { kind: "mail", address, warn };
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: "other", full: raw };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "other", full: raw };

  const host = url.host;
  let rest = url.pathname + url.search + url.hash;
  if (rest === "/") rest = "";
  const m = DOMAIN_TEXT.exec(shown);
  const warn = !!m && !related(m[1], url.hostname);
  return { kind: "web", scheme: `${url.protocol}//`, host, rest: cutMiddle(rest, maxRest), full: url.href, warn };
}
