import type { Address } from "@/lib/types";
import { parseAddressList } from "./address";

export interface MailtoSeed {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, "%20"));
  } catch {
    return s;
  }
}

/** Parses `mailto:a@b,c@d?cc=e@f&subject=Hi&body=Hello` (RFC 6068). */
export function parseMailto(url: string): MailtoSeed {
  const seed: MailtoSeed = { to: [], cc: [], bcc: [], subject: "", body: "" };
  const rest = url.replace(/^mailto:/i, "");
  const q = rest.indexOf("?");
  const path = q >= 0 ? rest.slice(0, q) : rest;
  const query = q >= 0 ? rest.slice(q + 1) : "";
  if (path) seed.to.push(...parseAddressList(decode(path)));
  for (const pair of query.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = decode(eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
    const value = decode(eq >= 0 ? pair.slice(eq + 1) : "");
    if (key === "to") seed.to.push(...parseAddressList(value));
    else if (key === "cc") seed.cc.push(...parseAddressList(value));
    else if (key === "bcc") seed.bcc.push(...parseAddressList(value));
    else if (key === "subject") seed.subject = value;
    else if (key === "body") seed.body = value;
  }
  return seed;
}
