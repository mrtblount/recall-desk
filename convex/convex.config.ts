import { defineApp } from "convex/server";
import { v } from "convex/values";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import firecrawl from "@firecrawl/firecrawl-convex/convex.config";
import workpool from "@convex-dev/workpool/convex.config.js";
import agentmail from "@agentmail/convex/convex.config";
import stripe from "@convex-dev/stripe/convex.config.js";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";

// App-owned root routing: static hosting is mounted without an httpPrefix and
// the static catch-all is registered LAST in convex/http.ts, so exact app
// routes (auth .well-known, webhooks) keep their canonical root paths.
// Component mounts (like /firecrawl/) are relative to / and are POST routes,
// so the GET static catch-all cannot shadow them.
const app = defineApp({
  env: {
    FIRECRAWL_API_KEY: v.string(),
    FIRECRAWL_WEBHOOK_SECRET: v.optional(v.string()),
    // AgentMail (set during the M6 key smoke test; optional until then)
    AGENTMAIL_API_KEY: v.optional(v.string()),
    AGENTMAIL_WEBHOOK_SECRET: v.optional(v.string()),
    AGENTMAIL_OTP_INBOX_ID: v.optional(v.string()),
    AGENTMAIL_RECEIPTS_ADDRESS: v.optional(v.string()),
    /** "1" ONLY on dev deployments: log OTP codes instead of failing when
     * the mailer is unconfigured. Never set on prod. */
    OTP_DEV_FALLBACK: v.optional(v.string()),
    /** Comma-separated Tony-controlled addresses (exact) and @domain
     * suffixes. Every THIRD-PARTY send (claim emails) checks it; sign-in
     * codes and alerts to the account's own address do not (2026-09-22).
     * Only Tony widens it. */
    ALLOWED_RECIPIENTS: v.optional(v.string()),
    /** Canonical public origin, e.g. https://www.recalldesk.store. Set on
     * production only: without it every server-rendered page is noindex
     * and robots.txt disallows crawling, so dev never competes with prod. */
    PUBLIC_ORIGIN: v.optional(v.string()),
    /** IndexNow key (public by design; served at /indexnow-key.txt). When
     * set, new and changed recall pages are pinged to Bing and friends. */
    INDEXNOW_KEY: v.optional(v.string()),
    /** Where contact-form messages are forwarded. Must be on
     * ALLOWED_RECIPIENTS: the forward goes through the same guard. */
    SUPPORT_FORWARD_TO: v.optional(v.string()),
    /** Stripe. Until both are set, every desk is on Free and the upgrade
     * actions answer "not open yet". The webhook secret comes from
     * billing:createWebhookEndpoint. */
    STRIPE_SECRET_KEY: v.optional(v.string()),
    STRIPE_WEBHOOK_SECRET: v.optional(v.string()),
    OPENAI_API_KEY: v.optional(v.string()),
    OPENAI_MODEL_CHEAP: v.optional(v.string()),
    OPENAI_MODEL_STRONG: v.optional(v.string()),
  },
});

app.use(staticHosting);

app.use(firecrawl, {
  httpPrefix: "/firecrawl/",
  env: {
    FIRECRAWL_API_KEY: app.env.FIRECRAWL_API_KEY,
    FIRECRAWL_WEBHOOK_SECRET: app.env.FIRECRAWL_WEBHOOK_SECRET,
  },
});

// Bounded-parallelism pool for Firecrawl scrapes (free tier: 2 concurrent
// browsers, ~10 scrapes/min).
app.use(workpool, { name: "crawlPool" });
// LLM fan-out (receipt extraction, later remedy/matching). Retries are safe:
// extraction is idempotent via the emailsProcessed ledger.
app.use(workpool, { name: "llmPool" });
// Email state: inboxes/inboundMessages/outboundMessages tables, svix-verified
// webhook ingest, durable sends. Reads AGENTMAIL_* deployment env directly.
app.use(agentmail);
// Billing state: customers, subscriptions, invoices and a webhook-event
// ledger, synced from signature-verified Stripe webhooks at /stripe/webhook.
app.use(stripe);
// Per-caller request counters for the public JSON API and the MCP endpoint
// (convex/site/limits.ts).
app.use(rateLimiter);

export default app;
