/**
 * Markdown from the HTML our own page templates produce, for agents that
 * ask for `text/markdown` or add `.md` to a page address.
 *
 * This is not a general HTML-to-markdown converter. It understands the
 * small set of elements the templates in this folder use, and it treats
 * every piece of text as untrusted: recall titles are crawled, so square
 * brackets, angle brackets, backticks and backslashes in text are escaped
 * and the only links in the output are ones a template wrote as <a href>.
 */

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function decode(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity);
}

function escapeText(text: string): string {
  return text.replace(/[\\[\]<>`]/g, (c) => `\\${c}`);
}

function attribute(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match === null ? null : decode(match[1]);
}

/** An absolute http(s) URL that cannot close a markdown link, or null. */
function linkTarget(href: string | null, origin: string): string | null {
  if (href === null || href === "") return null;
  const absolute = href.startsWith("/") ? `${origin}${href}` : href;
  if (!/^https?:\/\//i.test(absolute)) return null;
  return absolute.replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** A recall card (see recallCard in pages.ts) as one list line. */
function flattenCards(html: string): string {
  return html.replace(/<li class="card">([\s\S]*?)<\/li>/g, (_card, inner: string) => {
    const link = /<h2 class="card-title">(<a [^>]*>[\s\S]*?<\/a>)<\/h2>/.exec(inner)?.[1] ?? "";
    const when = /<p class="eyebrow">([\s\S]*?)<\/p>/.exec(inner)?.[1] ?? "";
    const why = /<p class="hazard">([\s\S]*?)<\/p>/.exec(inner)?.[1] ?? "";
    return `<li>${link}${when !== "" ? ` (${when})` : ""}${why.trim() !== "" ? `: ${why}` : ""}</li>`;
  });
}

/**
 * The content of a rendered page (everything inside <main>) as markdown.
 * `origin` makes site-relative links absolute.
 */
export function htmlToMarkdown(html: string, origin: string): string {
  const main = /<main[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? html;
  const source = flattenCards(main)
    // Things that say nothing as text: forms, the sign-up card, pictures.
    .replace(/<form[\s\S]*?<\/form>/g, "")
    .replace(/<aside[\s\S]*?<\/aside>/g, "")
    .replace(/<figure[\s\S]*?<\/figure>/g, "")
    .replace(/<svg[\s\S]*?<\/svg>/g, "");

  const fences: string[] = [];
  let out = "";
  let pre: string | null = null;
  let link: { href: string | null; text: string } | null = null;
  const write = (text: string) => {
    if (pre !== null) pre += text;
    else if (link !== null) link.text += text;
    else out += text;
  };
  /** Start a new block: exactly one blank line before it. */
  const block = (prefix = "") => {
    out = `${out.replace(/[ \t\n]+$/, "")}\n\n${prefix}`;
  };

  for (const token of source.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|([^<]+)/g)) {
    if (token[4] !== undefined) {
      const raw = decode(token[4]);
      write(pre !== null ? raw : escapeText(raw.replace(/\s+/g, " ")));
      continue;
    }
    const closing = token[1] === "/";
    const tag = token[2].toLowerCase();
    if (pre !== null) {
      if (tag === "pre" && closing) {
        fences.push(pre.replace(/^\n+|\s+$/g, ""));
        pre = null;
        block(`\u0000${fences.length - 1}\u0000`);
        block();
      }
      continue;
    }
    switch (tag) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
        if (closing) block();
        else block(`${"#".repeat(Number(tag[1]))} `);
        break;
      case "p":
      case "div":
      case "section":
      case "article":
      case "ul":
      case "ol":
      case "dl":
      case "nav":
        block();
        break;
      case "li":
        if (!closing) {
          // The first item keeps the blank line its list opened with.
          const trimmed = out.replace(/[ \t]+$/, "");
          out = trimmed === "" || trimmed.endsWith("\n\n") ? `${trimmed}- ` : `${trimmed.replace(/\n+$/, "")}\n- `;
        }
        break;
      case "dt":
        if (closing) out = `${out.replace(/[ \t]+$/, "")}**`;
        else block("**");
        break;
      case "dd":
        if (closing) block();
        else out = `${out.replace(/[ \t\n]+$/, "")}\n`;
        break;
      case "br":
        write(" ");
        break;
      case "pre":
        if (!closing) pre = "";
        break;
      case "code":
        write("`");
        break;
      case "strong":
      case "b":
        write("**");
        break;
      case "em":
      case "i":
        write("*");
        break;
      case "span":
      case "time":
      case "small":
        // Adjacent inline pieces ("Dec 2" "FDA" "Title") need a space between.
        if (closing) write(" ");
        break;
      case "a":
        if (!closing) {
          link = { href: attribute(token[3], "href"), text: "" };
        } else if (link !== null) {
          const { href, text } = link;
          link = null;
          const label = text.replace(/\s+/g, " ").trim();
          const target = linkTarget(href, origin);
          if (label !== "") write(target === null ? label : `[${label}](${target})`);
        }
        break;
      default:
        break;
    }
  }

  const tidy = out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/ {2,}/g, " ")
    .replace(/ ([.,;:)])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    // A list item is one line; its first line follows the dash directly.
    .replace(/^- \n+/gm, "- ")
    .trim();
  return `${tidy.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `\`\`\`\n${fences[Number(i)]}\n\`\`\``)}\n`;
}
