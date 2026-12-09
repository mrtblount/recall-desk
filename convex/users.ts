import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { env, query } from "./_generated/server";

/**
 * The signed-in user's desk header: identity + their dedicated ingest
 * alias. The alias becomes live the moment the shared receipts inbox exists
 * (AGENTMAIL_RECEIPTS_ADDRESS env, set during the M6 key smoke test);
 * until then the UI shows it as "activating".
 */
export const myDesk = query({
  args: {},
  returns: v.union(
    v.object({
      email: v.union(v.string(), v.null()),
      userTag: v.union(v.string(), v.null()),
      ingestAddress: v.union(v.string(), v.null()),
      itemsCount: v.number(),
      matchesCount: v.number(),
      claimsCount: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const user = await ctx.db.get("users", userId);
    if (user === null) return null;
    const base = env.AGENTMAIL_RECEIPTS_ADDRESS ?? null;
    const ingestAddress =
      base !== null && user.userTag !== undefined
        ? base.replace("@", `+${user.userTag}@`)
        : null;
    // Active items only, through the status index: a desk with many
    // dismissed rows must still count what it is actually watching.
    const items = await ctx.db
      .query("items")
      .withIndex("by_userId_and_status", (q) => q.eq("userId", userId).eq("status", "active"))
      .take(101);
    const matches = await ctx.db
      .query("matches")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(101);
    const claims = await ctx.db
      .query("claims")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(101);
    return {
      email: user.email ?? null,
      userTag: user.userTag ?? null,
      ingestAddress,
      itemsCount: items.filter((i) => i.status === "active").length,
      matchesCount: matches.filter((m) => m.state !== "dismissed").length,
      claimsCount: claims.length,
    };
  },
});
