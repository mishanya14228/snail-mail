import type { Address } from "@/lib/types";
import { dedupeAddresses, sameEmail } from "./address";

export type ReplyMode = "reply" | "replyAll" | "forward";

export interface ReplySource {
  from: Address | null;
  to: Address[];
  cc: Address[];
  replyTo: Address[];
}

/**
 * Recipients for a reply.
 * - Reply goes to Reply-To (or From). Replying to your own message goes to its original To.
 * - Reply all adds the other To/Cc recipients, never the user's own addresses.
 * - Forward starts empty.
 */
export function replyRecipients(
  msg: ReplySource,
  ownEmails: string[],
  mode: ReplyMode,
): { to: Address[]; cc: Address[] } {
  if (mode === "forward") return { to: [], cc: [] };
  const isOwn = (a: Address) => ownEmails.some((e) => sameEmail(e, a.email));
  const fromSelf = msg.from ? isOwn(msg.from) : false;

  let primary: Address[];
  if (fromSelf) primary = msg.to;
  else if (msg.replyTo.length > 0) primary = msg.replyTo;
  else primary = msg.from ? [msg.from] : [];

  if (mode === "reply") {
    const to = dedupeAddresses(primary.filter((a) => !isOwn(a) || fromSelf));
    return { to: to.length ? to : dedupeAddresses(primary), cc: [] };
  }

  const to = dedupeAddresses([...primary, ...(fromSelf ? [] : msg.to)], ownEmails);
  const cc = dedupeAddresses(msg.cc, [...ownEmails, ...to.map((a) => a.email)]);
  if (to.length === 0 && primary.length > 0) return { to: dedupeAddresses(primary), cc };
  return { to, cc };
}

/** "Re: Hello" / "Fwd: Hello", without stacking prefixes. */
export function prefixedSubject(subject: string, mode: ReplyMode): string {
  const s = subject.trim();
  if (mode === "forward") return /^(fwd?|fw):/i.test(s) ? s : `Fwd: ${s}`;
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}
