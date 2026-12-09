/** Pure inbound-mail parsing helpers — unit-tested, no Convex imports. */

/**
 * Extract the addr-spec from a formatted address. Uses the LAST angle-bracket
 * group: RFC5322 puts the real address there, and an attacker can plant a
 * fake "<victim@x.com>" inside the quoted display name (review finding —
 * first-group extraction was exploitable even by DMARC-passing mail).
 */
export function bareAddress(formatted: string): string {
  const matches = [...formatted.matchAll(/<([^<>]*)>/g)];
  const raw = matches.length > 0 ? matches[matches.length - 1][1] : formatted;
  return raw.trim().toLowerCase();
}

/**
 * The receipts inbox this product started with. People were given
 * `recalldesk+<tag>@agentmail.to` as their forwarding address before the
 * product had an address on its own domain, and may have saved it in a
 * mail filter: it keeps working for as long as that inbox exists.
 */
export const LEGACY_RECEIPT_ADDRESSES = ["recalldesk@agentmail.to"];

/** Every address receipts may arrive at: the configured one first (it is
 * the one shown to people), then the older ones. Lowercased, no blanks. */
export function receiptAddresses(configured: string | undefined): string[] {
  const all = [configured ?? "", ...LEGACY_RECEIPT_ADDRESSES].map((a) => a.trim().toLowerCase());
  return all.filter((a, i) => /^[^\s@+]+@[^\s@]+$/.test(a) && all.indexOf(a) === i);
}

/**
 * The routing tag from a recipient address, or null. The recipient must be
 * exactly `<local>+<tag>@<domain>` for one of `bases` (`<local>@<domain>`):
 * the WHOLE addr-spec is compared, so junk around the alias can't smuggle a
 * tag and a look-alike domain can't borrow one.
 */
export function aliasTag(recipient: string, bases: string[] = LEGACY_RECEIPT_ADDRESSES): string | null {
  const address = bareAddress(recipient);
  for (const base of bases) {
    const at = base.lastIndexOf("@");
    if (at <= 0) continue;
    const prefix = `${base.slice(0, at).toLowerCase()}+`;
    const suffix = base.slice(at).toLowerCase();
    if (!address.startsWith(prefix) || !address.endsWith(suffix)) continue;
    const tag = address.slice(prefix.length, address.length - suffix.length);
    if (/^[a-z0-9]+$/.test(tag)) return tag;
  }
  return null;
}

export const RECEIPT_HINT_RE =
  /receipt|order|invoice|purchase|confirmation|shipped|delivery|your (order|package)/i;

/** Strip bidi/format control characters that can visually spoof strings
 * rendered in the UI (U+202A–U+202E, U+2066–U+2069, zero-widths). */
export function stripControl(s: string): string {
  return s.replace(/[‪-‮⁦-⁩​-‏﻿]/g, "");
}
