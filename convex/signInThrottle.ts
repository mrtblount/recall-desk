import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

/**
 * A per-address limit on sign-in codes. Requesting a code is a public action
 * that sends an email to whatever address was typed, so without a limit it
 * can be used to flood one person's inbox, and every send draws on a small
 * daily email allowance. The limits are well above what signing in needs:
 * an impatient person pressing "Resend" a few times must not be caught.
 */
export const MAX_CODES_PER_TEN_MINUTES = 5;
export const MAX_CODES_PER_DAY = 15;
/** The sign-in library has already replaced the previous code by the time
 * this limit is checked, so the codes sent earlier no longer work either;
 * the message has to say so or the person will keep trying them. */
export const TOO_MANY_CODES =
  "Too many sign-in codes were requested for this address, so the earlier codes no longer work. Wait ten minutes, then ask for a new one.";

const TEN_MINUTES = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

/** Record that a code is about to be sent. Returns false when this address
 * has had too many, in which case nothing is recorded and nothing is sent. */
export const noteCodeSend = internalMutation({
  args: { email: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const rows = await ctx.db
      .query("signInCodeSends")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .order("desc")
      .take(MAX_CODES_PER_DAY + 20);
    // Housekeeping for this address: rows older than a day no longer count.
    for (const row of rows) {
      if (now - row._creationTime > DAY) await ctx.db.delete("signInCodeSends", row._id);
    }
    const today = rows.filter((row) => now - row._creationTime <= DAY);
    const recent = today.filter((row) => now - row._creationTime <= TEN_MINUTES);
    if (recent.length >= MAX_CODES_PER_TEN_MINUTES || today.length >= MAX_CODES_PER_DAY) return false;
    await ctx.db.insert("signInCodeSends", { email: args.email });
    return true;
  },
});
