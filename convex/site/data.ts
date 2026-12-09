import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import schema, { vRecallStatus, vSource } from "../schema";
import { displayTitle, monthKey, monthRange, recallSlug } from "./text";

/** True when `stored` is `fresh` itself or `fresh` with a collision bump
 * ("…-cpsc-10987-2"): either way it is the slug the rules produce. */
function sameSlug(stored: string, fresh: string): boolean {
  if (stored === fresh) return true;
  return stored.startsWith(`${fresh}-`) && /^\d{1,2}$/.test(stored.slice(fresh.length + 1));
}

/**
 * Data behind the public, server-rendered surface: recall pages, hubs,
 * archives, sitemap, feeds, the JSON API and the MCP endpoint. Everything
 * here is read-only except the recallPages rows, which the crawl upsert
 * maintains through ensureRecallPage.
 */

type SlugFields = Pick<
  Doc<"recalls">,
  "source" | "sourceId" | "title" | "productDesc" | "brandNames" | "publishedAt"
>;

/**
 * Create the recall's public row, or bring an existing one up to date.
 * Called from the same mutation as the recalls write so the two can never
 * drift. The slug is stamped on first sight and never rewritten. The title
 * is the headline people see (displayTitle), so lists and pages agree.
 * `changedAt` is set only when the recall's content changed.
 */
export async function ensureRecallPage(
  ctx: MutationCtx,
  recallId: Id<"recalls">,
  recall: SlugFields,
  status: Doc<"recalls">["status"],
  changedAt: number | null,
): Promise<string> {
  const existing = await ctx.db
    .query("recallPages")
    .withIndex("by_recallId", (q) => q.eq("recallId", recallId))
    .unique();
  if (existing !== null) {
    const patch: Partial<Doc<"recallPages">> = {};
    const title = displayTitle(recall);
    if (existing.title !== title) patch.title = title;
    if (existing.status !== status) patch.status = status;
    if (existing.publishedAt !== recall.publishedAt) patch.publishedAt = recall.publishedAt;
    if (changedAt !== null) patch.updatedAt = changedAt;
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch("recallPages", existing._id, patch);
    }
    return existing.slug;
  }
  const base = recallSlug(recall);
  let slug = base;
  for (let bump = 2; bump <= 12; bump++) {
    const taken = await ctx.db
      .query("recallPages")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (taken === null) break;
    slug = `${base}-${bump}`;
  }
  await ctx.db.insert("recallPages", {
    recallId,
    slug,
    source: recall.source,
    title: displayTitle(recall),
    status,
    publishedAt: recall.publishedAt,
    updatedAt: changedAt ?? recall.publishedAt,
  });
  return slug;
}

/** One batch of the backfill for recalls that predate recallPages. */
export const backfillRecallPagesBatch = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ nextCursor: v.union(v.string(), v.null()), created: v.number() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recalls")
      .withIndex("by_publishedAt")
      .paginate({ numItems: 150, cursor: args.cursor });
    let created = 0;
    for (const recall of page.page) {
      const existing = await ctx.db
        .query("recallPages")
        .withIndex("by_recallId", (q) => q.eq("recallId", recall._id))
        .unique();
      if (existing !== null) continue;
      await ensureRecallPage(ctx, recall._id, recall, recall.status, null);
      created++;
    }
    return { nextCursor: page.isDone ? null : page.continueCursor, created };
  },
});

/** Re-runnable: give every recall a public page row. Idempotent. */
export const backfillRecallPages = internalAction({
  args: {},
  returns: v.object({ created: v.number(), batches: v.number() }),
  handler: async (ctx) => {
    let cursor: string | null = null;
    let created = 0;
    let batches = 0;
    for (;;) {
      const out: { nextCursor: string | null; created: number } = await ctx.runMutation(
        internal.site.data.backfillRecallPagesBatch,
        { cursor },
      );
      created += out.created;
      batches++;
      if (out.nextCursor === null || batches > 400) break;
      cursor = out.nextCursor;
    }
    return { created, batches };
  },
});

/**
 * Maintenance: page rows whose stored slug is not what recallSlug would
 * produce from the recall today, and how many stored titles differ from
 * displayTitle. Slugs are stamped once on purpose, so this only matters
 * after the rules themselves change; it reports, it does not rewrite. Call
 * with the returned cursor until it is null.
 */
export const slugDrift = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    checked: v.number(),
    drifted: v.array(v.object({ stored: v.string(), fresh: v.string() })),
    staleTitles: v.number(),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recallPages")
      .withIndex("by_publishedAt")
      .paginate({ numItems: 300, cursor: args.cursor });
    const drifted: Array<{ stored: string; fresh: string }> = [];
    let staleTitles = 0;
    for (const row of page.page) {
      const recall = await ctx.db.get("recalls", row.recallId);
      if (recall === null) continue;
      const fresh = recallSlug(recall);
      if (!sameSlug(row.slug, fresh)) drifted.push({ stored: row.slug, fresh });
      if (row.title !== displayTitle(recall)) staleTitles++;
    }
    return {
      checked: page.page.length,
      drifted,
      staleTitles,
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});

/** Where a former address points now, or null if the slug was never one. */
export const currentSlugFor = internalQuery({
  args: { slug: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const alias = await ctx.db
      .query("recallSlugAliases")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();
    if (alias === null) return null;
    const page = await ctx.db
      .query("recallPages")
      .withIndex("by_recallId", (q) => q.eq("recallId", alias.recallId))
      .unique();
    return page?.slug ?? null;
  },
});

/**
 * Maintenance, one batch: give drifted rows (see slugDrift) the slug the
 * current rules produce, and keep each old slug as an alias so the old
 * address redirects. Stored titles are brought in line with displayTitle at
 * the same time. This is the only place a stamped slug is rewritten; run it
 * only after the slug rules were deliberately corrected.
 */
export const restampDriftedBatch = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    restamped: v.number(),
    retitled: v.number(),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recallPages")
      .withIndex("by_publishedAt")
      .paginate({ numItems: 150, cursor: args.cursor });
    const moved: string[] = [];
    let retitled = 0;
    for (const row of page.page) {
      const recall = await ctx.db.get("recalls", row.recallId);
      if (recall === null) continue;
      const title = displayTitle(recall);
      if (row.title !== title) {
        await ctx.db.patch("recallPages", row._id, { title });
        retitled++;
      }
      const fresh = recallSlug(recall);
      if (sameSlug(row.slug, fresh)) continue;
      let slug = fresh;
      for (let bump = 2; bump <= 12; bump++) {
        const taken = await ctx.db
          .query("recallPages")
          .withIndex("by_slug", (q) => q.eq("slug", slug))
          .unique();
        if (taken === null) break;
        slug = `${fresh}-${bump}`;
      }
      await ctx.db.insert("recallSlugAliases", { slug: row.slug, recallId: row.recallId });
      await ctx.db.patch("recallPages", row._id, { slug });
      moved.push(slug);
    }
    if (moved.length > 0 && env.INDEXNOW_KEY && env.PUBLIC_ORIGIN) {
      await ctx.scheduler.runAfter(0, internal.site.indexnow.submit, {
        paths: moved.map((slug) => `/recalls/${slug}`),
      });
    }
    return { restamped: moved.length, retitled, nextCursor: page.isDone ? null : page.continueCursor };
  },
});

export const restampDriftedSlugs = internalAction({
  args: {},
  returns: v.object({ restamped: v.number(), retitled: v.number(), batches: v.number() }),
  handler: async (ctx) => {
    let cursor: string | null = null;
    let restamped = 0;
    let retitled = 0;
    let batches = 0;
    for (;;) {
      const out: { restamped: number; retitled: number; nextCursor: string | null } = await ctx.runMutation(
        internal.site.data.restampDriftedBatch,
        { cursor },
      );
      restamped += out.restamped;
      retitled += out.retitled;
      batches++;
      if (out.nextCursor === null || batches > 400) break;
      cursor = out.nextCursor;
    }
    return { restamped, retitled, batches };
  },
});

const pageRow = schema.doc("recallPages");
const recallRow = schema.doc("recalls");

/** A recall together with its public slug: the unit every list renders. */
export const vListed = v.object({ slug: v.string(), recall: recallRow });
export type Listed = { slug: string; recall: Doc<"recalls"> };

export async function hydrate(ctx: QueryCtx, rows: Array<Doc<"recallPages">>): Promise<Listed[]> {
  const out: Listed[] = [];
  for (const row of rows) {
    const recall = await ctx.db.get("recalls", row.recallId);
    if (recall !== null) out.push({ slug: row.slug, recall });
  }
  return out;
}

/** The detail page: the recall plus a few recent neighbours to link to. */
export const pageBySlug = internalQuery({
  args: { slug: v.string() },
  returns: v.union(
    v.object({
      slug: v.string(),
      updatedAt: v.number(),
      recall: recallRow,
      related: v.array(pageRow),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recallPages")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (page === null) return null;
    const recall = await ctx.db.get("recalls", page.recallId);
    if (recall === null) return null;
    const neighbours = await ctx.db
      .query("recallPages")
      .withIndex("by_source_and_publishedAt", (q) => q.eq("source", page.source))
      .order("desc")
      .take(7);
    return {
      slug: page.slug,
      updatedAt: page.updatedAt,
      recall,
      related: neighbours.filter((n) => n._id !== page._id).slice(0, 6),
    };
  },
});

/** Newest recalls with full records, for hubs, feeds and llms.txt. */
export const latest = internalQuery({
  args: { source: v.optional(vSource), limit: v.number() },
  returns: v.array(vListed),
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(1, Math.floor(args.limit)), 60);
    const source = args.source;
    const rows =
      source !== undefined
        ? await ctx.db
            .query("recallPages")
            .withIndex("by_source_and_publishedAt", (q) => q.eq("source", source))
            .order("desc")
            .take(limit)
        : await ctx.db.query("recallPages").withIndex("by_publishedAt").order("desc").take(limit);
    return await hydrate(ctx, rows);
  },
});

/** Cursor-paginated recalls for the JSON API. */
export const listPage = internalQuery({
  args: { source: v.optional(vSource), paginationOpts: paginationOptsValidator },
  returns: v.object({
    items: v.array(vListed),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const source = args.source;
    const result =
      source !== undefined
        ? await ctx.db
            .query("recallPages")
            .withIndex("by_source_and_publishedAt", (q) => q.eq("source", source))
            .order("desc")
            .paginate(args.paginationOpts)
        : await ctx.db
            .query("recallPages")
            .withIndex("by_publishedAt")
            .order("desc")
            .paginate(args.paginationOpts);
    return {
      items: await hydrate(ctx, result.page),
      nextCursor: result.isDone ? null : result.continueCursor,
    };
  },
});

/** Slim rows for one calendar month (archive pages). */
export const month = internalQuery({
  args: { start: v.number(), end: v.number() },
  returns: v.array(pageRow),
  handler: async (ctx, args) =>
    await ctx.db
      .query("recallPages")
      .withIndex("by_publishedAt", (q) => q.gte("publishedAt", args.start).lt("publishedAt", args.end))
      .order("desc")
      .take(1500),
});

/** Slugs + lastmod for one sitemap file, in pages the action stitches. */
export const sitemapRange = internalQuery({
  args: { start: v.number(), end: v.number(), paginationOpts: paginationOptsValidator },
  returns: v.object({
    rows: v.array(v.object({ slug: v.string(), updatedAt: v.number() })),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("recallPages")
      .withIndex("by_publishedAt", (q) => q.gte("publishedAt", args.start).lt("publishedAt", args.end))
      .paginate(args.paginationOpts);
    return {
      rows: result.page.map((r) => ({ slug: r.slug, updatedAt: r.updatedAt })),
      nextCursor: result.isDone ? null : result.continueCursor,
    };
  },
});

/**
 * The months that actually have recalls, newest first ("2026-12", …). Old
 * agency data is sparse (whole years are empty), and an archive or a sitemap
 * that lists empty months hands crawlers pages with nothing on them. Reads
 * one row per month found: each step jumps below the month it just saw.
 */
export const activeMonths = internalQuery({
  args: { limit: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => (await monthsWithRecalls(ctx, args.limit)).map((m) => m.key),
});

/** The same months, each with the date of its newest notice: the last time
 * that month's archive page changed, which is what a sitemap wants. */
export const activeMonthsDated = internalQuery({
  args: { limit: v.number() },
  returns: v.array(v.object({ key: v.string(), newest: v.number() })),
  handler: async (ctx, args) => await monthsWithRecalls(ctx, args.limit),
});

async function monthsWithRecalls(
  ctx: QueryCtx,
  requested: number,
): Promise<Array<{ key: string; newest: number }>> {
  const limit = Math.min(Math.max(1, Math.floor(requested)), 600);
  const months: Array<{ key: string; newest: number }> = [];
  let below = Number.MAX_SAFE_INTEGER;
  while (months.length < limit) {
    const before = below;
    const row = await ctx.db
      .query("recallPages")
      .withIndex("by_publishedAt", (q) => q.lt("publishedAt", before))
      .order("desc")
      .first();
    if (row === null) break;
    const key = monthKey(row.publishedAt);
    const range = monthRange(key);
    // A date outside the range month keys cover cannot be archived; stop
    // rather than loop on it.
    if (range === null) break;
    months.push({ key, newest: row.publishedAt });
    below = range.start;
  }
  return months;
}

/** Oldest and newest publication dates, for the archive and sitemap index. */
export const bounds = internalQuery({
  args: {},
  returns: v.union(
    v.object({ oldest: v.number(), newest: v.number(), newestUpdate: v.number() }),
    v.null(),
  ),
  handler: async (ctx) => {
    const oldest = await ctx.db.query("recallPages").withIndex("by_publishedAt").order("asc").first();
    const newest = await ctx.db.query("recallPages").withIndex("by_publishedAt").order("desc").first();
    if (oldest === null || newest === null) return null;
    return {
      oldest: oldest.publishedAt,
      newest: newest.publishedAt,
      newestUpdate: Math.max(newest.updatedAt, newest.publishedAt),
    };
  },
});

/** Title search (the same index the board uses), with public slugs. */
export const search = internalQuery({
  args: {
    query: v.string(),
    source: v.optional(vSource),
    status: v.optional(vRecallStatus),
    limit: v.number(),
  },
  returns: v.array(vListed),
  handler: async (ctx, args) => {
    const text = args.query.trim().slice(0, 120);
    if (text.length === 0) return [];
    const limit = Math.min(Math.max(1, Math.floor(args.limit)), 30);
    const source = args.source;
    const status = args.status;
    const hits = await ctx.db
      .query("recalls")
      .withSearchIndex("search_title", (s) => {
        let q = s.search("title", text);
        if (source !== undefined) q = q.eq("source", source);
        if (status !== undefined) q = q.eq("status", status);
        return q;
      })
      .take(limit);
    const out: Listed[] = [];
    for (const recall of hits) {
      const page = await ctx.db
        .query("recallPages")
        .withIndex("by_recallId", (q) => q.eq("recallId", recall._id))
        .unique();
      if (page !== null) out.push({ slug: page.slug, recall });
    }
    return out;
  },
});

/** Corpus size + last crawl, for the copy on public pages. */
export const corpusStats = internalQuery({
  args: {},
  returns: v.object({
    recallsTracked: v.number(),
    lastCrawlAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx) => {
    const stats = await ctx.db.query("publicStats").unique();
    return {
      recallsTracked: stats?.recallsTracked ?? 0,
      lastCrawlAt: stats?.lastCrawlAt ?? null,
    };
  },
});
