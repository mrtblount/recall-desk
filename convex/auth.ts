import { Email } from "@convex-dev/auth/providers/Email";
import { convexAuth } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { env, type ActionCtx, type MutationCtx } from "./_generated/server";
import { TOO_MANY_CODES } from "./signInThrottle";
import { userTagFromSeed } from "./tags";

/** Open sign-ups are capped here (Tony, 2026-09-22, at 1,000 for the
 * hackathon; raised to 5,000 for the public launch on 2026-12-08). A new
 * account past the cap is refused inside the same transaction that would
 * create it, so no orphan user row or ingest alias is left behind. Existing
 * accounts are never affected. The check reads every user row once per NEW
 * account, which is fine at this size; move to a counter before raising it
 * much further. Spend is bounded separately: per-plan item limits, the
 * per-user daily intake cap and the global LLM budget guard. */
export const SIGNUP_CAP = 5000;
export const SIGNUP_FULL_MESSAGE =
  "Recall Desk is full for now. New desks will open again soon.";

/**
 * Email OTP over AgentMail's REST API (email is this product's interface —
 * even sign-in goes through the sponsor stack). Until AGENTMAIL_API_KEY and
 * AGENTMAIL_OTP_INBOX_ID are set on the deployment, the code is logged
 * loudly instead so dev sign-in works end to end.
 * TODO(key): verify the exact send endpoint path against the AgentMail docs
 * during the M6 smoke test before first real send.
 */
export const recallOtp = Email({
  id: "recall-otp",
  maxAge: 60 * 15, // 15 minutes — always set explicitly (default is 24h)
  async generateVerificationToken() {
    const random = crypto.getRandomValues(new Uint32Array(1))[0];
    return String(random % 100_000_000).padStart(8, "0");
  },
  // Convex Auth passes the action ctx as a second argument at runtime (its
  // own types do not say so yet), which is what lets the limit below run.
  async sendVerificationRequest({ identifier: email, token }, maybeCtx?: unknown) {
    // Server-side identity enforcement: signIn is a public action, so client
    // normalization is bypassable — and Auth v1 stores providerAccountId
    // raw, so "Foo@x.com" would mint a duplicate account with its own tag.
    if (email !== email.trim().toLowerCase()) {
      throw new Error("email must be lowercase");
    }
    // Per-address limit on codes. It fails OPEN: if the check itself cannot
    // run, the code is still sent, because a broken limiter must never be
    // the reason nobody can sign in.
    const ctx = maybeCtx as Pick<ActionCtx, "runMutation"> | undefined;
    if (ctx !== undefined && typeof ctx.runMutation === "function") {
      let allowed = true;
      try {
        allowed = await ctx.runMutation(internal.signInThrottle.noteCodeSend, { email });
      } catch (error) {
        console.warn(`sign-in code limit could not be checked: ${String(error).slice(0, 200)}`);
      }
      if (!allowed) throw new ConvexError(TOO_MANY_CODES);
    }
    const apiKey = env.AGENTMAIL_API_KEY;
    const inboxId = env.AGENTMAIL_OTP_INBOX_ID;
    if (!apiKey || !inboxId) {
      if (env.OTP_DEV_FALLBACK === "1") {
        console.warn(
          `[dev-otp] AgentMail not configured — sign-in code for this attempt: ${token}`,
        );
        return;
      }
      // Fail honest: never let the UI claim "code sent" when nothing was.
      throw new Error("sign-in email delivery is not configured yet");
    }
    // Sign-in codes go to the address that asked for them: open to anyone
    // since 2026-09-22 (Tony's call). Third-party sends stay allowlisted in
    // mail.ts; the account count is capped in afterUserCreatedOrUpdated.
    const res = await fetch(
      `https://api.agentmail.to/v0/inboxes/${encodeURIComponent(inboxId)}/messages/send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: [email],
          subject: `${token} is your Recall Desk sign-in code`,
          text: `Your Recall Desk sign-in code is ${token}. It expires in 15 minutes. If you didn't request it, ignore this email.`,
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`AgentMail OTP send failed (${res.status})`);
    }
  },
});

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [recallOtp],
  callbacks: {
    /** Fires on code-send AND on verification (type 'email' then
     * 'verification'); the guard makes it idempotent. Stamps the immutable
     * userTag used in the ingest alias. */
    async afterUserCreatedOrUpdated(authCtx, { userId }) {
      // The callback ctx is typed against Convex Auth's own data model,
      // which doesn't know our users extension/index — cast to ours.
      const ctx = authCtx as unknown as MutationCtx;
      const user = await ctx.db.get("users", userId);
      if (user === null || user.userTag !== undefined) return;
      // New account: enforce the cap. This row was inserted moments ago in
      // this same transaction, so it is already in the count.
      const seated = await ctx.db.query("users").take(SIGNUP_CAP + 1);
      if (seated.length > SIGNUP_CAP) {
        throw new ConvexError(SIGNUP_FULL_MESSAGE);
      }
      for (let bump = 0; bump < 10; bump++) {
        const tag = userTagFromSeed(`${userId}:${bump}`);
        const taken = await ctx.db
          .query("users")
          .withIndex("by_userTag", (q) => q.eq("userTag", tag))
          .unique();
        if (taken === null) {
          await ctx.db.patch("users", userId, { userTag: tag });
          return;
        }
      }
      throw new Error("could not allocate a unique userTag");
    },
  },
});
