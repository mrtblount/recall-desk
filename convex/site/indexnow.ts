import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, internalAction, internalQuery } from "../_generated/server";
import { GUIDES } from "./guides";

/**
 * IndexNow: tell participating search engines (Bing, Yandex, Naver, Seznam)
 * that a page is new or changed, so a recall published this morning is
 * findable this morning. No account is needed; the key is public and is
 * served at /indexnow-key.txt. Production only: both env vars are unset
 * everywhere else, which makes every function here a no-op.
 */

const ENDPOINT = "https://api.indexnow.org/indexnow";

async function post(paths: string[]): Promise<number> {
  const key = env.INDEXNOW_KEY;
  const origin = env.PUBLIC_ORIGIN;
  if (!key || !origin || paths.length === 0) return 0;
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: new URL(origin).host,
      key,
      keyLocation: `${origin}/indexnow-key.txt`,
      urlList: paths.map((p) => `${origin}${p}`),
    }),
  });
  if (!res.ok && res.status !== 202) {
    console.warn(`indexnow: ${res.status} for ${paths.length} urls`);
  }
  return res.status;
}

export const submit = internalAction({
  args: { paths: v.array(v.string()) },
  returns: v.null(),
  handler: async (_ctx, args) => {
    await post(args.paths.slice(0, 10_000));
    return null;
  },
});

export const slugPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ slugs: v.array(v.string()), nextCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recallPages")
      .withIndex("by_publishedAt")
      .order("desc")
      .paginate({ numItems: 2000, cursor: args.cursor });
    return {
      // A second copy of a notice has no page of its own (see twinOf).
      slugs: page.page.filter((r) => r.twinOf === undefined).map((r) => r.slug),
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});

/** One-off at launch (and safe to re-run): submit every public URL. */
export const submitAll = internalAction({
  args: {},
  returns: v.object({ submitted: v.number(), lastStatus: v.number() }),
  handler: async (ctx) => {
    const fixed = [
      "/", "/recalls", "/recalls/cpsc", "/recalls/fda", "/recalls/fsis", "/recalls/archive",
      "/pricing", "/about", "/developers", "/mcp", "/guides",
      ...GUIDES.map((guide) => `/guides/${guide.slug}`),
      "/contact", "/terms", "/privacy", "/refunds",
    ];
    let lastStatus = await post(fixed);
    let submitted = fixed.length;
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const page: { slugs: string[]; nextCursor: string | null } = await ctx.runQuery(
        internal.site.indexnow.slugPage,
        { cursor },
      );
      if (page.slugs.length > 0) {
        lastStatus = await post(page.slugs.map((slug) => `/recalls/${slug}`));
        submitted += page.slugs.length;
      }
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return { submitted, lastStatus };
  },
});
