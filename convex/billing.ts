import { getAuthUserId } from "@convex-dev/auth/server";
import { StripeSubscriptions } from "@convex-dev/stripe";
import { ConvexError, v } from "convex/values";
import Stripe from "stripe";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  action,
  env,
  internalAction,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import {
  itemLimitFor,
  PLUS_ITEM_LIMIT,
  PLUS_LOOKUP_KEY,
  PLUS_PRICE_USD,
  type BillingInterval,
  type PlanId,
} from "./plans";

/**
 * Plans and billing. Stripe is the system of record: the @convex-dev/stripe
 * component mirrors customers and subscriptions into its own tables from
 * signature-verified webhooks, and every limit in the app is decided here,
 * on the server, from those tables — never from anything the client says.
 *
 * Until STRIPE_SECRET_KEY is set on a deployment, everyone is on Free and
 * the upgrade actions answer with a plain "not open yet".
 */

const stripeClient = new StripeSubscriptions(components.stripe, {});

/** Subscription states that keep Plus. "past_due" is deliberate: Stripe is
 * still retrying the card, and locking a desk because a card expired is the
 * wrong moment to be strict. Stripe ends the subscription itself if the
 * retries fail, which drops the desk back to Free. */
const ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);

const NOT_OPEN = "Plus is not open for sign-ups yet. Check back shortly.";

type ReadCtx = Pick<QueryCtx, "runQuery" | "db">;

async function entitledSubscription(ctx: Pick<QueryCtx, "runQuery">, userId: Id<"users">) {
  const subscriptions = await ctx.runQuery(components.stripe.public.listSubscriptionsByUserId, {
    userId,
    limit: 10,
  });
  return subscriptions.find((s) => ENTITLED_STATUSES.has(s.status)) ?? null;
}

/** The plan a user is on right now. */
export async function planFor(ctx: ReadCtx, userId: Id<"users">): Promise<PlanId> {
  const user = await ctx.db.get("users", userId);
  if (user === null) return "free";
  // Complimentary Plus: set by the owner on an account (press, family).
  if (user.plusComp === true) return "plus";
  return (await entitledSubscription(ctx, userId)) !== null ? "plus" : "free";
}

export type DeskRoom = { plan: PlanId; limit: number; used: number; room: number };

/**
 * How many more items this desk can hold. Reads at most limit + 1 active
 * items through the [userId, status] index, so a free desk costs 11 reads.
 * Call it in the same mutation that inserts, so the check and the write
 * cannot be raced apart.
 */
export async function deskRoom(ctx: ReadCtx, userId: Id<"users">): Promise<DeskRoom> {
  const plan = await planFor(ctx, userId);
  const limit = itemLimitFor(plan);
  const active = await ctx.db
    .query("items")
    .withIndex("by_userId_and_status", (q) => q.eq("userId", userId).eq("status", "active"))
    .take(limit + 1);
  return { plan, limit, used: active.length, room: Math.max(0, limit - active.length) };
}

export function deskFullMessage(room: Pick<DeskRoom, "plan" | "limit">): string {
  return room.plan === "plus"
    ? `Your desk is full (${room.limit.toLocaleString("en-US")} items). Remove something you no longer own to add more.`
    : `Your free desk is full (${room.limit} items). Upgrade to Plus to watch up to ${PLUS_ITEM_LIMIT.toLocaleString("en-US")}, or remove something to make room.`;
}

/** Throws the user-facing "desk full" error when there is no room. */
export async function assertDeskRoom(ctx: MutationCtx, userId: Id<"users">): Promise<DeskRoom> {
  const room = await deskRoom(ctx, userId);
  if (room.room <= 0) throw new ConvexError(deskFullMessage(room));
  return room;
}

/** For actions, which have no db: the caller's plan and remaining room. */
export const roomFor = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({
    plan: v.union(v.literal("free"), v.literal("plus")),
    limit: v.number(),
    used: v.number(),
    room: v.number(),
  }),
  handler: async (ctx, args) => await deskRoom(ctx, args.userId),
});

export const planOf = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(v.literal("free"), v.literal("plus")),
  handler: async (ctx, args) => await planFor(ctx, args.userId),
});

/** The signed-in user's plan card: plan, usage, and what billing can do. */
export const myPlan = query({
  args: {},
  returns: v.union(
    v.object({
      plan: v.union(v.literal("free"), v.literal("plus")),
      itemLimit: v.number(),
      /** Active items, counted up to 101: a bigger desk reports 101. */
      itemsUsed: v.number(),
      full: v.boolean(),
      /** False until Stripe is configured on this deployment. */
      billingReady: v.boolean(),
      /** Plus granted by the owner rather than bought. */
      complimentary: v.boolean(),
      subscription: v.union(
        v.object({
          status: v.string(),
          /** Milliseconds: when the paid period ends or renews. */
          periodEndsAt: v.number(),
          cancelAtPeriodEnd: v.boolean(),
        }),
        v.null(),
      ),
      /** True once a Stripe customer exists (the portal has something to show). */
      canManageBilling: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const user = await ctx.db.get("users", userId);
    if (user === null) return null;
    const subscription = await entitledSubscription(ctx, userId);
    const complimentary = user.plusComp === true;
    const plan: PlanId = complimentary || subscription !== null ? "plus" : "free";
    const itemLimit = itemLimitFor(plan);
    const counted = await ctx.db
      .query("items")
      .withIndex("by_userId_and_status", (q) => q.eq("userId", userId).eq("status", "active"))
      .take(Math.min(itemLimit, 100) + 1);
    const customer = await ctx.runQuery(components.stripe.public.getCustomerByUserId, { userId });
    return {
      plan,
      itemLimit,
      itemsUsed: counted.length,
      // Exact for Free (limit 10); for Plus the insert-time check decides.
      full: plan === "free" && counted.length >= itemLimit,
      billingReady: Boolean(env.STRIPE_SECRET_KEY) && Boolean(env.STRIPE_WEBHOOK_SECRET),
      complimentary,
      subscription:
        subscription === null
          ? null
          : {
              status: subscription.status,
              periodEndsAt: subscription.currentPeriodEnd * 1000,
              cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            },
      canManageBilling: customer !== null,
    };
  },
});

/** What checkout needs to know about the caller, read in one transaction. */
export const checkoutContext = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(
    v.object({
      email: v.union(v.string(), v.null()),
      plan: v.union(v.literal("free"), v.literal("plus")),
      customerId: v.union(v.string(), v.null()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const user = await ctx.db.get("users", args.userId);
    if (user === null) return null;
    const customer = await ctx.runQuery(components.stripe.public.getCustomerByUserId, {
      userId: args.userId,
    });
    return {
      email: user.email ?? null,
      plan: await planFor(ctx, args.userId),
      customerId: customer?.stripeCustomerId ?? null,
    };
  },
});

function stripe(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) throw new ConvexError(NOT_OPEN);
  return new Stripe(key);
}

/** Where Stripe sends people back to: the public site, never localhost. */
function returnOrigin(): string {
  return (env.PUBLIC_ORIGIN ?? env.CONVEX_SITE_URL).replace(/\/+$/, "");
}

/** Start a Plus subscription: returns the Stripe Checkout URL to redirect to. */
export const startCheckout = action({
  args: { interval: v.union(v.literal("monthly"), v.literal("yearly")) },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new ConvexError("Sign in to your desk first.");
    if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) throw new ConvexError(NOT_OPEN);
    const who: { email: string | null; plan: PlanId; customerId: string | null } | null =
      await ctx.runQuery(internal.billing.checkoutContext, { userId });
    if (who === null) throw new ConvexError("Sign in to your desk first.");
    if (who.plan === "plus") throw new ConvexError("Your desk is already on Plus.");

    const prices = await stripe().prices.list({
      lookup_keys: [PLUS_LOOKUP_KEY[args.interval]],
      active: true,
      limit: 1,
    });
    const price = prices.data[0];
    if (price === undefined) {
      console.error(`billing: no active Stripe price has lookup key ${PLUS_LOOKUP_KEY[args.interval]}`);
      throw new ConvexError(NOT_OPEN);
    }
    const customer = await stripeClient.getOrCreateCustomer(ctx, {
      userId,
      email: who.email ?? undefined,
    });
    const origin = returnOrigin();
    const session = await stripeClient.createCheckoutSession(ctx, {
      priceId: price.id,
      customerId: customer.customerId,
      mode: "subscription",
      successUrl: `${origin}/?checkout=success#desk`,
      cancelUrl: `${origin}/?checkout=cancelled#desk`,
      // The subscription's userId is what links it to this desk; the session
      // copy survives a later change to the price's lookup key.
      subscriptionMetadata: { userId },
      metadata: { userId, interval: args.interval },
      params: {
        client_reference_id: userId,
        allow_promotion_codes: true,
        custom_text: {
          submit: {
            message: `Cancel any time from your desk. [Terms](${origin}/terms) and [refund policy](${origin}/refunds).`,
          },
        },
      },
    });
    if (!session.url) throw new ConvexError("Checkout could not be started. Try again in a moment.");
    return { url: session.url };
  },
});

/** Metadata that marks the billing-portal configuration this app created. */
const PORTAL_MARK = "recalldesk";

async function portalConfigurationId(client: Stripe): Promise<string | undefined> {
  const configurations = await client.billingPortal.configurations.list({ active: true, limit: 100 });
  return configurations.data.find((c) => c.metadata?.app === PORTAL_MARK)?.id;
}

/** Open Stripe's customer portal: update the card, see invoices, cancel. */
export const openBillingPortal = action({
  args: {},
  returns: v.object({ url: v.string() }),
  handler: async (ctx): Promise<{ url: string }> => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new ConvexError("Sign in to your desk first.");
    const who: { customerId: string | null } | null = await ctx.runQuery(
      internal.billing.checkoutContext,
      { userId },
    );
    if (who === null || who.customerId === null) {
      throw new ConvexError("There is no billing to manage on this desk yet.");
    }
    const client = stripe();
    const session = await client.billingPortal.sessions.create({
      customer: who.customerId,
      return_url: `${returnOrigin()}/#desk`,
      configuration: await portalConfigurationId(client),
    });
    return { url: session.url };
  },
});

// ---- one-time Stripe setup (run by the owner's agent, never by a client) ----

/** Every event the component's webhook route knows how to apply. */
const WEBHOOK_EVENTS: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
  "charge.refunded",
  "checkout.session.async_payment_failed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.completed",
  "customer.created",
  "customer.updated",
  "customer.deleted",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.created",
  "invoice.finalized",
  "invoice.updated",
  "invoice.paid",
  "invoice.payment_succeeded",
  "invoice.payment_failed",
  "payment_intent.succeeded",
  "refund.failed",
];

const PRODUCT_MARK = "plus";

function webhookUrl(): string {
  return `${env.CONVEX_SITE_URL.replace(/\/+$/, "")}/stripe/webhook`;
}

/**
 * Idempotent: make sure the Plus product, its two prices (found by lookup
 * key) and the billing-portal configuration exist in whichever Stripe
 * account STRIPE_SECRET_KEY belongs to, and report on the webhook endpoint.
 * Safe to re-run; returns ids only, never a secret.
 */
export const setupStripe = internalAction({
  args: {},
  returns: v.object({
    livemode: v.boolean(),
    productId: v.string(),
    prices: v.array(
      v.object({
        interval: v.string(),
        priceId: v.string(),
        unitAmount: v.union(v.number(), v.null()),
        created: v.boolean(),
      }),
    ),
    portalConfigurationId: v.string(),
    webhook: v.object({
      url: v.string(),
      endpointId: v.union(v.string(), v.null()),
      status: v.union(v.string(), v.null()),
      secretSet: v.boolean(),
    }),
  }),
  handler: async () => {
    const client = stripe();
    const origin = returnOrigin();

    const products = await client.products.list({ active: true, limit: 100 });
    const product =
      products.data.find((p) => p.metadata?.recalldesk_plan === PRODUCT_MARK) ??
      (await client.products.create({
        name: "Recall Desk Plus",
        description:
          "Watch up to 1,000 things you own against U.S. recalls, with claim emails drafted for you.",
        metadata: { recalldesk_plan: PRODUCT_MARK },
        url: `${origin}/pricing`,
      }));

    const existing = await client.prices.list({
      lookup_keys: Object.values(PLUS_LOOKUP_KEY),
      active: true,
      limit: 10,
    });
    const prices: Array<{ interval: string; priceId: string; unitAmount: number | null; created: boolean }> = [];
    for (const interval of ["monthly", "yearly"] as BillingInterval[]) {
      const wanted = PLUS_PRICE_USD[interval] * 100;
      const found = existing.data.find((p) => p.lookup_key === PLUS_LOOKUP_KEY[interval]);
      if (found !== undefined && found.unit_amount === wanted) {
        prices.push({ interval, priceId: found.id, unitAmount: found.unit_amount, created: false });
        continue;
      }
      // Missing, or the amount in plans.ts changed: create the price and move
      // the lookup key to it. An older price keeps billing whoever is on it.
      const created = await client.prices.create({
        product: product.id,
        currency: "usd",
        unit_amount: wanted,
        recurring: { interval: interval === "monthly" ? "month" : "year" },
        lookup_key: PLUS_LOOKUP_KEY[interval],
        transfer_lookup_key: true,
        nickname: `Plus ${interval}`,
        metadata: { recalldesk_plan: PRODUCT_MARK, interval },
      });
      prices.push({ interval, priceId: created.id, unitAmount: created.unit_amount, created: true });
    }

    const portalId =
      (await portalConfigurationId(client)) ??
      (
        await client.billingPortal.configurations.create({
          business_profile: {
            headline: "Recall Desk: manage your Plus plan",
            privacy_policy_url: `${origin}/privacy`,
            terms_of_service_url: `${origin}/terms`,
          },
          default_return_url: `${origin}/#desk`,
          features: {
            customer_update: { enabled: true, allowed_updates: ["email", "address"] },
            invoice_history: { enabled: true },
            payment_method_update: { enabled: true },
            subscription_cancel: {
              enabled: true,
              mode: "at_period_end",
              cancellation_reason: {
                enabled: true,
                options: ["too_expensive", "missing_features", "unused", "switched_service", "other"],
              },
            },
          },
          metadata: { app: PORTAL_MARK },
        })
      ).id;

    const url = webhookUrl();
    const endpoints = await client.webhookEndpoints.list({ limit: 100 });
    const endpoint = endpoints.data.find((e) => e.url === url) ?? null;
    return {
      livemode: product.livemode,
      productId: product.id,
      prices,
      portalConfigurationId: portalId,
      webhook: {
        url,
        endpointId: endpoint?.id ?? null,
        status: endpoint?.status ?? null,
        secretSet: Boolean(env.STRIPE_WEBHOOK_SECRET),
      },
    };
  },
});

/**
 * Create this deployment's webhook endpoint and return its signing secret,
 * which Stripe shows only at creation. Any older endpoint for the same URL
 * is removed first, because its secret can no longer be read. The caller
 * pipes the secret straight into `convex env set STRIPE_WEBHOOK_SECRET`;
 * it must never be printed or logged.
 */
export const createWebhookEndpoint = internalAction({
  args: {},
  returns: v.object({ endpointId: v.string(), secret: v.string() }),
  handler: async () => {
    const client = stripe();
    const url = webhookUrl();
    const endpoints = await client.webhookEndpoints.list({ limit: 100 });
    for (const endpoint of endpoints.data) {
      if (endpoint.url === url) await client.webhookEndpoints.del(endpoint.id);
    }
    const created = await client.webhookEndpoints.create({
      url,
      enabled_events: WEBHOOK_EVENTS,
      // Pin payloads to the version the installed SDK (and the component)
      // parse, rather than whatever the account default is.
      api_version: Stripe.API_VERSION as Stripe.WebhookEndpointCreateParams.ApiVersion,
      description: "Recall Desk: Convex subscription sync",
    });
    if (!created.secret) throw new Error("Stripe did not return a signing secret");
    return { endpointId: created.id, secret: created.secret };
  },
});
