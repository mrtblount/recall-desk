/**
 * A mailto: link that opens a reviewed claim in the user's own mail app.
 * Line breaks become CRLF (what RFC 6068 asks for) and everything is
 * percent-encoded; the "@" in the address is left readable, because some
 * mail clients do not decode it there.
 */
export function mailtoHref(to: string, subject: string, body: string): string {
  const enc = (text: string) => encodeURIComponent(text.replace(/\r?\n/g, "\r\n"));
  const address = encodeURIComponent(to.trim()).replace(/%40/g, "@");
  return `mailto:${address}?subject=${enc(subject)}&body=${enc(body)}`;
}
