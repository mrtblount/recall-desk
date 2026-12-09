import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { v } from "convex/values";
import { env, internalMutation, internalQuery, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { extractNdcs, ndcKey } from "./ndc";
import { crawlPool, llmPool } from "./pools";
import schema, { recallDoc, vRecallStatus, vSource } from "./schema";
import { ensureRecallPage } from "./site/data";

/** What a crawl produces: everything except the server-stamped fields. */
export const crawlInput = recallDoc.omit(
  "lastSeenAt",
  "status",
  "detailScrapedAt",
);

/** Crawl input plus an optional source-asserted status (FDA Terminated ->
 * closed, FSIS -EXP -> expanded). Participates in the contentHash upstream,
 * so a source-side status flip is detected as a content change. */
export const crawlInputWithStatus = crawlInput.extend({
  statusOverride: v.optional(vRecallStatus),
});

const EXPANSION_RE = /expand|reannounc|additional (units|products|lots)/i;

/** Content fields compared for the revision diffSummary. */
const DIFF_FIELDS = [
  "title", "description", "productDesc", "hazard", "remedySummary",
  "unitsText", "imageUrl", "publishedAt", "consumerContact",
  "brandNames", "upcs", "remedyOptions",
] as const;

/**
 * Every exact-lookup key a recall contributes to recallUpcs: its UPCs
 * verbatim plus "ndc:"-prefixed NDCs mined from the FDA product/description
 * text. Computed on the fly, never stored — the recalls doc and its
 * contentHash stay exactly what the source published, so adding a code
 * family can never masquerade as a content change.
 */
export function recallCodeKeys(doc: {
  source: string;
  upcs: string[];
  productDesc: string;
  description: string;
}): string[] {
  // NDCs are an FDA-only concept: a CPSC model range or FSIS establishment
  // number that happens to be shaped 5-4-2 must not become a drug-code key.
  const ndcs = doc.source === "fda" ? extractNdcs(`${doc.productDesc} ${doc.description}`) : [];
  return [...new Set([...doc.upcs, ...ndcs.map(ndcKey)])];
}

/** Per-recall recallUpcs read bound. UPC extraction caps at 50 and NDC
 * extraction at 50, so 200 is always exhaustive — a short read here would
 * strand stale rows on re-sync. */
const CODE_ROWS_PER_RECALL = 200;

/** Touch lastSeenAt at most this often on unchanged rows — an every-run
 * patch at 1,500-row scale is pure churn that re-pushes every open board
 * subscription (review finding). */
const LAST_SEEN_REFRESH_MS = 12 * 60 * 60 * 1000;

/**
 * Idempotent upsert keyed on [source, sourceId]:
 * - new recall            -> insert (status "active") and bump the ticker
 * - same contentHash      -> touch lastSeenAt only
 * - different contentHash -> archive the prior version to recallRevisions,
 *   then REPLACE the row. Replace, not patch: undefined optional args are
 *   stripped in transit, so patch could never clear a field the source
 *   removed — the row would diverge from its own contentHash forever.
 * Stats are maintained in this same mutation so they can never drift.
 */
export const upsertBatchFromCrawl = internalMutation({
  args: {
    docs: v.array(crawlInputWithStatus),
    // Max fresh detail scrapes to enqueue IN THIS TRANSACTION for changed
    // rows. Enqueueing here (workpool's primary pattern) makes the hash
    // write and the scrape enqueue atomic — an action dying between the two
    // could otherwise orphan changed rows from enrichment forever.
    maxDetailScrapes: v.optional(v.number()),
    // Max recall->items match sweeps this batch; overflow rows are flagged
    // needsMatchSweep and drained by cron instead of dropped.
    maxMatchSweeps: v.optional(v.number()),
  },
  returns: v.object({
    inserted: v.number(),
    updated: v.number(),
    unchanged: v.number(),
    changedIds: v.array(v.id("recalls")),
    detailScrapesEnqueued: v.number(),
  }),
  handler: async (ctx, args) => {
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    const changedIds: Array<Id<"recalls">> = [];
    let detailScrapesEnqueued = 0;
    const maxDetailScrapes = args.maxDetailScrapes ?? 0;
    const now = Date.now();
    let matchSweeps = 0;
    // Public pages whose content is new or changed in this batch.
    const touchedSlugs: string[] = [];
    // Explicit opt-in like maxDetailScrapes: callers without a sweep budget
    // (manual seeds, tests) enqueue nothing and flag nothing.
    const maxMatchSweeps = args.maxMatchSweeps ?? 0;
    const enqueueMatchSweep = async (recallId: Id<"recalls">, status: string) => {
      if (status === "closed") return;
      if (matchSweeps >= maxMatchSweeps) {
        if (args.maxMatchSweeps !== undefined) {
          await ctx.db.patch("recalls", recallId, { needsMatchSweep: true });
        }
        return;
      }
      await llmPool.enqueueAction(ctx, internal.match.recallChanged, { recallId });
      matchSweeps++;
    };
    // Reconcile the recall's exact-lookup rows (UPCs + "ndc:" keys) against
    // what is ACTUALLY stored rather than against the prior doc's keys: rows
    // written before NDC keys existed self-heal on the next content change
    // instead of waiting for the backfill.
    const syncCodes = async (recallId: Id<"recalls">, next: string[]) => {
      const rows = await ctx.db
        .query("recallUpcs")
        .withIndex("by_recallId", (q) => q.eq("recallId", recallId))
        .take(CODE_ROWS_PER_RECALL);
      const have = new Set<string>();
      for (const row of rows) {
        if (!next.includes(row.upc)) await ctx.db.delete("recallUpcs", row._id);
        else have.add(row.upc);
      }
      for (const key of next) {
        if (!have.has(key)) await ctx.db.insert("recallUpcs", { upc: key, recallId });
      }
    };
    const enqueueScrape = async (recallId: Id<"recalls">) => {
      if (detailScrapesEnqueued >= maxDetailScrapes) return;
      await crawlPool.enqueueAction(
        ctx,
        internal.crawl.detail.scrapeRecallDetail,
        // fresh: a change was just detected, so any cached copy is stale by
        // construction.
        { recallId, fresh: true },
      );
      detailScrapesEnqueued++;
    };
    for (const raw of args.docs) {
      const { statusOverride, ...doc } = raw;
      const existing = await ctx.db
        .query("recalls")
        .withIndex("by_source_and_sourceId", (q) =>
          q.eq("source", doc.source).eq("sourceId", doc.sourceId),
        )
        .unique();
      if (existing === null) {
        const id = await ctx.db.insert("recalls", {
          ...doc,
          lastSeenAt: now,
          status: statusOverride ?? "active",
        });
        changedIds.push(id);
        // Detail scrapes are CPSC-specific (their notices carry the
        // manufacturer remedy links; FDA rows have no per-record URL).
        if (doc.source === "cpsc") await enqueueScrape(id);
        // Fresh row: nothing to reconcile, insert its keys directly.
        for (const key of recallCodeKeys(doc)) {
          await ctx.db.insert("recallUpcs", { upc: key, recallId: id });
        }
        // Its public page (slug, sitemap, feeds) exists from the same
        // transaction that creates the recall.
        touchedSlugs.push(await ensureRecallPage(ctx, id, doc, statusOverride ?? "active", now));
        await enqueueMatchSweep(id, statusOverride ?? "active");
        inserted++;
      } else if (existing.contentHash === doc.contentHash) {
        // The public recall number is outside the hash, so a row stored
        // before it was read gains it here without counting as a changed
        // notice. Its page did change, so the page's lastmod moves.
        const gainsNumber = doc.recallNumber !== undefined && doc.recallNumber !== existing.recallNumber;
        if (gainsNumber) {
          await ctx.db.patch("recalls", existing._id, { recallNumber: doc.recallNumber, lastSeenAt: now });
          touchedSlugs.push(
            await ensureRecallPage(ctx, existing._id, { ...existing, recallNumber: doc.recallNumber }, existing.status, now),
          );
        } else if (now - existing.lastSeenAt > LAST_SEEN_REFRESH_MS) {
          await ctx.db.patch("recalls", existing._id, { lastSeenAt: now });
        }
        unchanged++;
      } else {
        const {
          _id,
          _creationTime,
          lastSeenAt: _lastSeenAt,
          status: _status,
          detailScrapedAt: _detailScrapedAt,
          ...prior
        } = existing;
        const changedFields = DIFF_FIELDS.filter(
          (f) => JSON.stringify(existing[f]) !== JSON.stringify(doc[f]),
        );
        // Archive only when CONTENT changed — a status-only flip (e.g. the
        // active-override hash migration, or Ongoing->Terminated) has no
        // superseded content worth a revision row.
        if (changedFields.length > 0) {
          await ctx.db.insert("recallRevisions", {
            recallId: existing._id,
            crawledAt: now,
            contentHash: existing.contentHash,
            snapshot: prior,
            diffSummary: `Changed: ${changedFields.join(", ")}`,
          });
        }
        // Status: source assertion wins (an explicit "active" can REOPEN a
        // closed row); else a title that NEWLY reads as an expansion flips
        // to "expanded"; else keep what we had.
        const nextStatus =
          statusOverride ??
          (EXPANSION_RE.test(doc.title) && !EXPANSION_RE.test(existing.title)
            ? ("expanded" as const)
            : existing.status);
        await ctx.db.replace("recalls", existing._id, {
          ...doc,
          // remedyUrl is enrichment from the Firecrawl detail scrape, not an
          // API field — preserve it through content replaces; the re-enqueued
          // detail scrape refreshes it if the notice changed.
          remedyUrl: doc.remedyUrl ?? existing.remedyUrl,
          recallNumber: doc.recallNumber ?? existing.recallNumber,
          detailScrapedAt: existing.detailScrapedAt,
          lastSeenAt: now,
          status: nextStatus,
        });
        changedIds.push(existing._id);
        if (doc.source === "cpsc") await enqueueScrape(existing._id);
        await syncCodes(existing._id, recallCodeKeys(doc));
        // Keep the public row's title/status current; lastmod moves only
        // when the published content (or its status) actually changed.
        const pageChanged = changedFields.length > 0 || nextStatus !== existing.status;
        const slug = await ensureRecallPage(ctx, existing._id, doc, nextStatus, pageChanged ? now : null);
        if (pageChanged) touchedSlugs.push(slug);
        await enqueueMatchSweep(existing._id, nextStatus);
        updated++;
      }
    }
    // Tell search engines about new and changed pages (production only:
    // the key is unset elsewhere). Scheduled, so a failed ping can never
    // roll back the crawl.
    if (touchedSlugs.length > 0 && env.INDEXNOW_KEY && env.PUBLIC_ORIGIN) {
      await ctx.scheduler.runAfter(0, internal.site.indexnow.submit, {
        paths: touchedSlugs.slice(0, 500).map((slug) => `/recalls/${slug}`),
      });
    }
    const stats = await ctx.db.query("publicStats").unique();
    if (stats === null) {
      await ctx.db.insert("publicStats", {
        recallsTracked: inserted,
        itemsMonitored: 0,
        matchesFound: 0,
        lastCrawlAt: now,
      });
    } else {
      await ctx.db.patch("publicStats", stats._id, {
        recallsTracked: stats.recallsTracked + inserted,
        lastCrawlAt: now,
      });
    }
    return { inserted, updated, unchanged, changedIds, detailScrapesEnqueued };
  },
});

export const getById = internalQuery({
  args: { id: v.id("recalls") },
  returns: v.union(schema.doc("recalls"), v.null()),
  handler: async (ctx, args) => await ctx.db.get("recalls", args.id),
});

/** Written by the Firecrawl detail scrape (convex/crawl/detail.ts).
 * null clears the field (patching undefined removes it) so a page that lost
 * its remedy link — or a bogus earlier extraction — self-heals on re-scrape. */
export const enrichFromDetail = internalMutation({
  args: { recallId: v.id("recalls"), remedyUrl: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const recall = await ctx.db.get("recalls", args.recallId);
    if (recall === null) return null;
    const next = args.remedyUrl ?? undefined;
    await ctx.db.patch("recalls", args.recallId, {
      remedyUrl: next,
      detailScrapedAt: Date.now(),
    });
    return null;
  },
});

/** One-off / re-runnable: backfill recallUpcs (UPC keys AND "ndc:" keys)
 * for pre-existing rows. Cursor-paginated over by_publishedAt so a day with
 * hundreds of rows at one timestamp cannot be skipped (a publishedAt-based
 * `gt` cursor did exactly that — review finding). Idempotent: keys already
 * present are skipped, so re-running after a new code family only fills the
 * gap. Loop until nextCursor is null. */
export const backfillUpcsBatch = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ nextCursor: v.union(v.string(), v.null()), upserted: v.number() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recalls")
      .withIndex("by_publishedAt")
      .paginate({ numItems: 250, cursor: args.cursor });
    let upserted = 0;
    for (const recall of page.page) {
      const keys = recallCodeKeys(recall);
      if (keys.length === 0) continue;
      // One by_recallId read per recall (bounded) beats one by_upc probe per
      // key: FDA rows can carry dozens of NDCs.
      const have = new Set(
        (
          await ctx.db
            .query("recallUpcs")
            .withIndex("by_recallId", (q) => q.eq("recallId", recall._id))
            .take(CODE_ROWS_PER_RECALL)
        ).map((r) => r.upc),
      );
      for (const key of keys) {
        if (have.has(key)) continue;
        await ctx.db.insert("recallUpcs", { upc: key, recallId: recall._id });
        upserted++;
      }
    }
    return { nextCursor: page.isDone ? null : page.continueCursor, upserted };
  },
});

/** Backfill helper: recalls never detail-scraped, newest first, bounded.
 * Keyed on detailScrapedAt (not remedyUrl) so pages that legitimately have
 * no manufacturer link are not re-scraped on every backfill run. */
export const idsMissingRemedyUrl = internalQuery({
  args: { limit: v.number() },
  returns: v.array(v.id("recalls")),
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(1, args.limit), 300);
    const out: Array<Id<"recalls">> = [];
    const rows = ctx.db.query("recalls").withIndex("by_publishedAt").order("desc");
    for await (const row of rows) {
      if (row.detailScrapedAt === undefined) out.push(row._id);
      if (out.length >= limit) break;
    }
    return out;
  },
});

/** Public board feed: newest first, optionally filtered to one source. */
export const recentRecalls = query({
  args: {
    paginationOpts: paginationOptsValidator,
    source: v.optional(vSource),
  },
  returns: paginationResultValidator(schema.doc("recalls")),
  handler: async (ctx, args) => {
    if (args.source !== undefined) {
      const source = args.source;
      return await ctx.db
        .query("recalls")
        .withIndex("by_source_and_publishedAt", (q) => q.eq("source", source))
        .order("desc")
        .paginate(args.paginationOpts);
    }
    return await ctx.db
      .query("recalls")
      .withIndex("by_publishedAt")
      .order("desc")
      .paginate(args.paginationOpts);
  },
});

/** Full-text search over recall titles (titles carry brand + product).
 * Powers the board search box; bounded to 30 hits. */
export const searchRecalls = query({
  args: { query: v.string() },
  returns: v.array(schema.doc("recalls")),
  handler: async (ctx, args) => {
    const q = args.query.trim().slice(0, 120);
    if (q.length === 0) return [];
    return await ctx.db
      .query("recalls")
      .withSearchIndex("search_title", (s) => s.search("title", q))
      .take(30);
  },
});

/** Public ticker counters. Null lastCrawlAt means the corpus is still empty. */
export const stats = query({
  args: {},
  returns: v.object({
    recallsTracked: v.number(),
    itemsMonitored: v.number(),
    matchesFound: v.number(),
    lastCrawlAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx) => {
    const stats = await ctx.db.query("publicStats").unique();
    if (stats === null) {
      return {
        recallsTracked: 0,
        itemsMonitored: 0,
        matchesFound: 0,
        lastCrawlAt: null,
      };
    }
    return {
      recallsTracked: stats.recallsTracked,
      itemsMonitored: stats.itemsMonitored,
      matchesFound: stats.matchesFound,
      lastCrawlAt: stats.lastCrawlAt ?? null,
    };
  },
});
