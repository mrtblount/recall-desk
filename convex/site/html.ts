/**
 * The HTML shell for every server-rendered public page. Pure string
 * building, no Convex imports. Pages are plain HTML + one inline stylesheet:
 * no client JavaScript is needed to read them, which is the point — search
 * crawlers and AI agents that do not run scripts get the whole page.
 *
 * The look follows the app's design system (src/design.css): paper ground,
 * ink text, one orange accent, Barlow Condensed display over DM Sans.
 */

export const SITE_NAME = "Recall Desk";
/** The company that owns Recall Desk, and where it is (Tony, 2026-12-09).
 * Named on the legal pages, the footer and the Organization record. */
export const OWNER_NAME = "Four30 LLC";
export const OWNER_STATE = "Connecticut";

/** The site's own link-preview image (public/og.png). */
export const SHARE_CARD = {
  path: "/og.png",
  width: 1200,
  height: 630,
  alt: "Recall Desk. You bought it. We watch it.",
};

/** A square logo for structured data (public/icon-512.png). */
export const LOGO = { path: "/icon-512.png", width: 512, height: 512 };

/** Icons every page links to. The .ico is what crawlers and old browsers
 * ask for by default; the SVG is what current browsers prefer. */
export const ICON_LINKS = `<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=2">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">`;
export const TAGLINE = "You bought it. We watch it.";
export const REPO_URL = "https://github.com/mrtblount/recall-desk";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for HTML content and double-quoted attributes. */
export function esc(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** Only absolute http(s) URLs may become links: recall data is crawled. */
export function safeUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Paragraphs from text that uses blank lines or newlines as breaks. */
export function paragraphs(text: string): string {
  return text
    .split(/\n\s*\n|\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p !== "")
    .map((p) => `<p>${esc(p)}</p>`)
    .join("\n");
}

/** JSON-LD must not be able to close its own script element. */
export function jsonLd(data: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

export type PageMeta = {
  /** Canonical origin, e.g. https://www.recalldesk.store (no trailing slash). */
  origin: string;
  /** Path of this page on the canonical origin, starting with "/". */
  path: string;
  /** The <title>: at most TITLE_MAX characters (see text.ts). */
  title: string;
  /** The meta description: at most DESCRIPTION_MAX characters. */
  description: string;
  /** Title for link previews, which have room for more than a search
   * result does. Defaults to `title`. */
  socialTitle?: string;
  /** False on non-production hosts and thin pages (search results). */
  indexable: boolean;
  ogType?: "website" | "article";
  /** A picture of the thing itself (an official product photo). The site's
   * own share card is used when there is none. */
  ogImage?: string | null;
  /** What `ogImage` shows, for people who cannot see it. */
  ogImageAlt?: string;
  /** False when the page has no markdown twin at `<path>.md`. */
  markdown?: boolean;
  publishedTime?: string;
  modifiedTime?: string;
  structuredData?: unknown[];
  /** Machine-readable twins of this page (markdown, feeds). */
  alternates?: Array<{ type: string; href: string; title?: string }>;
  /** Which top-nav entry is current. */
  nav?: "recalls" | "pricing" | "about" | "developers";
};

const CSS = `
@font-face{font-family:"Barlow Condensed";font-weight:700;font-display:swap;src:url("/fonts/BarlowCondensed-700.woff2") format("woff2")}
@font-face{font-family:"Barlow Condensed";font-weight:800;font-display:swap;src:url("/fonts/BarlowCondensed-800.woff2") format("woff2")}
@font-face{font-family:"Barlow Condensed";font-weight:900;font-display:swap;src:url("/fonts/BarlowCondensed-900.woff2") format("woff2")}
@font-face{font-family:"DM Sans";font-weight:400;font-display:swap;src:url("/fonts/DMSans-400.woff2") format("woff2")}
@font-face{font-family:"DM Sans";font-weight:600;font-display:swap;src:url("/fonts/DMSans-600.woff2") format("woff2")}
@font-face{font-family:"DM Sans";font-weight:700;font-display:swap;src:url("/fonts/DMSans-700.woff2") format("woff2")}
:root{--paper:#f6f5f0;--ink:#171a19;--muted:#5d605a;--line:#cdcdc5;--orange:#f24b23;--orange-hover:#da3d19;--alert:#c23614;--sage:#4f8a5f;--dark:#141816;--display:"Barlow Condensed","Arial Narrow",Impact,sans-serif;--body:"DM Sans",Arial,sans-serif;--mono:ui-monospace,"SFMono-Regular",Consolas,monospace;--gutter:clamp(20px,4.1vw,56px)}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;overflow-x:hidden}
body{margin:0;background:var(--paper);color:var(--ink);font:400 17px/1.6 var(--body);-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
@supports (overflow-x:clip){html,body{overflow-x:clip}}
a{color:inherit}
img{display:block;max-width:100%;height:auto}
h1,h2,h3,p,dl,dd,ol,ul{margin:0}
h1,h2,h3{text-wrap:balance}
:focus-visible{outline:3px solid var(--orange);outline-offset:4px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.skip{position:absolute;left:16px;top:-60px;padding:10px 16px;background:var(--ink);color:#fff;z-index:10}
.skip:focus{top:10px}
.wrap{max-width:1180px;margin-inline:auto;padding-inline:var(--gutter)}
.site-header{display:flex;align-items:center;justify-content:space-between;gap:18px 28px;flex-wrap:wrap;padding-block:18px;border-bottom:1px solid #989b91}
.brand{display:inline-flex;align-items:center;gap:10px;font:800 32px/1 var(--display);letter-spacing:-.025em;text-decoration:none;white-space:nowrap}
.brand svg{width:29px;height:38px;flex:none}
.nav{display:flex;align-items:center;gap:8px 26px;flex-wrap:wrap;font-size:15px;font-weight:600}
.nav a{text-decoration:none;padding:8px 0;border-bottom:1px solid transparent}
.nav a:hover,.nav a[aria-current="page"]{border-bottom-color:var(--orange)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:12px;min-height:48px;padding:11px 22px;border:1px solid transparent;border-radius:5px;background:var(--ink);color:#fff;font:600 16px/1.3 var(--body);text-decoration:none;text-align:center}
.btn:hover{background:#303532}
.btn--orange{background:var(--orange)}
.btn--orange:hover{background:var(--orange-hover)}
.btn--outline{background:transparent;border-color:#a7aaa0;color:var(--ink)}
.btn--outline:hover{background:#e9e9e1}
.nav .btn{min-height:42px;padding:9px 18px;border-bottom:1px solid transparent}
.eyebrow{font:500 12px/1.5 var(--mono);letter-spacing:.13em;text-transform:uppercase;color:var(--muted)}
.eyebrow a{text-decoration:none}
.eyebrow a:hover{text-decoration:underline}
.tag{display:inline-block;padding:2px 8px;border:1px solid currentColor;border-radius:3px;font:500 11px/1.5 var(--mono);letter-spacing:.1em;text-transform:uppercase}
.tag--active{color:var(--alert)}
.tag--closed{color:var(--muted)}
main{padding-block:34px 56px}
.page-title{font:900 clamp(38px,5.6vw,72px)/1 var(--display);letter-spacing:-.02em;margin-top:14px}
.page-title--long{font-size:clamp(30px,3.9vw,50px);line-height:1.06;font-weight:800}
.lede{font-size:clamp(18px,1.7vw,21px);line-height:1.5;max-width:760px;margin-top:18px}
.hazard{color:var(--alert);font-weight:600}
.cols{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:44px;margin-top:34px;align-items:start}
.section{margin-top:34px}
.section:first-child{margin-top:0}
.section h2{font:800 clamp(26px,2.6vw,34px)/1.1 var(--display);letter-spacing:-.01em;margin-bottom:10px}
.section p+p{margin-top:12px}
.section ul,.section ol{padding-left:22px}
.section li+li{margin-top:6px}
.section .rows,.section .chips,.section .list{padding-left:0}
.section .rows li+li,.section .chips li+li,.section .list li+li{margin-top:0}
.aside{display:grid;gap:22px}
.figure{background:#eeede7;border-radius:3px;padding:18px}
.figure img{width:100%;height:320px;object-fit:contain;mix-blend-mode:multiply}
.figure figcaption{font:400 11px/1.5 var(--mono);letter-spacing:.06em;color:var(--muted);margin-top:10px;text-transform:uppercase}
figure{margin:0}
.facts{border-top:1px solid var(--ink)}
.facts div{display:grid;grid-template-columns:128px minmax(0,1fr);gap:12px;padding:10px 0;border-bottom:1px solid var(--line);font-size:15px}
.facts dt{font:500 11px/1.9 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.facts dd{overflow-wrap:anywhere}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:18px}
.watch{background:var(--dark);color:var(--paper);border-radius:5px;padding:24px}
.watch h2{font:800 30px/1.05 var(--display);letter-spacing:-.01em}
.watch p{margin-top:10px;font-size:15px;color:#d9d8d0}
.watch .btn{margin-top:16px;width:100%}
.list{list-style:none;padding:0;margin-top:22px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:30px 26px}
.card{display:flex;flex-direction:column;min-width:0}
.card-photo{display:flex;align-items:center;justify-content:center;aspect-ratio:1.5;background:#eeede7;border-radius:3px;overflow:hidden;font:400 11px var(--mono);color:var(--muted);text-decoration:none}
.card-photo img{width:100%;height:100%;object-fit:contain;padding:16px 20px;mix-blend-mode:multiply}
.card .eyebrow{margin-top:12px;font-size:11px}
.card-title{font:700 clamp(22px,2vw,27px)/1.12 var(--display);margin-top:6px}
.card-title a{text-decoration:none}
.card-title a:hover{color:var(--orange)}
.card .hazard{font-size:15px;font-weight:400;line-height:1.4;margin-top:6px}
.rows{list-style:none;padding:0;margin-top:14px;border-top:1px solid var(--ink)}
.rows li{display:grid;grid-template-columns:118px 92px minmax(0,1fr);gap:14px;padding:11px 0;border-bottom:1px solid var(--line);font-size:16px;align-items:baseline}
.rows .eyebrow{font-size:11px}
.rows a{text-decoration:none;font-weight:600}
.rows a:hover{color:var(--orange)}
.chips{display:flex;flex-wrap:wrap;gap:8px 10px;margin-top:16px;list-style:none;padding:0}
.chips a{display:inline-block;padding:7px 13px;border:1px solid #a7aaa0;border-radius:999px;font-size:14px;font-weight:600;text-decoration:none}
.chips a:hover,.chips a[aria-current="page"]{background:var(--ink);border-color:var(--ink);color:#fff}
.search{display:flex;gap:10px;margin-top:22px;max-width:640px}
.search input{flex:1;min-width:0;min-height:48px;padding:10px 14px;border:1px solid #a7aaa0;border-radius:5px;background:#fff;font:inherit;color:inherit}
.prose{max-width:760px}
.prose h2{font:800 30px/1.1 var(--display);margin-top:36px}
.prose h3{font:700 19px/1.3 var(--body);margin-top:24px}
.prose p,.prose ul,.prose ol{margin-top:12px}
.prose ul,.prose ol{padding-left:22px}
.prose li+li{margin-top:6px}
.prose code,.code{font:400 14px/1.5 var(--mono);background:#e9e8e0;border-radius:3px;padding:1px 5px;overflow-wrap:anywhere}
pre.code{padding:14px 16px;overflow:auto;white-space:pre;margin-top:12px}
.plans{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px;margin-top:30px;align-items:stretch}
.plan{display:flex;flex-direction:column;border:1px solid #a7aaa0;border-radius:6px;padding:26px;background:#fbfaf6}
.plan--featured{border:2px solid var(--ink);background:#fff}
.plan h2{font:800 34px/1 var(--display)}
.plan .price{font:900 54px/1 var(--display);margin-top:14px}
.plan .price small{font:400 15px/1.4 var(--body);color:var(--muted);margin-left:6px}
.plan .note{font-size:14px;color:var(--muted);margin-top:6px;min-height:22px}
.plan ul{list-style:none;padding:0;margin:18px 0 22px;display:grid;gap:9px;font-size:15px;flex:1}
.plan li{padding-left:22px;position:relative}
.plan li::before{content:"";position:absolute;left:2px;top:.55em;width:9px;height:9px;background:var(--orange)}
.plan .btn{width:100%}
.faq dt{font:700 19px/1.35 var(--body);margin-top:24px}
.faq dd{margin-top:6px;max-width:760px}
.note{font-size:14px;color:var(--muted)}
.field{display:grid;gap:6px;margin-top:16px;max-width:560px}
.field label{font-weight:600;font-size:15px}
.field input,.field textarea{min-height:48px;padding:10px 14px;border:1px solid #a7aaa0;border-radius:5px;background:#fff;font:inherit;color:inherit;width:100%}
.field textarea{min-height:150px;resize:vertical}
.hp{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.site-footer{background:var(--dark);color:var(--paper);padding-block:38px 44px;margin-top:20px}
.site-footer .brand{color:var(--paper)}
.footer-grid{display:grid;grid-template-columns:minmax(0,1.3fr) repeat(3,minmax(0,1fr));gap:30px;margin-top:8px}
.footer-grid .footer-h{font:500 11px/1.5 var(--mono);letter-spacing:.13em;text-transform:uppercase;color:#a9aaa2;margin-top:0;max-width:none}
.footer-grid ul{list-style:none;padding:0;margin-top:10px;display:grid;gap:7px;font-size:15px}
.footer-grid a{text-decoration:none}
.footer-grid a:hover{text-decoration:underline}
.footer-grid p{font-size:14px;color:#c9c8c0;margin-top:12px;max-width:340px}
.legal{font-size:13px;color:#a9aaa2;margin-top:30px;border-top:1px solid #3a3f3b;padding-top:18px}
@media (max-width:900px){.cols{grid-template-columns:minmax(0,1fr)}.list{grid-template-columns:repeat(2,minmax(0,1fr))}.plans{grid-template-columns:minmax(0,1fr)}.footer-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){body{font-size:16px}.list{grid-template-columns:minmax(0,1fr)}.rows li{grid-template-columns:minmax(0,1fr);gap:2px}.facts div{grid-template-columns:minmax(0,1fr);gap:0}.footer-grid{grid-template-columns:minmax(0,1fr)}.search{flex-direction:column}.nav{gap:4px 18px}}
@media print{.site-header .nav,.site-footer,.watch{display:none}}
`;

const BRAND_MARK =
  '<svg viewBox="0 0 32 42" aria-hidden="true"><path fill="#f24b23" d="M5 10 26 2v30L5 40Z"/><path fill="none" stroke="#fff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="m9 31 12-4V13"/></svg>';

function header(nav: PageMeta["nav"]): string {
  const link = (href: string, label: string, key: PageMeta["nav"]) =>
    `<a href="${href}"${nav === key ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<header class="site-header">
<a class="brand" href="/" aria-label="${SITE_NAME} home">${BRAND_MARK}Recall Desk.</a>
<nav class="nav" aria-label="Main navigation">
${link("/recalls", "Latest recalls", "recalls")}
${link("/pricing", "Pricing", "pricing")}
${link("/about", "How it works", "about")}
<a class="btn btn--orange" href="/#desk">My desk</a>
</nav>
</header>`;
}

function footer(): string {
  return `<footer class="site-footer"><div class="wrap">
<div class="footer-grid">
<div>
<a class="brand" href="/">${BRAND_MARK}Recall Desk.</a>
<p>Recall alerts for the things you own. Every recall shown is a real official notice from a U.S. federal agency.</p>
</div>
<nav aria-label="Recalls"><p class="footer-h">Recalls</p><ul>
<li><a href="/recalls">Latest recalls</a></li>
<li><a href="/recalls/cpsc">CPSC product recalls</a></li>
<li><a href="/recalls/fda">FDA food and drug recalls</a></li>
<li><a href="/recalls/fsis">USDA meat and poultry recalls</a></li>
<li><a href="/recalls/archive">Recalls by month</a></li>
</ul></nav>
<nav aria-label="Recall Desk"><p class="footer-h">Recall Desk</p><ul>
<li><a href="/#desk">My desk</a></li>
<li><a href="/pricing">Pricing</a></li>
<li><a href="/about">How it works</a></li>
<li><a href="/guides">Recall guides</a></li>
<li><a href="/contact">Contact</a></li>
</ul></nav>
<nav aria-label="For developers and agents"><p class="footer-h">For developers and agents</p><ul>
<li><a href="/developers">Recall API</a></li>
<li><a href="/mcp">MCP server</a></li>
<li><a href="/llms.txt">llms.txt</a></li>
<li><a href="/feed.xml">Recall feed (Atom)</a></li>
<li><a href="${REPO_URL}" rel="noopener">Source on GitHub</a></li>
</ul></nav>
</div>
<p class="legal">Recall Desk is a product of ${OWNER_NAME}. It is an independent service and is not affiliated with or endorsed by the CPSC, FDA or USDA. Recall information comes from official government sources; always confirm details on the official notice. <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/refunds">Refunds</a></p>
</div></footer>`;
}

/** A complete HTML document. `body` is trusted markup built by the caller. */
export function renderPage(meta: PageMeta, body: string): string {
  const canonical = `${meta.origin}${meta.path}`;
  const ownCard = meta.ogImage === undefined || meta.ogImage === null;
  const image = ownCard ? `${meta.origin}${SHARE_CARD.path}` : (meta.ogImage as string);
  const imageAlt = ownCard ? SHARE_CARD.alt : (meta.ogImageAlt ?? meta.title);
  const social = meta.socialTitle ?? meta.title;
  // An official photo has no known size, and a preview that has to guess
  // can come up empty the first time a link is shared. So a page with a
  // photo also offers the site's card, whose size is stated.
  const cardSize = `<meta property="og:image:width" content="${SHARE_CARD.width}">\n<meta property="og:image:height" content="${SHARE_CARD.height}">`;
  const robots = meta.indexable
    ? "index,follow,max-image-preview:large,max-snippet:-1"
    : "noindex,follow";
  const listed = meta.alternates ?? [];
  // Every page has a markdown twin at <path>.md unless it says otherwise.
  const twin =
    meta.markdown !== false && meta.path !== "/" && !listed.some((a) => a.type === "text/markdown")
      ? [{ type: "text/markdown", href: `${canonical}.md`, title: "Markdown version" }]
      : [];
  const alternates = [...twin, ...listed]
    .map(
      (a) =>
        `<link rel="alternate" type="${esc(a.type)}" href="${esc(a.href)}"${a.title ? ` title="${esc(a.title)}"` : ""}>`,
    )
    .join("\n");
  const ld = (meta.structuredData ?? []).map(jsonLd).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(meta.title)}</title>
<meta name="description" content="${esc(meta.description)}">
<meta name="robots" content="${robots}">
<link rel="canonical" href="${esc(canonical)}">
${ICON_LINKS}
<link rel="alternate" type="application/atom+xml" href="${esc(meta.origin)}/feed.xml" title="Recall Desk: latest recalls">
${alternates}
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:locale" content="en_US">
<meta property="og:type" content="${meta.ogType ?? "website"}">
<meta property="og:title" content="${esc(social)}">
<meta property="og:description" content="${esc(meta.description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(image)}">
${ownCard ? cardSize : ""}
<meta property="og:image:alt" content="${esc(imageAlt)}">
${ownCard ? "" : `<meta property="og:image" content="${esc(meta.origin)}${SHARE_CARD.path}">\n${cardSize}\n<meta property="og:image:alt" content="${esc(SHARE_CARD.alt)}">`}
${meta.publishedTime ? `<meta property="article:published_time" content="${esc(meta.publishedTime)}">` : ""}
${meta.modifiedTime ? `<meta property="article:modified_time" content="${esc(meta.modifiedTime)}">` : ""}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(social)}">
<meta name="twitter:description" content="${esc(meta.description)}">
<meta name="twitter:image" content="${esc(image)}">
<meta name="twitter:image:alt" content="${esc(imageAlt)}">
<meta name="theme-color" content="#f6f5f0">
<style>${CSS}</style>
${ld}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="wrap">
${header(meta.nav)}
<main id="main">
${body}
</main>
</div>
${footer()}
</body>
</html>`;
}
