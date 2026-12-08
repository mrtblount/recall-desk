import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, internalAction, internalMutation, internalQuery } from "../_generated/server";
import { stripControl } from "../emailParse";
import { sendGuarded } from "../mail";
import schema from "../schema";

/** Contact-form intake. Stored first, then forwarded by email if possible. */

const MAX_PER_HOUR = 20;

export const submit = internalMutation({
  args: { email: v.string(), topic: v.string(), message: v.string() },
  returns: v.union(v.literal("ok"), v.literal("busy")),
  handler: async (ctx, args) => {
    const since = Date.now() - 60 * 60 * 1000;
    const recent = await ctx.db
      .query("contactMessages")
      .withIndex("by_creation_time", (q) => q.gte("_creationTime", since))
      .take(MAX_PER_HOUR + 1);
    // A global brake, not a per-sender one: the form is public and each
    // forward spends one email from a small daily allowance.
    if (recent.length > MAX_PER_HOUR) return "busy";
    const id = await ctx.db.insert("contactMessages", {
      email: args.email,
      topic: args.topic,
      message: args.message,
    });
    await ctx.scheduler.runAfter(0, internal.site.contact.forward, { id });
    return "ok";
  },
});

export const get = internalQuery({
  args: { id: v.id("contactMessages") },
  returns: v.union(schema.doc("contactMessages"), v.null()),
  handler: async (ctx, args) => await ctx.db.get("contactMessages", args.id),
});

export const markForwarded = internalMutation({
  args: { id: v.id("contactMessages"), error: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(
      "contactMessages",
      args.id,
      args.error === null ? { forwardedAt: Date.now() } : { forwardError: args.error },
    );
    return null;
  },
});

/** Forward one stored message to the owner. The recipient goes through the
 * same allowlist guard as every other third-party send. */
export const forward = internalAction({
  args: { id: v.id("contactMessages") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const to = env.SUPPORT_FORWARD_TO;
    const inboxId = env.AGENTMAIL_OTP_INBOX_ID;
    if (!to || !inboxId) return null;
    const message = await ctx.runQuery(internal.site.contact.get, { id: args.id });
    if (message === null || message.forwardedAt !== undefined) return null;
    try {
      await sendGuarded({
        inboxId,
        to,
        subject: `[Recall Desk] ${message.topic} — ${message.email}`.slice(0, 180),
        text: `From: ${message.email}\nTopic: ${message.topic}\n\n${stripControl(message.message)}\n\n— Sent from the contact form at recalldesk.store. Reply to this email to answer.`,
        replyTo: message.email,
      });
      await ctx.runMutation(internal.site.contact.markForwarded, { id: args.id, error: null });
    } catch (error) {
      await ctx.runMutation(internal.site.contact.markForwarded, {
        id: args.id,
        error: String(error).slice(0, 300),
      });
    }
    return null;
  },
});
