import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";
import { query } from "./_generated/server";
import { vSource } from "./schema";
import { hydrate, vListed, type Listed } from "./site/data";

/**
 * The public board's feed for the React app: the same recalls as
 * recalls.recentRecalls / searchRecalls, each with the slug of its
 * server-rendered page so a card is a real link (/recalls/<slug>).
 */

/** Newest first, optionally one agency. */
export const recent = query({
  args: { paginationOpts: paginationOptsValidator, source: v.optional(vSource) },
  returns: paginationResultValidator(vListed),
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
    return { ...result, page: await hydrate(ctx, result.page) };
  },
});

/** Full-text search over recall titles; bounded to 30 hits. */
export const search = query({
  args: { query: v.string() },
  returns: v.array(vListed),
  handler: async (ctx, args) => {
    const text = args.query.trim().slice(0, 120);
    if (text.length === 0) return [];
    const hits = await ctx.db
      .query("recalls")
      .withSearchIndex("search_title", (s) => s.search("title", text))
      .take(30);
    const out: Listed[] = [];
    for (const recall of hits) {
      const page = await ctx.db
        .query("recallPages")
        .withIndex("by_recallId", (q) => q.eq("recallId", recall._id))
        .unique();
      // A second copy of a notice is not listed (see twinOf in the schema).
      if (page !== null && page.twinOf === undefined) out.push({ slug: page.slug, recall });
    }
    return out;
  },
});
