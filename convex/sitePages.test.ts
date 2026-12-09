/// <reference types="vite/client" />
import workpool from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { fetchAndMapCpsc, hashed } from "./crawl/cpsc";
import schema from "./schema";
import { homeMarkdown, llmsTxt, recallJson, recallLine } from "./site/api";
import { recallMarkdown, recallPage } from "./site/pages";

// convex-test resolves function modules relative to the convex/ directory,
// so this file lives at its root rather than beside the code in site/.
const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function doc(overrides: Record<string, unknown> = {}) {
  return {
    source: "cpsc" as const,
    sourceId: "10949",
    url: "https://cpsc.gov/Recalls/2026/example",
    title: "Acme Recalls Example Strollers Due to Fall Hazard",
    description: "This recall involves the example stroller.",
    brandNames: ["Acme Co."],
    productDesc: "Acme Example Stroller (model X1)",
    upcs: ["012345678905"],
    hazard: "The stroller can collapse. It poses a fall hazard.",
    remedySummary: "Stop using and contact Acme.",
    remedyOptions: ["Refund"],
    publishedAt: Date.UTC(2026, 10, 3),
    contentHash: "hash-a",
    ...overrides,
  };
}

const pages = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => await ctx.db.query("recallPages").collect());

test("a crawled recall gets its public page in the same write, and the slug survives a title change", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [doc()] });
  let rows = await pages(t);
  expect(rows).toHaveLength(1);
  const slug = rows[0].slug;
  expect(slug).toBe("acme-recalls-example-strollers-cpsc-10949");
  expect(rows[0]).toMatchObject({ source: "cpsc", status: "active", publishedAt: Date.UTC(2026, 10, 3) });
  const firstUpdatedAt = rows[0].updatedAt;

  // Re-crawling identical content leaves the page row alone.
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [doc()] });
  rows = await pages(t);
  expect(rows).toHaveLength(1);
  expect(rows[0].updatedAt).toBe(firstUpdatedAt);

  // The agency rewrites the headline: same URL, new title, newer lastmod.
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 60_000);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [doc({ title: "Acme Expands Recall of Example Strollers", contentHash: "hash-b" })],
  });
  vi.useRealTimers();
  rows = await pages(t);
  expect(rows).toHaveLength(1);
  expect(rows[0].slug).toBe(slug);
  expect(rows[0].title).toBe("Acme Expands Recall of Example Strollers");
  expect(rows[0].status).toBe("expanded");
  expect(rows[0].updatedAt).toBeGreaterThan(firstUpdatedAt);

  // The page, the board and the API all resolve it by that slug.
  const page = await t.query(internal.site.data.pageBySlug, { slug });
  expect(page!.recall.title).toBe("Acme Expands Recall of Example Strollers");
  const board = await t.query(api.board.recent, { paginationOpts: { numItems: 5, cursor: null } });
  expect(board.page.map((p) => p.slug)).toEqual([slug]);
  expect(await t.query(internal.site.data.pageBySlug, { slug: "nope-cpsc-1" })).toBeNull();
});

test("two recalls whose headlines and numbers slugify alike still get different URLs", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [doc({ sourceId: "F 12", contentHash: "a" }), doc({ sourceId: "F-12", contentHash: "b" })],
  });
  const slugs = (await pages(t)).map((r) => r.slug).sort();
  expect(new Set(slugs).size).toBe(2);
  expect(slugs[0]).toBe("acme-recalls-example-strollers-cpsc-f-12");
  expect(slugs[1]).toBe("acme-recalls-example-strollers-cpsc-f-12-2");
});

test("the backfill gives older recalls a page once and is safe to run again", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const { contentHash, ...rest } = doc();
    await ctx.db.insert("recalls", { ...rest, contentHash, lastSeenAt: 1, status: "closed" });
  });
  expect(await pages(t)).toHaveLength(0);
  const first = await t.mutation(internal.site.data.backfillRecallPagesBatch, { cursor: null });
  expect(first).toMatchObject({ created: 1, nextCursor: null });
  const again = await t.mutation(internal.site.data.backfillRecallPagesBatch, { cursor: null });
  expect(again.created).toBe(0);
  const rows = await pages(t);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: "closed", updatedAt: Date.UTC(2026, 10, 3) });
});

test("new and changed pages are pinged to IndexNow only where the key and the public origin are set", async () => {
  const scheduled = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());

  const quiet = convexTest(schema, modules);
  await quiet.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [doc()] });
  expect(await scheduled(quiet)).toHaveLength(0);

  vi.stubEnv("INDEXNOW_KEY", "0123456789abcdef0123456789abcdef");
  vi.stubEnv("PUBLIC_ORIGIN", "https://www.recalldesk.store");
  const live = convexTest(schema, modules);
  await live.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [doc(), doc({ sourceId: "10950", title: "Second Recall", contentHash: "c" })],
  });
  let jobs = await scheduled(live);
  expect(jobs).toHaveLength(1);
  expect(jobs[0].name).toContain("indexnow");
  expect(jobs[0].args).toEqual([
    {
      paths: [
        "/recalls/acme-recalls-example-strollers-cpsc-10949",
        "/recalls/second-recall-cpsc-10950",
      ],
    },
  ]);
  // Unchanged content on the next crawl pings nothing more.
  await live.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [doc()] });
  jobs = await scheduled(live);
  expect(jobs).toHaveLength(1);
});

const hostile = {
  _id: "r1" as never,
  _creationTime: 1,
  source: "cpsc" as const,
  sourceId: "1<script>",
  url: "javascript:alert(1)",
  title: `Evil "Recall" </title><script>alert(1)</script>`,
  description: "<img src=x onerror=alert(2)>\n\nSecond paragraph & more",
  brandNames: [`Brand <b>bold</b>`],
  productDesc: `Thing </p><script>alert(3)</script>`,
  upcs: [`"><svg onload=alert(4)>`],
  hazard: "Hazard </script><script>alert(5)</script>.",
  remedySummary: "Call <a href='javascript:alert(6)'>us</a>",
  remedyOptions: ["Refund<script>"],
  remedyUrl: "data:text/html,<script>alert(7)</script>",
  consumerContact: "x@y.example <script>alert(8)</script>",
  imageUrl: `https://cpsc.gov/a.png" onerror="alert(9)`,
  imageCaption: `cap" onload="alert(10)`,
  unitsText: "About 5 <b>units</b>",
  publishedAt: Date.UTC(2026, 10, 3),
  lastSeenAt: Date.UTC(2026, 10, 4),
  contentHash: "h",
  status: "active" as const,
};

test("crawled text can never become markup, a script, or an unsafe link on a recall page", () => {
  const html = recallPage(
    { origin: "https://www.recalldesk.store", indexable: true },
    { slug: "evil-cpsc-1", updatedAt: 1, recall: hostile, related: [] },
  );
  // The only script elements are the two JSON-LD blocks the page itself writes.
  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  expect(scripts).toEqual(['<script type="application/ld+json">', '<script type="application/ld+json">']);
  expect(html.match(/<\/script>/g)).toHaveLength(2);
  // No attribute was broken out of: look at every REAL tag, drop its quoted
  // attribute values, and what is left must hold no event-handler attribute.
  // (The words "onerror=" do appear on the page, as escaped text.)
  const realTags = html.match(/<[a-zA-Z][^>]*>/g) ?? [];
  expect(realTags.length).toBeGreaterThan(50);
  for (const tag of realTags) {
    expect(tag.replace(/"[^"]*"/g, '""'), tag).not.toMatch(/\son[a-z]+\s*=/i);
  }
  // No dangerous scheme became a link or an image source, and no injected element exists.
  expect(html).not.toMatch(/(href|src)="\s*(javascript|data|vbscript):/i);
  expect(html).not.toContain("<img src=x");
  expect(html).not.toContain("<svg onload"); // the page's own logo is an <svg>, so be specific
  expect(html).not.toContain("<b>bold</b>");
  // Both JSON-LD blocks still parse.
  for (const block of html.match(/<script type="application\/ld\+json">(.*?)<\/script>/gs) ?? []) {
    expect(() => JSON.parse(block.replace(/^<script[^>]*>|<\/script>$/g, ""))).not.toThrow();
  }
  // The text itself is still there, escaped.
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("the markdown twin carries the same facts and never an unsafe link", () => {
  const md = recallMarkdown({ origin: "https://www.recalldesk.store", indexable: true }, "evil-cpsc-1", hostile);
  expect(md).toContain("- Recall Desk page: https://www.recalldesk.store/recalls/evil-cpsc-1");
  expect(md).not.toMatch(/Official notice: javascript:/);
  expect(md).not.toMatch(/remedy page: data:/);
});

test("crawled text in markdown can not open a link or a tag of its own", () => {
  const site = { origin: "https://www.recalldesk.store", indexable: true };
  const sneaky = {
    ...hostile,
    title: "Evil](https://evil.example) [click",
    hazard: "See [the fix](https://evil.example/fix) <script>alert(1)</script>",
    remedyOptions: ["Refund](https://evil.example)"],
  };
  const outputs = [
    recallMarkdown(site, "evil-cpsc-1", sneaky),
    recallLine(site, { slug: "evil-cpsc-1", recall: sneaky }),
    llmsTxt(site, { latest: [{ slug: "evil-cpsc-1", recall: sneaky }], recallsTracked: 1 }),
    homeMarkdown(site, { latest: [{ slug: "evil-cpsc-1", recall: sneaky }], recallsTracked: 1 }),
  ];
  for (const md of outputs) {
    // Every markdown link target in the output is on our own origin or a known official site.
    const targets = [...md.matchAll(/(?<!\\)\]\((https?:[^)\s]+)\)/g)].map((m) => new URL(m[1]).host);
    expect(targets.every((host) => host === "www.recalldesk.store" || host === "www.rfc-editor.org"), targets.join(",")).toBe(true);
    expect(md).not.toContain("<script>");
  }
});

test("the contact form stores every message but cannot be used to drain the daily email allowance", async () => {
  const t = convexTest(schema, modules);
  // Ten messages already forwarded today.
  await t.run(async (ctx) => {
    for (let i = 0; i < 10; i++) {
      await ctx.db.insert("contactMessages", {
        email: `p${i}@example.org`, topic: "general", message: "hello there", forwardedAt: Date.now(),
      });
    }
  });
  expect(await t.query(internal.site.contact.forwardedToday, {})).toBe(10);
  vi.stubEnv("SUPPORT_FORWARD_TO", "owner@four30.co");
  vi.stubEnv("AGENTMAIL_OTP_INBOX_ID", "inbox@agentmail.to");
  vi.stubEnv("ALLOWED_RECIPIENTS", "owner@four30.co");
  const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  try {
    const id = await t.run(async (ctx) =>
      await ctx.db.insert("contactMessages", { email: "late@example.org", topic: "billing", message: "the eleventh message today" }),
    );
    await t.action(internal.site.contact.forward, { id });
    const stored = await t.run(async (ctx) => await ctx.db.get("contactMessages", id));
    expect(stored!.forwardedAt).toBeUndefined();
    expect(stored!.forwardError).toMatch(/daily forward limit/);
    expect(fetchSpy).not.toHaveBeenCalled(); // no email was sent
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the contact form's hourly brake answers busy instead of storing without limit", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (let i = 0; i < 61; i++) {
      await ctx.db.insert("contactMessages", { email: `p${i}@example.org`, topic: "general", message: "hello there" });
    }
  });
  const outcome = await t.mutation(internal.site.contact.submit, {
    email: "one-more@example.org", topic: "general", message: "is anyone there?",
  });
  expect(outcome).toBe("busy");
  expect(await t.run(async (ctx) => (await ctx.db.query("contactMessages").collect()).length)).toBe(61);
});

test("one address repeating itself is slowed down without closing the form to anyone else", async () => {
  const t = convexTest(schema, modules);
  const send = (email: string) =>
    t.mutation(internal.site.contact.submit, { email, topic: "general", message: "hello, a question" });
  for (let i = 0; i < 5; i++) expect(await send("same@example.org")).toBe("ok");
  expect(await send("same@example.org")).toBe("busy");
  expect(await send("someone-else@example.org")).toBe("ok");
});

test("the archive lists only months that have recalls, newest first, however sparse the old data is", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [
      doc({ sourceId: "a", contentHash: "a", publishedAt: Date.UTC(2026, 11, 3) }),
      doc({ sourceId: "b", contentHash: "b", publishedAt: Date.UTC(2026, 11, 28, 23, 59) }),
      doc({ sourceId: "c", contentHash: "c", publishedAt: Date.UTC(2026, 10, 30) }),
      doc({ sourceId: "d", contentHash: "d", publishedAt: Date.UTC(2014, 1, 1) }),
      doc({ sourceId: "e", contentHash: "e", publishedAt: Date.UTC(1998, 6, 15) }),
    ],
  });
  expect(await t.query(internal.site.data.activeMonths, { limit: 600 })).toEqual([
    "2026-12", "2026-11", "2014-02", "1998-07",
  ]);
  expect(await t.query(internal.site.data.activeMonths, { limit: 2 })).toEqual(["2026-12", "2026-11"]);
  const december = await t.query(internal.site.data.month, { start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
  expect(december.map((r) => r.slug.slice(-1)).sort()).toEqual(["a", "b"]);
  expect(await t.query(internal.site.data.activeMonths, { limit: 5 })).not.toContain("2020-01");
});

test("an empty corpus has no archive months", async () => {
  const t = convexTest(schema, modules);
  expect(await t.query(internal.site.data.activeMonths, { limit: 600 })).toEqual([]);
});

test("a corrected address keeps its old one as a redirect target, and correcting twice changes nothing", async () => {
  const t = convexTest(schema, modules);
  // A page stamped under the old rules, which cut "Dr. Praeger's…" down to "Dr".
  const recallId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("recalls", {
      source: "fda", sourceId: "F-0694-2025", url: "https://www.fda.gov/safety/recalls",
      title: "Dr. Praeger's California Veggie Burgers, 10 oz…", description: "", brandNames: ["Dr. Praeger's Sensible Foods"],
      productDesc: "Dr. Praeger's California Veggie Burgers, 10 oz box", upcs: [], hazard: "Class II — undeclared milk.",
      remedySummary: "", remedyOptions: [], publishedAt: Date.UTC(2025, 2, 1), lastSeenAt: 1, contentHash: "h", status: "active",
    });
    await ctx.db.insert("recallPages", {
      recallId: id, slug: "dr-recalled-by-dr-praegers-sensible-foods-fda-f-0694-2025", source: "fda",
      title: "x", status: "active", publishedAt: Date.UTC(2025, 2, 1), updatedAt: 1,
    });
    return id;
  });
  const drift = await t.query(internal.site.data.slugDrift, { cursor: null });
  expect(drift.drifted).toHaveLength(1);

  expect(await t.mutation(internal.site.data.restampDriftedBatch, { cursor: null })).toMatchObject({ restamped: 1 });
  const fresh = "dr-praegers-california-veggie-burgers-fda-f-0694-2025";
  const rows = await pages(t);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ slug: fresh, recallId });
  // The stored title is brought in line with the headline people see.
  expect(rows[0].title).toBe("Dr. Praeger's California Veggie Burgers recalled by Dr. Praeger's Sensible Foods");
  // The old address resolves to the new one; an address that never existed resolves to nothing.
  expect(await t.query(internal.site.data.currentSlugFor, { slug: "dr-recalled-by-dr-praegers-sensible-foods-fda-f-0694-2025" })).toBe(fresh);
  expect(await t.query(internal.site.data.currentSlugFor, { slug: "never-was-fda-1" })).toBeNull();
  expect(await t.query(internal.site.data.pageBySlug, { slug: fresh })).not.toBeNull();
  // Idempotent.
  expect(await t.mutation(internal.site.data.restampDriftedBatch, { cursor: null })).toMatchObject({ restamped: 0, retitled: 0 });
  expect((await t.query(internal.site.data.slugDrift, { cursor: null })).drifted).toHaveLength(0);
  expect(await t.run(async (ctx) => (await ctx.db.query("recallSlugAliases").collect()).length)).toBe(1);
});

// ---- one notice, one page ---------------------------------------------------

const SITE = { origin: "https://www.recalldesk.store", indexable: true };
const titleTag = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";

test("a second record for the same notice is not a second page, whichever arrives first", async () => {
  const t = convexTest(schema, modules);
  const day = Date.UTC(2026, 8, 17);
  const headline = "Char-Broil Recalls Bistro Pro Electric Grills Due to Risk of Electric Shock";
  // Real pair (CPSC records 10986 and 10989): the same notice address, once
  // without "www.", and the second record has no hazard text.
  const full = doc({
    sourceId: "10986", title: headline, publishedAt: day, contentHash: "full",
    url: "https://cpsc.gov/Recalls/2026/Char-Broil-Recalls-Bistro-Pro-Electric-Grills-Due-to-Risk-of-Electric-Shock",
  });
  const bare = doc({
    sourceId: "10989", title: headline, publishedAt: day, contentHash: "bare", hazard: "",
    url: "https://www.cpsc.gov/Recalls/2026/Char-Broil-Recalls-Bistro-Pro-Electric-Grills-Due-to-Risk-of-Electric-Shock",
  });
  // A different notice on the same day stays a page of its own.
  const other = doc({ sourceId: "10987", publishedAt: day, contentHash: "other", url: "https://www.cpsc.gov/Recalls/2026/Another-Notice" });

  // The bare copy arrives first and is, for the moment, the only record.
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [bare] });
  expect(await t.query(internal.site.data.latest, { limit: 10 })).toHaveLength(1);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [full, other] });

  const fullSlug = "char-broil-recalls-bistro-pro-electric-grills-cpsc-10986";
  const bareSlug = "char-broil-recalls-bistro-pro-electric-grills-cpsc-10989";
  const rows = await pages(t);
  expect(rows).toHaveLength(3);
  const fullRow = rows.find((r) => r.slug === fullSlug)!;
  const bareRow = rows.find((r) => r.slug === bareSlug)!;
  expect(fullRow.twinOf).toBeUndefined();
  expect(bareRow.twinOf).toBe(fullRow.recallId);

  // Every list has the notice once.
  const slugs = (items: Array<{ slug: string }>) => items.map((i) => i.slug).sort();
  const expected = [fullSlug, "acme-recalls-example-strollers-cpsc-10987"].sort();
  expect(slugs(await t.query(internal.site.data.latest, { limit: 10 }))).toEqual(expected);
  expect(slugs(await t.query(internal.site.data.latest, { source: "cpsc", limit: 10 }))).toEqual(expected);
  expect(slugs(await t.query(internal.site.data.month, { start: Date.UTC(2026, 8, 1), end: Date.UTC(2026, 9, 1) }))).toEqual(expected);
  expect(
    slugs((await t.query(internal.site.data.listPage, { paginationOpts: { numItems: 10, cursor: null } })).items),
  ).toEqual(expected);
  expect(
    slugs(
      (
        await t.query(internal.site.data.sitemapRange, {
          start: Date.UTC(2026, 0, 1), end: Date.UTC(2027, 0, 1), paginationOpts: { numItems: 100, cursor: null },
        })
      ).rows,
    ),
  ).toEqual(expected);
  expect(slugs((await t.query(api.board.recent, { paginationOpts: { numItems: 10, cursor: null } })).page)).toEqual(expected);
  expect((await t.query(internal.site.indexnow.slugPage, { cursor: null })).slugs.sort()).toEqual(expected);

  // The copy's address is not a page; it leads to the page that is kept.
  expect(await t.query(internal.site.data.pageBySlug, { slug: bareSlug })).toBeNull();
  expect(await t.query(internal.site.data.currentSlugFor, { slug: bareSlug })).toBe(fullSlug);
  expect(await t.query(internal.site.data.currentSlugFor, { slug: fullSlug })).toBeNull();
  const kept = await t.query(internal.site.data.pageBySlug, { slug: fullSlug });
  expect(kept!.recall.sourceId).toBe("10986");
  // The other notice is not listed as "related" twice either, and the copy never is.
  expect(kept!.related.map((r) => r.slug)).toEqual(["acme-recalls-example-strollers-cpsc-10987"]);
  // Neither page had its title changed on account of the copy.
  expect(kept!.sharesTitle).toBe(false);

  // Settling again changes nothing.
  const before = await pages(t);
  await t.action(internal.site.data.settlePageRows, {});
  expect(await pages(t)).toEqual(before);
});

test("two notices that would get the same title end with their own numbers, until one of them changes", async () => {
  const t = convexTest(schema, modules);
  const texas = (sourceId: string, overrides: Record<string, unknown> = {}) =>
    doc({
      source: "fsis", sourceId, contentHash: `h-${sourceId}`, publishedAt: Date.UTC(2014, 11, 27),
      url: `https://www.fsis.usda.gov/recalls-alerts/texas-firm-${sourceId}`,
      title: "Texas Firm Recalls Pork Products Due To Misbranding and Undeclared Allergens",
      hazard: "Misbranding, Unreported Allergens (High - Class I)", ...overrides,
    });
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [texas("089-2014")] });
  const slugA = "texas-firm-recalls-pork-products-fsis-089-2014";
  const slugB = "texas-firm-recalls-pork-products-fsis-090-2014";
  const page = async (slug: string) => (await t.query(internal.site.data.pageBySlug, { slug }))!;
  // Alone, it is dated.
  expect(titleTag(recallPage(SITE, await page(slugA)))).toBe("Texas Firm Recalls Pork Products (Dec 2014) | Recall Desk");

  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [texas("090-2014")] });
  expect(titleTag(recallPage(SITE, await page(slugA)))).toBe("Texas Firm Recalls Pork Products (FSIS 089-2014) | Recall Desk");
  expect(titleTag(recallPage(SITE, await page(slugB)))).toBe("Texas Firm Recalls Pork Products (FSIS 090-2014) | Recall Desk");

  // The agency rewrites the second headline: the first has the title to itself again.
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [texas("090-2014", { title: "Texas Firm Recalls Beef Products Due To Misbranding", contentHash: "h-new" })],
  });
  expect(titleTag(recallPage(SITE, await page(slugA)))).toBe("Texas Firm Recalls Pork Products (Dec 2014) | Recall Desk");
  expect(titleTag(recallPage(SITE, await page(slugB)))).toBe("Texas Firm Recalls Beef Products (Dec 2014) | Recall Desk");
});

test("rows stamped before these rules existed are settled by the maintenance pass", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: ["089-2014", "090-2014"].map((sourceId) =>
      doc({
        source: "fsis", sourceId, contentHash: sourceId, publishedAt: Date.UTC(2014, 11, 27),
        url: `https://www.fsis.usda.gov/recalls-alerts/${sourceId}`,
        title: "Texas Firm Recalls Pork Products Due To Misbranding and Undeclared Allergens",
      }),
    ),
  });
  // Put the rows back the way an older deployment left them.
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query("recallPages").collect()) {
      await ctx.db.patch("recallPages", row._id, { titleKey: undefined, sharesTitle: undefined });
    }
  });
  expect((await pages(t)).every((r) => r.sharesTitle === undefined)).toBe(true);
  expect(await t.action(internal.site.data.settlePageRows, {})).toEqual({ checked: 2, twins: 0, sharing: 2 });
  expect((await pages(t)).every((r) => r.sharesTitle === true)).toBe(true);
});

test("a CPSC page shows the printed recall number once it is read, and never the record id as one", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [doc()] });
  const slug = "acme-recalls-example-strollers-cpsc-10949";
  let page = (await t.query(internal.site.data.pageBySlug, { slug }))!;
  let html = recallPage(SITE, page);
  expect(html).not.toContain("Recall number");
  expect(html).toContain("CPSC record 10949, November 3, 2026.");
  expect(recallJson(SITE, page)).toMatchObject({ recall_number: null, source_record_id: "10949" });
  expect(recallMarkdown(SITE, slug, page.recall)).not.toContain("Recall number");
  const firstUpdatedAt = page.updatedAt;

  // The same notice again, now with its number: not a content change, but
  // the page did change.
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 60_000);
  const result = await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [doc({ recallNumber: "26-701" })] });
  vi.useRealTimers();
  expect(result).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 });
  expect(await t.run(async (ctx) => (await ctx.db.query("recallRevisions").collect()).length)).toBe(0);
  page = (await t.query(internal.site.data.pageBySlug, { slug }))!;
  expect(page.recall.recallNumber).toBe("26-701");
  expect(page.updatedAt).toBeGreaterThan(firstUpdatedAt);
  html = recallPage(SITE, page);
  expect(html).toContain("<dt>Recall number</dt><dd>26-701</dd>");
  expect(html).toContain("CPSC recall 26-701, November 3, 2026.");
  expect(html).not.toContain("record 10949");
  expect(recallJson(SITE, page)).toMatchObject({ recall_number: "26-701", source_record_id: "10949" });
  expect(recallMarkdown(SITE, slug, page.recall)).toContain("- Recall number: 26-701");
  expect(recallLine(SITE, page)).toContain("(CPSC 26-701, 2026-11-03, active)");

  // A later content change that arrives without the number keeps it.
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [doc({ hazard: "The stroller can collapse.", contentHash: "hash-c" })],
  });
  expect((await t.query(internal.site.data.pageBySlug, { slug }))!.recall.recallNumber).toBe("26-701");
});

test("a stored headline that names the wrong product is corrected, archived, and its address follows", async () => {
  const t = convexTest(schema, modules);
  workpool.register(t, "llmPool");
  // Real record 10818 as the data service sent it.
  const content = {
    source: "cpsc" as const,
    sourceId: "10818",
    url: "https://www.cpsc.gov/Recalls/2026/The-Black-Sheep-Fam-Recalls-Childrens-Pajamas-Due-to-Risk-of-Serious-Injury-or-Death-from-Burn-Hazard-Violates-Mandatory-Flammability-Standards-for-Childrens-Sleepwear",
    title:
      "Arctic Zone Titan Pro Coolers Recalled Due to Risk of Serious Injury or Death from Burn Hazard; Violates Mandatory Flammability Standards for Children's Sleepwear",
    description:
      "This recall involves The Black Sheep Fam Kids' Unisex Jogger Pajama Sets and Girls' Sleepshirts. The recalled pajamas were sold in various children's sizes, colors and prints.",
    brandNames: ["The Black Sheep Fam, of Kewaskum, Wisconsin"],
    productDesc: "Girls' Sleepshirt and Kids' Unisex Jogger Pajama Sets",
    upcs: [],
    hazard: "The recalled children's pajamas violate the mandatory flammability safety standard for children's sleepwear.",
    remedySummary: "Consumers should stop using the pajamas immediately and contact The Black Sheep Fam for a full refund.",
    remedyOptions: ["Refund"],
    publishedAt: Date.UTC(2026, 5, 11),
  };
  const fine = doc({ sourceId: "10817", contentHash: "fine", publishedAt: Date.UTC(2026, 5, 11) });
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: [await hashed(content), fine] });
  // Stored with the enrichment a detail scrape adds, which must survive.
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("recalls").collect()).find((r) => r.sourceId === "10818")!;
    await ctx.db.patch("recalls", row._id, { remedyUrl: "https://theblacksheepfam.com/pages/recall", detailScrapedAt: 5 });
  });
  const wrongSlug = "arctic-zone-titan-pro-coolers-recalled-cpsc-10818";
  expect(await t.query(internal.site.data.pageBySlug, { slug: wrongSlug })).not.toBeNull();

  const corrected =
    "The Black Sheep Fam Recalls Children's Pajamas Due to Risk of Serious Injury or Death from Burn Hazard; Violates Mandatory Flammability Standards for Children's Sleepwear";
  // Reporting only: nothing is written.
  const report = await t.action(internal.crawl.cpsc.reconcileStoredTitles, { apply: false });
  expect(report).toMatchObject({ checked: 2, applied: 0 });
  expect(report.fixes).toEqual([{ sourceId: "10818", from: content.title, to: corrected, hashReproduced: true }]);
  expect((await t.query(internal.site.data.pageBySlug, { slug: wrongSlug }))!.recall.title).toBe(content.title);

  expect(await t.action(internal.crawl.cpsc.reconcileStoredTitles, { apply: true })).toMatchObject({ applied: 1 });
  const stored = await t.run(async (ctx) => (await ctx.db.query("recalls").collect()).find((r) => r.sourceId === "10818")!);
  expect(stored.title).toBe(corrected);
  expect(stored).toMatchObject({ remedyUrl: "https://theblacksheepfam.com/pages/recall", detailScrapedAt: 5, status: "active" });
  // The hash is the one a fresh crawl of the corrected record computes.
  expect(stored.contentHash).toBe((await hashed({ ...content, title: corrected })).contentHash);
  // The superseded version is kept.
  const revisions = await t.run(async (ctx) => await ctx.db.query("recallRevisions").collect());
  expect(revisions).toHaveLength(1);
  expect(revisions[0].snapshot?.title).toBe(content.title);
  expect(revisions[0].diffSummary).toBe("Changed: title");

  // Its address is corrected by the address maintenance, with the old one redirecting.
  expect(await t.action(internal.site.data.restampDriftedSlugs, {})).toMatchObject({ restamped: 1 });
  const rightSlug = "the-black-sheep-fam-recalls-childrens-pajamas-cpsc-10818";
  const page = (await t.query(internal.site.data.pageBySlug, { slug: rightSlug }))!;
  // (The apostrophe is escaped in the HTML, as all crawled text is.)
  expect(titleTag(recallPage(SITE, page))).toBe("The Black Sheep Fam Recalls Children&#39;s Pajamas (Jun 2026)");
  expect(await t.query(internal.site.data.currentSlugFor, { slug: wrongSlug })).toBe(rightSlug);

  // Running it again finds nothing to do.
  expect(await t.action(internal.crawl.cpsc.reconcileStoredTitles, { apply: true })).toMatchObject({ applied: 0, fixes: [] });
});

// ---- the recall-number backfill, against a service having a bad day ----------

const serviceRecord = (id: number, number: string | null) => ({
  RecallID: id,
  RecallNumber: number,
  RecallDate: "2026-11-03T00:00:00",
  Title: "Acme Recalls Example Strollers Due to Fall Hazard",
  URL: `https://www.cpsc.gov/Recalls/2026/Acme-Recalls-Example-Strollers-Due-to-Fall-Hazard-${id}`,
  Description: "This recall involves the example stroller.",
  Products: [{ Name: "Acme Example Stroller", NumberOfUnits: "About 100" }],
  Manufacturers: [{ Name: "Acme Co." }],
  Hazards: [{ Name: "The stroller can collapse." }],
  Remedies: [{ Name: "Stop using and contact Acme." }],
  RemedyOptions: [{ Option: "Refund" }],
});

/**
 * Run something that waits on timers (the pauses between tries) without
 * waiting for real: the clock moves a second at a time, and real work such as
 * hashing gets a turn in between, until it settles. Five minutes of clock at
 * most, so the ten-minute retry it may schedule never fires here.
 */
const realTimeout = globalThis.setTimeout;
async function withClock<T>(start: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  let settled = false;
  const pending = start().finally(() => {
    settled = true;
  });
  for (let second = 0; second < 300 && !settled; second++) {
    await vi.advanceTimersByTimeAsync(1000);
    await new Promise((resolve) => realTimeout(resolve, 0));
  }
  return await pending;
}

test("the backfill gives stored CPSC rows their printed number and leaves a withdrawn record alone", async () => {
  const t = convexTest(schema, modules);
  workpool.register(t, "llmPool");
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: [
      doc({ sourceId: "20001", contentHash: "a", url: "https://www.cpsc.gov/Recalls/2026/A" }),
      doc({ sourceId: "20002", contentHash: "b", url: "https://www.cpsc.gov/Recalls/2026/B" }),
      // Other agencies are not asked about.
      doc({ source: "fsis", sourceId: "019-2026", contentHash: "c", url: "https://www.fsis.usda.gov/x" }),
    ],
  });
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const id = new URL(url).searchParams.get("RecallID")!;
    asked.push(id);
    // 20002 has been withdrawn by the service.
    return new Response(JSON.stringify(id === "20001" ? [serviceRecord(20001, "26701")] : []), { status: 200 });
  });
  // (withClock: the job spaces its requests out, and the test does not wait for that.)
  expect(await withClock(() => t.action(internal.crawl.cpsc.backfillRecallNumbers, {}))).toEqual({
    fetched: 2, numbered: 1, notFound: 1, done: true, waitingOnService: false,
  });
  vi.useRealTimers();
  expect(asked.sort()).toEqual(["20001", "20002"]);
  const numbers = await t.run(async (ctx) =>
    Object.fromEntries((await ctx.db.query("recalls").collect()).map((r) => [r.sourceId, r.recallNumber ?? null])),
  );
  expect(numbers).toEqual({ "20001": "26-701", "20002": null, "019-2026": null });
  // Run again: only the withdrawn record is still asked about, and nothing changes.
  asked.length = 0;
  expect(await withClock(() => t.action(internal.crawl.cpsc.backfillRecallNumbers, {}))).toMatchObject({
    numbered: 0, notFound: 1, done: true,
  });
  expect(asked).toEqual(["20002"]);
});

test("a service that answers some requests and not others still makes progress", async () => {
  const t = convexTest(schema, modules);
  // Three rows exactly as an earlier crawl stored them, before the number was read.
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify([20001, 20002, 20003].map((id) => serviceRecord(id, null))), { status: 200 }),
  );
  await t.mutation(internal.recalls.upsertBatchFromCrawl, { docs: (await fetchAndMapCpsc("2026-11-01")).docs });
  vi.stubGlobal("fetch", async (url: string) => {
    const id = new URL(url).searchParams.get("RecallID")!;
    // 20002 gets the service's error every time; the others are answered.
    return id === "20002"
      ? new Response(JSON.stringify([{ RecallID: 0, Title: "Error retrieving Recalls: The underlying provider failed on Open." }]), { status: 200 })
      : new Response(JSON.stringify([serviceRecord(Number(id), "26701")]), { status: 200 });
  });
  const outcome = await withClock(() => t.action(internal.crawl.cpsc.backfillRecallNumbers, {}));
  // Two got their number; the run is not "done", and it will come back for the third.
  expect(outcome).toEqual({ fetched: 2, numbered: 2, notFound: 0, done: false, waitingOnService: true });
  expect(await t.query(internal.crawl.cpsc.backfillsWaiting, {})).toBe(1);
  const numbers = await t.run(async (ctx) =>
    Object.fromEntries((await ctx.db.query("recalls").collect()).map((r) => [r.sourceId, r.recallNumber ?? null])),
  );
  expect(numbers).toEqual({ "20001": "26-701", "20002": null, "20003": "26-701" });
});

test("a failing service pauses the backfill with one retry waiting, however often it is started", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: ["20001", "20002", "20003", "20004", "20005", "20006"].map((sourceId) =>
      doc({ sourceId, contentHash: sourceId, url: `https://www.cpsc.gov/Recalls/2026/${sourceId}` }),
    ),
  });
  vi.stubGlobal(
    "fetch",
    async () => {
      asked++;
      return new Response(JSON.stringify([{ RecallID: 0, Title: "Error retrieving Recalls: The underlying provider failed on Open." }]), {
        status: 200,
      });
    },
  );
  let asked = 0;
  const start = () => withClock(() => t.action(internal.crawl.cpsc.backfillRecallNumbers, {}));
  expect(await start()).toEqual({ fetched: 0, numbered: 0, notFound: 0, done: false, waitingOnService: true });
  // Five records in a row without an answer (two tries each) and it stopped: the sixth was not asked for.
  expect(asked).toBe(10);
  expect(await t.query(internal.crawl.cpsc.backfillsWaiting, {})).toBe(1);
  // Started by hand a second time: still one retry waiting, not two.
  expect(await start()).toMatchObject({ done: false, waitingOnService: true });
  expect(await t.query(internal.crawl.cpsc.backfillsWaiting, {})).toBe(1);
});

test("turned away by the agency's network, the backfill stops at once and comes back later", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.recalls.upsertBatchFromCrawl, {
    docs: ["20001", "20002", "20003"].map((sourceId) =>
      doc({ sourceId, contentHash: sourceId, url: `https://www.cpsc.gov/Recalls/2026/${sourceId}` }),
    ),
  });
  let asked = 0;
  vi.stubGlobal("fetch", async () => {
    asked++;
    return new Response("Access Denied", { status: 403 });
  });
  const outcome = await withClock(() => t.action(internal.crawl.cpsc.backfillRecallNumbers, {}));
  expect(outcome).toEqual({ fetched: 0, numbered: 0, notFound: 0, done: false, waitingOnService: true });
  // One request, not two tries each on five records.
  expect(asked).toBe(1);
  expect(await t.query(internal.crawl.cpsc.backfillsWaiting, {})).toBe(1);
});

