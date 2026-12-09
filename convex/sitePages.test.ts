/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { homeMarkdown, llmsTxt, recallLine } from "./site/api";
import { recallMarkdown, recallPage } from "./site/pages";

// convex-test resolves function modules relative to the convex/ directory,
// so this file lives at its root rather than beside the code in site/.
const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.unstubAllEnvs();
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
