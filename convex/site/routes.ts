import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpRouter, type HttpRouter } from "convex/server";
import { components, internal } from "../_generated/api";
import { env, httpAction, type ActionCtx } from "../_generated/server";
import { atomFeed, homeMarkdown, llmsTxt, openApi, recallJson } from "./api";
import { guidePage, GUIDES, guidesIndexPage } from "./guides";
import { esc } from "./html";
import { htmlToMarkdown } from "./markdown";
import {
  callerKey,
  COLLIDED,
  isWriteConflict,
  limitHeaders,
  LIMIT_HEADER_NAMES,
  REQUESTS_PER_MINUTE,
  type LimitState,
  type Surface,
} from "./limits";
import { handleMcpPost, MCP_CORS } from "./mcp";
import {
  archiveIndexPage,
  archiveMonthPage,
  hubPage,
  notFoundPage,
  recallMarkdown,
  recallPage,
  searchPage,
  type Listed,
  type SiteCtx,
} from "./pages";
import {
  aboutPage,
  contactPage,
  developersPage,
  mcpPage,
  pricingPage,
  privacyPage,
  refundsPage,
  termsPage,
} from "./staticPages";
import { isLiveSource, isoDate, LIVE_SOURCES, monthRange } from "./text";

/**
 * Every public, server-rendered route. Registered ABOVE the static catch-all
 * in convex/http.ts: exact paths and longer prefixes win over the SPA's "/".
 */

/** Canonical origin and whether crawlers may index this response. Only a
 * deployment with PUBLIC_ORIGIN set (production) is indexable, and only
 * when the request arrived on that host — the same pages are reachable on
 * the deployment's convex.site address and must not compete with it. */
function siteCtx(req: Request): SiteCtx {
  const url = new URL(req.url);
  const configured = (env.PUBLIC_ORIGIN ?? "").replace(/\/+$/, "");
  if (configured === "") return { origin: url.origin, indexable: false };
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host).toLowerCase();
  const canonicalHost = new URL(configured).host.toLowerCase();
  const offCanonical = host !== canonicalHost && host.endsWith(".convex.site");
  return { origin: configured, indexable: !offCanonical };
}

const HSTS = "max-age=31536000; includeSubDomains";

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": HSTS,
};

/**
 * True when the visitor used plain http. On a custom domain the request
 * reaches the action with an https URL and `x-forwarded-proto: https` either
 * way (verified on production, 2026-12-09); only Cloudflare's `cf-visitor`
 * header carries the scheme the visitor actually used.
 */
function plainHttp(req: Request): boolean {
  const visitor = req.headers.get("cf-visitor");
  return visitor !== null && /"scheme"\s*:\s*"http"/.test(visitor);
}

/** The host the visitor asked for, when it is safe to put in a Location. */
function requestHost(req: Request): string {
  const forwarded = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").toLowerCase();
  return /^[a-z0-9.-]+(?::\d+)?$/.test(forwarded) ? forwarded : new URL(req.url).host;
}

function redirect(location: string, status: 301 | 308 = 308): Response {
  return new Response(null, {
    status,
    headers: { Location: location, "Cache-Control": "public, max-age=3600", ...SECURITY_HEADERS },
  });
}

type Handler = (ctx: ActionCtx, req: Request) => Promise<Response>;

/** An HTTP action that sends a plain-http request to https before anything
 * else. Every route in this file is registered through it. */
function secure(handler: Handler) {
  return httpAction(async (ctx, req) => {
    if (plainHttp(req)) {
      const url = new URL(req.url);
      return redirect(`https://${requestHost(req)}${url.pathname}${url.search}`);
    }
    return await handler(ctx, req);
  });
}

const HTML_CSP =
  "default-src 'self'; img-src 'self' https: data:; style-src 'unsafe-inline'; font-src 'self'; script-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/** Short browser cache; these pages change when a crawl lands. */
const PAGE_CACHE = "public, max-age=300, stale-while-revalidate=3600";

function html(body: string, status = 200, cache = PAGE_CACHE): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": status === 200 ? cache : "no-store",
      "Content-Security-Policy": HTML_CSP,
      ...SECURITY_HEADERS,
    },
  });
}

function text(body: string, contentType: string, cache = PAGE_CACHE, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": contentType, "Cache-Control": cache, ...SECURITY_HEADERS, ...extra },
  });
}

const API_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Expose-Headers": LIMIT_HEADER_NAMES,
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200, cache = "public, max-age=120"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": status === 200 ? cache : "no-store",
      // For programs, not for search results: the HTML pages are the ones to index.
      "X-Robots-Tag": "noindex",
      ...API_CORS,
      ...SECURITY_HEADERS,
    },
  });
}

/** Every API error is RFC 9457 problem+json with a stable `code`, so an
 * agent can branch on it instead of parsing prose. */
function problem(
  site: SiteCtx,
  status: number,
  code: string,
  title: string,
  detail: string,
  resolution: string,
): Response {
  return new Response(
    JSON.stringify({
      type: `${site.origin}/developers#errors`,
      title,
      status,
      detail,
      code,
      resolution,
      documentation_url: `${site.origin}/developers`,
    }),
    {
      status,
      headers: {
        "Content-Type": "application/problem+json; charset=utf-8",
        "Cache-Control": "no-store",
        ...API_CORS,
        ...SECURITY_HEADERS,
      },
    },
  );
}

/** How many times a request tries to be counted before it is refused. */
const COUNT_ATTEMPTS = 4;

/**
 * Counts a request to the API or the MCP endpoint against its caller and
 * refuses it when the caller is over the limit (convex/site/limits.ts).
 * Every answer says where the caller stands, so a client can slow itself
 * down before it is refused.
 *
 * A request with no caller address, or a counter that fails for a reason
 * of its own, is let through without the headers: this guards against one
 * caller hammering the service, and must never be the reason the service is
 * down. The one failure that refuses is a caller's own simultaneous
 * requests colliding on the counter (see isWriteConflict).
 */
function limited(surface: Surface, refuse: (site: SiteCtx, state: LimitState) => Response, handler: Handler): Handler {
  return async (ctx, req) => {
    const caller = await callerKey(req);
    if (caller === null) return await handler(ctx, req);
    let state: LimitState = COLLIDED;
    // A few requests arriving together from one caller collide on the
    // counter; a short, uneven wait lets each be counted in turn. A caller
    // sending dozens at once still collides after that and is refused.
    for (let attempt = 1; attempt <= COUNT_ATTEMPTS; attempt++) {
      try {
        state = await ctx.runMutation(internal.site.limits.take, { surface, caller });
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!isWriteConflict(message)) {
          console.warn(`request limit skipped on ${surface}: ${message}`);
          return await handler(ctx, req);
        }
        if (attempt < COUNT_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 40 + Math.random() * 120));
      }
    }
    const response = state.ok ? await handler(ctx, req) : refuse(siteCtx(req), state);
    for (const [name, value] of Object.entries(limitHeaders(state))) response.headers.set(name, value);
    return response;
  };
}

const tooManyForApi = (site: SiteCtx, state: LimitState): Response =>
  problem(
    site, 429, "rate_limited", "Too many requests",
    `The limit is ${REQUESTS_PER_MINUTE} requests a minute for each caller.`,
    `Wait ${state.resetSeconds} second${state.resetSeconds === 1 ? "" : "s"} (the Retry-After header) and send the request again.`,
  );

const tooManyForMcp = (_site: SiteCtx, state: LimitState): Response =>
  new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: `Too many requests: the limit is ${REQUESTS_PER_MINUTE} a minute for each caller. Retry in ${state.resetSeconds} second${state.resetSeconds === 1 ? "" : "s"}.`,
      },
    }),
    { status: 429, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...MCP_CORS } },
  );

function wantsJson(req: Request): boolean {
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("json") && !accept.includes("text/html");
}

/**
 * The address a mistyped path most likely meant, or null: no trailing slash,
 * no capitals, no doubled slashes. `/Pricing/` is `/pricing`. API paths are
 * left alone (a program should be told its request was wrong).
 */
export function tidyPath(path: string): string | null {
  if (path.startsWith("/api/")) return null;
  const tidy = path.replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1").toLowerCase();
  return tidy !== path && tidy !== "" ? tidy : null;
}

/** One 404 for the whole site, in the form the caller asked for. A path that
 * is only untidy is sent to its tidy form first; that address then answers
 * for itself (and is a 404 of its own if nothing is there). */
function notFound(site: SiteCtx, req: Request, path: string): Response {
  const tidy = tidyPath(path);
  if (tidy !== null) return redirect(`${tidy}${new URL(req.url).search}`);
  if (path.startsWith("/api/") || wantsJson(req)) {
    const response = problem(
      site,
      404,
      "not_found",
      "Not found",
      `Nothing is served at ${path.slice(0, 200)}.`,
      `Recalls are at ${site.origin}/api/v1/recalls and ${site.origin}/api/v1/recalls/{id}. The OpenAPI description is at ${site.origin}/openapi.json.`,
    );
    response.headers.set("Vary", "Accept");
    return response;
  }
  if (wantsMarkdown(req)) {
    return new Response(
      [
        "# Page not found",
        "",
        `Nothing is served at \`${path.slice(0, 200).replace(/`/g, "")}\` on Recall Desk. The recall may have been renamed, or the link may be wrong.`,
        "",
        `- [Search recalls](${site.origin}/recalls?q=): add a product, brand or model after \`q=\``,
        `- [Latest recalls](${site.origin}/recalls)`,
        `- [Guide for agents (llms.txt)](${site.origin}/llms.txt)`,
        `- [API and MCP server](${site.origin}/developers)`,
        `- [Sitemap](${site.origin}/sitemap.xml)`,
        "",
      ].join("\n"),
      {
        status: 404,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "no-store",
          Vary: "Accept",
          ...SECURITY_HEADERS,
        },
      },
    );
  }
  const response = html(notFoundPage(site, path), 404);
  response.headers.set("Vary", "Accept");
  return response;
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function wantsMarkdown(req: Request): boolean {
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("text/markdown") && !accept.includes("text/html");
}

/**
 * A rendered page, as HTML or as its markdown twin. `path` is the page's
 * canonical path; the twin lives at `<path>.md` and also answers
 * `Accept: text/markdown`. The twin is for agents and is never indexed.
 */
function htmlOrMarkdown(
  req: Request,
  site: SiteCtx,
  path: string,
  body: string,
  options: { markdown?: boolean; cache?: string } = {},
): Response {
  const cache = options.cache ?? PAGE_CACHE;
  if (options.markdown === true || wantsMarkdown(req)) {
    return text(htmlToMarkdown(body, site.origin), "text/markdown; charset=utf-8", cache, {
      "X-Robots-Tag": "noindex",
      Link: `<${site.origin}${path}>; rel="canonical"`,
      Vary: "Accept",
    });
  }
  const response = html(body, 200, cache);
  response.headers.set("Vary", "Accept");
  response.headers.set("Link", `<${site.origin}${path}.md>; rel="alternate"; type="text/markdown"`);
  return response;
}

/** Months that have recalls, newest first. `limit` keeps the hubs cheap:
 * they show the latest 18, while the archive and sitemap ask for all. */
async function archiveMonths(ctx: ActionCtx, limit = 600): Promise<string[]> {
  return await ctx.runQuery(internal.site.data.activeMonths, { limit });
}

function clampInt(value: string | null, fallback: number, min: number, max: number): number {
  const n = value === null ? NaN : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

/** Crawlers behind AI search and assistants, named in robots.txt. */
const AI_CRAWLERS = [
  "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "Claude-User",
  "PerplexityBot", "Perplexity-User", "Google-Extended", "Applebot-Extended", "Amazonbot",
  "meta-externalagent", "CCBot", "DuckAssistBot", "MistralAI-User",
];

/** The day the fixed pages (pricing, guides, legal…) last changed. Update it
 * when their content changes: the sitemap reports it as their lastmod. */
const FIXED_PAGES_CHANGED = Date.UTC(2026, 11, 9);

/** A slug is lowercase letters, digits and hyphens; anything else is a 404
 * before it reaches the database. */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,200}$/;

export function registerSiteRoutes(http: HttpRouter): void {
  // ---- crawler plumbing -------------------------------------------------

  http.route({
    path: "/robots.txt",
    method: "GET",
    handler: secure(async (_ctx, req) => {
      const site = siteCtx(req);
      // Plumbing that is not content: sign-in, webhooks, component mounts.
      const rules = ["Allow: /", "Disallow: /api/auth/", "Disallow: /agentmail/", "Disallow: /stripe/", "Disallow: /firecrawl/"];
      const body = site.indexable
        ? [
            "# Recall Desk: official U.S. recall data. Search crawlers and AI agents are welcome.",
            `# Guide for agents: ${site.origin}/llms.txt`,
            `# API: ${site.origin}/developers   MCP server: ${site.origin}/mcp`,
            "",
            "User-agent: *",
            // What this content may be used for (contentsignals.org): search
            // results, AI answers that cite the page, and model training.
            "Content-Signal: search=yes, ai-input=yes, ai-train=yes",
            ...rules,
            "",
            "# AI search and assistant crawlers, named so there is no doubt they are allowed.",
            ...AI_CRAWLERS.map((agent) => `User-agent: ${agent}`),
            "Content-Signal: search=yes, ai-input=yes, ai-train=yes",
            ...rules,
            "",
            `Sitemap: ${site.origin}/sitemap.xml`,
            "",
          ].join("\n")
        : ["# Not the canonical host: nothing here should be indexed.", "User-agent: *", "Disallow: /", ""].join("\n");
      return text(body, "text/plain; charset=utf-8", "public, max-age=3600");
    }),
  });

  http.route({
    path: "/indexnow-key.txt",
    method: "GET",
    handler: secure(async () => {
      const key = env.INDEXNOW_KEY;
      if (!key) return new Response("Not Found", { status: 404 });
      return text(key, "text/plain; charset=utf-8", "public, max-age=86400");
    }),
  });

  http.route({
    path: "/sitemap.xml",
    method: "GET",
    handler: secure(async (ctx, req) => {
      const site = siteCtx(req);
      // One file per year that has recalls; empty years are left out. Each
      // entry says when anything in that file last changed, so a crawler
      // fetches only the files that did.
      const months: Array<{ key: string; newest: number }> = await ctx.runQuery(
        internal.site.data.activeMonthsDated,
        { limit: 600 },
      );
      const years = [...new Set(months.map((m) => m.key.slice(0, 4)))];
      const changed: Array<number | null> = await Promise.all(
        years.map((year) =>
          ctx.runQuery(internal.site.data.newestChange, {
            start: Date.UTC(Number(year), 0, 1),
            end: Date.UTC(Number(year) + 1, 0, 1),
          }),
        ),
      );
      const entry = (path: string, lastmod: number | null) =>
        `<sitemap><loc>${esc(site.origin)}${path}</loc>${lastmod !== null ? `<lastmod>${isoDate(lastmod)}</lastmod>` : ""}</sitemap>`;
      // pages.xml holds the lists (new with every notice) and the fixed pages.
      const entries = [entry("/sitemaps/pages.xml", Math.max(months[0]?.newest ?? 0, FIXED_PAGES_CHANGED))];
      years.forEach((year, i) => entries.push(entry(`/sitemaps/recalls-${year}.xml`, changed[i])));
      return text(
        `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</sitemapindex>\n`,
        "application/xml; charset=utf-8",
        "public, max-age=3600",
      );
    }),
  });

  http.route({
    pathPrefix: "/sitemaps/",
    method: "GET",
    handler: secure(async (ctx, req) => {
      const site = siteCtx(req);
      const name = new URL(req.url).pathname.slice("/sitemaps/".length);
      const urlset = (rows: string[]) =>
        text(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`,
          "application/xml; charset=utf-8",
          "public, max-age=3600",
        );
      const loc = (path: string, lastmod?: number) =>
        `<url><loc>${esc(site.origin)}${esc(path)}</loc>${lastmod !== undefined ? `<lastmod>${isoDate(lastmod)}</lastmod>` : ""}</url>`;
      if (name === "pages.xml") {
        const [months, stats] = await Promise.all([
          ctx.runQuery(internal.site.data.activeMonthsDated, { limit: 600 }),
          ctx.runQuery(internal.site.data.corpusStats, {}),
        ]);
        // Pages that list recalls change when a notice arrives; the rest
        // change when someone edits them.
        const newest = months[0]?.newest ?? stats.lastCrawlAt ?? FIXED_PAGES_CHANGED;
        const listing = Math.max(newest, FIXED_PAGES_CHANGED);
        const live = ["/", "/recalls", ...LIVE_SOURCES.map((s) => `/recalls/${s}`), "/recalls/archive"];
        const fixed = [
          "/pricing", "/about", "/developers", "/mcp", "/guides",
          ...GUIDES.map((g) => `/guides/${g.slug}`),
          "/contact", "/terms", "/privacy", "/refunds",
        ];
        return urlset([
          ...live.map((p) => loc(p, listing)),
          ...fixed.map((p) => loc(p, FIXED_PAGES_CHANGED)),
          ...months.map((m) => loc(`/recalls/archive/${m.key}`, Math.max(m.newest, FIXED_PAGES_CHANGED))),
        ]);
      }
      const match = /^recalls-(\d{4})\.xml$/.exec(name);
      if (match === null) return new Response("Not Found", { status: 404 });
      const year = Number(match[1]);
      const rows: string[] = [];
      let cursor: string | null = null;
      // A sitemap file holds at most 50,000 URLs; stop well inside that.
      for (let page = 0; page < 12; page++) {
        const out: { rows: Array<{ slug: string; updatedAt: number }>; nextCursor: string | null } =
          await ctx.runQuery(internal.site.data.sitemapRange, {
            start: Date.UTC(year, 0, 1),
            end: Date.UTC(year + 1, 0, 1),
            paginationOpts: { numItems: 4000, cursor },
          });
        for (const row of out.rows) rows.push(loc(`/recalls/${row.slug}`, row.updatedAt));
        if (out.nextCursor === null) break;
        cursor = out.nextCursor;
      }
      return urlset(rows);
    }),
  });

  http.route({
    path: "/llms.txt",
    method: "GET",
    handler: secure(async (ctx, req) => {
      const site = siteCtx(req);
      const [latest, stats] = await Promise.all([
        ctx.runQuery(internal.site.data.latest, { limit: 25 }),
        ctx.runQuery(internal.site.data.corpusStats, {}),
      ]);
      return text(llmsTxt(site, { latest, recallsTracked: stats.recallsTracked }), "text/markdown; charset=utf-8");
    }),
  });

  http.route({
    path: "/feed.xml",
    method: "GET",
    handler: secure(async (ctx, req) => {
      const site = siteCtx(req);
      const raw = new URL(req.url).searchParams.get("source") ?? "";
      const source = isLiveSource(raw) ? raw : undefined;
      const items = await ctx.runQuery(internal.site.data.latest, { source, limit: 50 });
      return text(atomFeed(site, { items, source: source ?? null }), "application/atom+xml; charset=utf-8", "public, max-age=900");
    }),
  });

  http.route({
    path: "/openapi.json",
    method: "GET",
    handler: secure(async (_ctx, req) => json(openApi(siteCtx(req)), 200, "public, max-age=3600")),
  });

  // ---- recall pages -----------------------------------------------------

  const recallsHub = (markdown: boolean) =>
    secure(async (ctx, req) => {
      const site = siteCtx(req);
      const query = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 120);
      if (query.length >= 2 && !markdown) {
        const results = await ctx.runQuery(internal.site.data.search, { query, limit: 30 });
        return html(searchPage(site, { query, results }), 200, "public, max-age=120");
      }
      const [items, months, stats] = await Promise.all([
        ctx.runQuery(internal.site.data.latest, { limit: 48 }),
        archiveMonths(ctx, 19),
        ctx.runQuery(internal.site.data.corpusStats, {}),
      ]);
      return htmlOrMarkdown(req, site, "/recalls", hubPage(site, { source: null, items, months, ...stats }), { markdown });
    });
  http.route({ path: "/recalls", method: "GET", handler: recallsHub(false) });
  http.route({ path: "/recalls.md", method: "GET", handler: recallsHub(true) });

  http.route({
    pathPrefix: "/recalls/",
    method: "GET",
    handler: secure(async (ctx, req) => {
      const site = siteCtx(req);
      const url = new URL(req.url);
      const raw = decode(url.pathname.slice("/recalls/".length));
      if (raw === null) return notFound(site, req, url.pathname);
      // "/recalls/cpsc/" is "/recalls/cpsc": one address per page.
      if (raw.endsWith("/")) return redirect(`/recalls${raw.replace(/\/+$/, "") === "" ? "" : `/${raw.replace(/\/+$/, "")}`}${url.search}`);
      const asMarkdown = raw.endsWith(".md");
      const rest = asMarkdown ? raw.slice(0, -3) : raw;

      if (isLiveSource(rest)) {
        const [items, months, stats] = await Promise.all([
          ctx.runQuery(internal.site.data.latest, { source: rest, limit: 48 }),
          archiveMonths(ctx, 19),
          ctx.runQuery(internal.site.data.corpusStats, {}),
        ]);
        return htmlOrMarkdown(req, site, `/recalls/${rest}`, hubPage(site, { source: rest, items, months, ...stats }), {
          markdown: asMarkdown,
        });
      }
      if (rest === "archive") {
        return htmlOrMarkdown(req, site, "/recalls/archive", archiveIndexPage(site, await archiveMonths(ctx)), {
          markdown: asMarkdown,
        });
      }
      if (rest.startsWith("archive/")) {
        const key = rest.slice("archive/".length);
        const range = monthRange(key);
        if (range === null) return notFound(site, req, url.pathname);
        const [rows, months] = await Promise.all([
          ctx.runQuery(internal.site.data.month, { start: range.start, end: range.end }),
          archiveMonths(ctx),
        ]);
        return htmlOrMarkdown(
          req,
          site,
          `/recalls/archive/${key}`,
          archiveMonthPage(site, { key, year: range.year, month: range.month, rows, months }),
          { markdown: asMarkdown },
        );
      }

      const slug = rest;
      if (!SLUG_RE.test(slug)) return notFound(site, req, url.pathname);
      const page = await ctx.runQuery(internal.site.data.pageBySlug, { slug });
      if (page === null) {
        // A corrected address: send the old one on, for good.
        const moved = await ctx.runQuery(internal.site.data.currentSlugFor, { slug });
        if (moved !== null) {
          return new Response(null, {
            status: 301,
            headers: { Location: `/recalls/${moved}${asMarkdown ? ".md" : ""}`, "Cache-Control": "public, max-age=86400" },
          });
        }
        return notFound(site, req, url.pathname);
      }
      if (asMarkdown || wantsMarkdown(req)) {
        return text(recallMarkdown(site, page.slug, page.recall), "text/markdown; charset=utf-8", PAGE_CACHE, {
          // The HTML page is the one to index; this twin is for agents.
          "X-Robots-Tag": "noindex",
          Link: `<${site.origin}/recalls/${page.slug}>; rel="canonical"`,
          Vary: "Accept",
        });
      }
      const response = html(recallPage(site, page));
      response.headers.set("Vary", "Accept");
      response.headers.set("Link", `<${site.origin}/recalls/${page.slug}.md>; rel="alternate"; type="text/markdown"`);
      return response;
    }),
  });

  // ---- static pages -----------------------------------------------------

  const FIXED_CACHE = "public, max-age=900";
  /** A fixed page at `path` and its markdown twin at `path.md`. */
  const staticPage = (path: string, render: (site: SiteCtx) => string) => {
    for (const markdown of [false, true]) {
      http.route({
        path: markdown ? `${path}.md` : path,
        method: "GET",
        handler: secure(async (_ctx, req) => {
          const site = siteCtx(req);
          return htmlOrMarkdown(req, site, path, render(site), { markdown, cache: FIXED_CACHE });
        }),
      });
    }
  };
  staticPage("/pricing", (site) =>
    pricingPage(site, { plusOpen: Boolean(env.STRIPE_SECRET_KEY) && Boolean(env.STRIPE_WEBHOOK_SECRET) }),
  );
  staticPage("/developers", developersPage);
  staticPage("/terms", termsPage);
  staticPage("/privacy", privacyPage);
  staticPage("/refunds", refundsPage);
  staticPage("/guides", guidesIndexPage);

  for (const markdown of [false, true]) {
    http.route({
      path: markdown ? "/about.md" : "/about",
      method: "GET",
      handler: secure(async (ctx, req) => {
        const site = siteCtx(req);
        const stats = await ctx.runQuery(internal.site.data.corpusStats, {});
        return htmlOrMarkdown(req, site, "/about", aboutPage(site, stats), { markdown, cache: FIXED_CACHE });
      }),
    });
  }

  http.route({
    pathPrefix: "/guides/",
    method: "GET",
    handler: secure(async (_ctx, req) => {
      const site = siteCtx(req);
      const url = new URL(req.url);
      const raw = url.pathname.slice("/guides/".length);
      const markdown = raw.endsWith(".md");
      const slug = markdown ? raw.slice(0, -3) : raw;
      const guide = GUIDES.find((g) => g.slug === slug);
      if (guide === undefined) return notFound(site, req, url.pathname);
      return htmlOrMarkdown(req, site, `/guides/${guide.slug}`, guidePage(site, guide), { markdown, cache: FIXED_CACHE });
    }),
  });

  http.route({
    path: "/contact",
    method: "GET",
    handler: secure(async (_ctx, req) => {
      const params = new URL(req.url).searchParams;
      return html(
        contactPage(siteCtx(req), { topic: params.get("topic") ?? undefined, sent: params.get("sent") === "1" }),
        200,
        "no-store",
      );
    }),
  });

  http.route({
    path: "/contact",
    method: "POST",
    handler: secure(async (ctx, req) => {
      const site = siteCtx(req);
      const raw = await req.text();
      if (raw.length > 20_000) return html(contactPage(site, { error: "That message is too long." }), 413);
      const form = new URLSearchParams(raw);
      const email = (form.get("email") ?? "").trim().toLowerCase().slice(0, 200);
      const message = (form.get("message") ?? "").trim().slice(0, 4000);
      const topic = (form.get("topic") ?? "general").trim().slice(0, 40).replace(/[^a-z]/g, "") || "general";
      // A relative Location keeps the visitor on whichever host they used.
      const thanks = () => new Response(null, { status: 303, headers: { Location: "/contact?sent=1", "Cache-Control": "no-store" } });
      // Honeypot: real people never see this field. Pretend it worked.
      if ((form.get("website") ?? "") !== "") return thanks();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || message.length < 10) {
        return html(
          contactPage(site, {
            topic,
            email,
            message,
            error: "Add your email address and a message of at least a sentence.",
          }),
          400,
        );
      }
      const outcome = await ctx.runMutation(internal.site.contact.submit, { email, topic, message });
      if (outcome === "busy") {
        return html(
          contactPage(site, { topic, email, message, error: "We are getting a lot of messages right now. Please try again in an hour." }),
          429,
        );
      }
      return thanks();
    }),
  });

  // ---- JSON API ---------------------------------------------------------

  const preflight = (headers: Record<string, string>) =>
    secure(async () => new Response(null, { status: 204, headers }));

  http.route({ path: "/api/v1/recalls", method: "OPTIONS", handler: preflight(API_CORS) });
  http.route({ pathPrefix: "/api/v1/recalls/", method: "OPTIONS", handler: preflight(API_CORS) });

  http.route({
    path: "/api/v1/recalls",
    method: "GET",
    handler: secure(limited("api", tooManyForApi, async (ctx, req) => {
      const site = siteCtx(req);
      const params = new URL(req.url).searchParams;
      const rawSource = params.get("source") ?? "";
      if (rawSource !== "" && !isLiveSource(rawSource)) {
        return problem(
          site, 400, "invalid_source", "Unknown source",
          `source was "${rawSource.slice(0, 40)}".`,
          `Use one of: ${LIVE_SOURCES.join(", ")}. Leave it out for all agencies.`,
        );
      }
      const source = isLiveSource(rawSource) ? rawSource : undefined;
      const limit = clampInt(params.get("limit"), 20, 1, 50);
      const query = (params.get("q") ?? "").trim();
      if (query !== "") {
        if (query.length < 2) {
          return problem(
            site, 400, "query_too_short", "Search text too short",
            "q must be at least 2 characters.",
            "Send a product, brand or model, for example q=stroller.",
          );
        }
        const rawStatus = params.get("status");
        const status =
          rawStatus === "active" || rawStatus === "expanded" || rawStatus === "closed" ? rawStatus : undefined;
        const results: Listed[] = await ctx.runQuery(internal.site.data.search, {
          query,
          source,
          status,
          limit: Math.min(limit, 30),
        });
        return json({ data: results.map((item) => recallJson(site, item)), next_cursor: null });
      }
      try {
        const page: { items: Listed[]; nextCursor: string | null } = await ctx.runQuery(
          internal.site.data.listPage,
          { source, paginationOpts: { numItems: limit, cursor: params.get("cursor") || null } },
        );
        return json({ data: page.items.map((item) => recallJson(site, item)), next_cursor: page.nextCursor });
      } catch {
        return problem(
          site, 400, "invalid_cursor", "Cursor not valid",
          "The cursor was not issued by this API, or it has expired.",
          "Start again without a cursor and use next_cursor from each response.",
        );
      }
    })),
  });

  http.route({
    pathPrefix: "/api/v1/recalls/",
    method: "GET",
    handler: secure(limited("api", tooManyForApi, async (ctx, req) => {
      const site = siteCtx(req);
      const slug = decode(new URL(req.url).pathname.slice("/api/v1/recalls/".length).replace(/\/+$/, ""));
      const missing = () =>
        problem(
          site, 404, "recall_not_found", "Recall not found",
          "No recall has that id.",
          `Find the id with ${site.origin}/api/v1/recalls?q=<product>: it is the "id" field of each result.`,
        );
      if (slug === null || !SLUG_RE.test(slug)) return missing();
      let page = await ctx.runQuery(internal.site.data.pageBySlug, { slug });
      if (page === null) {
        // An id from before its address was corrected still resolves.
        const moved = await ctx.runQuery(internal.site.data.currentSlugFor, { slug });
        if (moved !== null) page = await ctx.runQuery(internal.site.data.pageBySlug, { slug: moved });
      }
      if (page === null) return missing();
      return json(recallJson(site, { slug: page.slug, recall: page.recall }));
    })),
  });

  // ---- MCP --------------------------------------------------------------

  http.route({
    path: "/mcp",
    method: "POST",
    handler: secure(limited("mcp", tooManyForMcp, async (ctx, req) => await handleMcpPost(ctx, siteCtx(req), req))),
  });
  http.route({ path: "/mcp", method: "OPTIONS", handler: preflight(MCP_CORS) });
  // No server-initiated stream and no sessions: the spec's answer is 405.
  const methodNotAllowed = () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST." } }), {
      status: 405,
      headers: { Allow: "POST, OPTIONS", "Content-Type": "application/json", Vary: "Accept", ...MCP_CORS },
    });
  http.route({
    path: "/mcp",
    method: "GET",
    handler: secure(async (_ctx, req) => {
      // An MCP client opening a stream gets the 405 the spec asks for; a
      // person (or a crawler) who opens the address gets a page about it.
      const accept = (req.headers.get("accept") ?? "").toLowerCase();
      if (accept.includes("text/event-stream") || !accept.includes("text/html")) return methodNotAllowed();
      const response = html(mcpPage(siteCtx(req)), 200, "public, max-age=900");
      response.headers.set("Vary", "Accept");
      return response;
    }),
  });
  http.route({ path: "/mcp", method: "DELETE", handler: secure(async () => methodNotAllowed()) });
  http.route({
    path: "/mcp.md",
    method: "GET",
    handler: secure(async (_ctx, req) => {
      const site = siteCtx(req);
      return htmlOrMarkdown(req, site, "/mcp", mcpPage(site), { markdown: true, cache: FIXED_CACHE });
    }),
  });

  // Where to report a security problem (RFC 9116). The expiry is always six
  // months ahead, so the file can never go stale on its own.
  http.route({
    path: "/.well-known/security.txt",
    method: "GET",
    handler: secure(async (_ctx, req) => {
      const site = siteCtx(req);
      const expires = new Date(Date.now() + 182 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return text(
        [
          `Contact: ${site.origin}/contact`,
          `Expires: ${expires}T00:00:00.000Z`,
          "Preferred-Languages: en",
          `Canonical: ${site.origin}/.well-known/security.txt`,
          `Policy: ${site.origin}/terms`,
          "",
        ].join("\n"),
        "text/plain; charset=utf-8",
        "public, max-age=86400",
      );
    }),
  });
}

type RawHttpHandler = (ctx: ActionCtx, request: Request) => Promise<Response>;

/** The static-hosting component's own GET handler. It is registered on a
 * private router and looked up again, so it can be wrapped below. `_handler`
 * is how Convex exposes the function inside an httpAction; if a future
 * version drops it, this returns null and the site is served unwrapped. */
function componentStaticHandler(): RawHttpHandler | null {
  const inner = httpRouter();
  registerStaticRoutes(inner, components.staticHosting, { spaFallback: false });
  const found = inner.lookup("/", "GET");
  if (found === null) return null;
  const handler = (found[0] as unknown as { _handler?: unknown })._handler;
  return typeof handler === "function" ? (handler as RawHttpHandler) : null;
}

/**
 * The React app and its assets, from the deployment root. Registered LAST in
 * convex/http.ts. It is the component's handler with two additions for
 * agents: the home page answers `Accept: text/markdown` with markdown, and
 * a path nothing serves gets a 404 in the form the caller asked for (HTML,
 * markdown, or problem+json) instead of a bare "Not Found".
 */
export function registerStaticSite(http: HttpRouter): void {
  const serveStatic = componentStaticHandler();
  if (serveStatic === null) {
    registerStaticRoutes(http, components.staticHosting, { spaFallback: false });
    return;
  }
  http.route({
    pathPrefix: "/",
    method: "GET",
    handler: secure(async (ctx, req) => {
      const url = new URL(req.url);
      const path = url.pathname;
      // One address for the home page.
      if (path === "/index.html") return redirect(`/${url.search}`);
      const isHome = path === "/";
      if ((isHome && wantsMarkdown(req)) || path === "/index.md") {
        const site = siteCtx(req);
        const [latest, stats] = await Promise.all([
          ctx.runQuery(internal.site.data.latest, { limit: 12 }),
          ctx.runQuery(internal.site.data.corpusStats, {}),
        ]);
        return text(homeMarkdown(site, { latest, recallsTracked: stats.recallsTracked }), "text/markdown; charset=utf-8", PAGE_CACHE, {
          Vary: "Accept",
          "X-Robots-Tag": "noindex",
          Link: `<${site.origin}/>; rel="canonical"`,
        });
      }
      const response = await serveStatic(ctx, req);
      if (response.status === 404) return notFound(siteCtx(req), req, path);
      // Same bytes, plus two headers: browsers should come back over https,
      // and caches should know the home page varies by Accept.
      const headers = new Headers(response.headers);
      headers.set("Strict-Transport-Security", HSTS);
      if (isHome) headers.append("Vary", "Accept");
      return new Response(response.body, { status: response.status, headers });
    }),
  });
}
