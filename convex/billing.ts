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
  internalMutation,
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

/** Stripe subscription states that mean "this customer is already buying or
 * has bought": a new checkout on top of one of these would double-bill.
 * "incomplete" is a first payment still being confirmed. */
const BLOCKS_NEW_CHECKOUT = new Set(["active", "trialing", "past_due", "incomplete", "unpaid", "paused"]);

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

    const client = stripe();
    const prices = await client.prices.list({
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
    // Ask Stripe itself, not our mirror: if the webhook for a payment made a
    // minute ago is late (or failing), the mirror still says Free, and a
    // second checkout would bill the same person twice.
    const held = await client.subscriptions.list({ customer: customer.customerId, status: "all", limit: 20 });
    if (held.data.some((sub) => BLOCKS_NEW_CHECKOUT.has(sub.status))) {
      throw new ConvexError(
        "This desk already has a Plus subscription. If you have just paid, it can take a minute to show here; you do not need to pay again.",
      );
    }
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

/**
 * Owner tool: grant or remove complimentary Plus on an account, by email.
 *   npx convex run billing:setComplimentary '{"email":"x@example.com","on":true}' --prod
 * Internal, so no client can call it.
 */
export const setComplimentary = internalMutation({
  args: { email: v.string(), on: v.boolean() },
  returns: v.union(v.literal("updated"), v.literal("no such account")),
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .unique();
    if (user === null) return "no such account";
    await ctx.db.patch("users", user._id, { plusComp: args.on ? true : undefined });
    return "updated";
  },
});

/** The same gift, for an account known by its id (the refund tool below
 * reads the id from the subscription, so it never handles an address). */
export const setComplimentaryForUser = internalMutation({
  args: { userId: v.id("users"), on: v.boolean() },
  returns: v.union(v.literal("updated"), v.literal("no such account")),
  handler: async (ctx, args) => {
    const user = await ctx.db.get("users", args.userId);
    if (user === null) return "no such account";
    await ctx.db.patch("users", user._id, { plusComp: args.on ? true : undefined });
    return "updated";
  },
});

function secondsToIso(seconds: unknown): string | null {
  return typeof seconds === "number" && seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

/** When the period a subscription has paid for ends. Newer Stripe API
 * versions keep this on the subscription's items, older ones on the
 * subscription itself; read whichever is there. */
function paidThrough(subscription: Stripe.Subscription): string | null {
  const onItem = (subscription.items?.data?.[0] as { current_period_end?: number } | undefined)?.current_period_end;
  return secondsToIso(onItem ?? (subscription as unknown as { current_period_end?: number }).current_period_end);
}

function stripeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/**
 * Owner tool: every subscription in the Stripe account, without names or
 * addresses. Use it to find the id the refund tool needs.
 *   npx convex run billing:listSubscribers '{}' --prod
 */
export const listSubscribers = internalAction({
  args: {},
  returns: v.array(
    v.object({
      subscriptionId: v.string(),
      status: v.string(),
      stopsAtPeriodEnd: v.boolean(),
      paidThrough: v.union(v.string(), v.null()),
      startedAt: v.union(v.string(), v.null()),
      linkedToADesk: v.boolean(),
    }),
  ),
  handler: async () => {
    const list = await stripe().subscriptions.list({ status: "all", limit: 50 });
    return list.data.map((subscription) => ({
      subscriptionId: subscription.id,
      status: subscription.status,
      stopsAtPeriodEnd: subscription.cancel_at_period_end === true,
      paidThrough: paidThrough(subscription),
      startedAt: secondsToIso(subscription.created),
      linkedToADesk: typeof subscription.metadata?.userId === "string" && subscription.metadata.userId !== "",
    }));
  },
});

/**
 * Owner tool: give back the payment made on a subscription. Optionally keep
 * the desk on Plus as a gift, and optionally stop the subscription renewing.
 *   npx convex run billing:refundSubscription \
 *     '{"subscriptionId":"sub_...","keepPlus":true,"stopRenewal":true,"confirm":false}' --prod
 *
 * It moves real money, so it is deliberately narrow:
 * - Internal: no client can call it. Run it only on the owner's word.
 * - `confirm: false` changes nothing and reports what it would do.
 * - It refunds one payment in full, and only when the customer has exactly
 *   one successful payment that has not been refunded. Anything else is for
 *   the Stripe Dashboard, where a person can see what they are choosing.
 * - Steps run in the order that is safe to stop at: the gift first (so the
 *   desk never drops to Free in between), then the refund, then the renewal.
 *   A step that fails stops the ones after it, and the answer says which.
 */
export const refundSubscription = internalAction({
  args: {
    subscriptionId: v.string(),
    keepPlus: v.boolean(),
    stopRenewal: v.boolean(),
    confirm: v.boolean(),
  },
  returns: v.object({
    subscriptionStatus: v.string(),
    paidThrough: v.union(v.string(), v.null()),
    payment: v.union(v.null(), v.object({ id: v.string(), amount: v.number(), currency: v.string() })),
    keepPlus: v.string(),
    refund: v.string(),
    stopRenewal: v.string(),
  }),
  handler: async (ctx, args) => {
    const client = stripe();
    const subscription = await client.subscriptions.retrieve(args.subscriptionId);
    const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
    const intents = await client.paymentIntents.list({ customer: customerId, limit: 20, expand: ["data.latest_charge"] });
    const paid = intents.data.filter((intent) => intent.status === "succeeded");
    const base = {
      subscriptionStatus: subscription.status,
      paidThrough: paidThrough(subscription),
      keepPlus: "not done",
      refund: "not done",
      stopRenewal: "not done",
    };
    if (paid.length !== 1) {
      return { ...base, payment: null, refund: `stopped: this customer has ${paid.length} successful payments; this tool only handles exactly one` };
    }
    const intent = paid[0];
    const charge = typeof intent.latest_charge === "object" && intent.latest_charge !== null ? intent.latest_charge : null;
    const payment = { id: intent.id, amount: intent.amount_received / 100, currency: intent.currency };
    const alreadyRefunded = charge !== null && (charge.refunded === true || charge.amount_refunded > 0);
    const userId = subscription.metadata?.userId;
    if (!args.confirm) {
      return {
        ...base,
        payment,
        keepPlus: !args.keepPlus ? "not asked" : typeof userId === "string" && userId !== "" ? "would do" : "cannot: the subscription is not linked to a desk",
        refund: alreadyRefunded ? "already refunded" : "would do",
        stopRenewal: !args.stopRenewal ? "not asked" : subscription.cancel_at_period_end ? "already set" : "would do",
      };
    }

    let keepPlus = "not asked";
    if (args.keepPlus) {
      if (typeof userId !== "string" || userId === "") {
        return { ...base, payment, keepPlus: "stopped: the subscription is not linked to a desk" };
      }
      const outcome: "updated" | "no such account" = await ctx.runMutation(internal.billing.setComplimentaryForUser, {
        userId: userId as Id<"users">,
        on: true,
      });
      if (outcome !== "updated") return { ...base, payment, keepPlus: "stopped: no desk has that id" };
      keepPlus = "done";
    }

    let refund = "already refunded";
    if (!alreadyRefunded) {
      try {
        const made = await client.refunds.create(
          { payment_intent: intent.id, reason: "requested_by_customer" },
          { idempotencyKey: `recalldesk-refund-${intent.id}` },
        );
        refund = `done (${made.id}, ${made.status ?? "status unknown"})`;
      } catch (error) {
        return { ...base, payment, keepPlus, refund: `failed: ${stripeMessage(error)}` };
      }
    }

    let stopRenewal = "not asked";
    if (args.stopRenewal) {
      if (subscription.cancel_at_period_end) {
        stopRenewal = "already set";
      } else {
        try {
          await client.subscriptions.update(subscription.id, { cancel_at_period_end: true });
          stopRenewal = "done";
        } catch (error) {
          stopRenewal = `failed: ${stripeMessage(error)}`;
        }
      }
    }
    return { ...base, payment, keepPlus, refund, stopRenewal };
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
 * Does the configured key have every permission this app uses? Stripe keys
 * can be limited per resource, and a missing permission otherwise shows up
 * one failure at a time. Each probe is either a read of one row, or a write
 * sent WITHOUT its required parameters: Stripe checks the key's permission
 * before it validates the request, so a 400 means "allowed" and a 403 means
 * "this permission is missing" — and nothing is ever created (each write
 * also carries a parameter Stripe does not know, so it cannot succeed). Returns
 * Stripe's own message for each gap (it names the permission to add).
 */
export const checkStripeAccess = internalAction({
  args: {},
  returns: v.object({
    keyKind: v.string(),
    livemode: v.union(v.boolean(), v.null()),
    ready: v.boolean(),
    missing: v.array(v.object({ permission: v.string(), detail: v.string() })),
    allowed: v.array(v.string()),
  }),
  handler: async () => {
    const key = env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("STRIPE_SECRET_KEY is not set on this deployment");
    const keyKind = key.startsWith("sk_") ? "secret (unrestricted)" : key.startsWith("rk_") ? "secret (limited)" : key.startsWith("pk_") ? "PUBLISHABLE — wrong key" : "unknown";
    const probes: Array<{ permission: string; method: "GET" | "POST"; path: string }> = [
      { permission: "Products: read", method: "GET", path: "products?limit=1" },
      { permission: "Products: write", method: "POST", path: "products" },
      { permission: "Prices: read", method: "GET", path: "prices?limit=1" },
      { permission: "Prices: write", method: "POST", path: "prices" },
      { permission: "Customers: read", method: "GET", path: "customers?limit=1" },
      { permission: "Customers: write", method: "POST", path: "customers" },
      { permission: "Checkout Sessions: read", method: "GET", path: "checkout/sessions?limit=1" },
      { permission: "Checkout Sessions: write", method: "POST", path: "checkout/sessions" },
      { permission: "Customer portal: read", method: "GET", path: "billing_portal/configurations?limit=1" },
      { permission: "Customer portal: write (configurations)", method: "POST", path: "billing_portal/configurations" },
      { permission: "Customer portal: write (sessions)", method: "POST", path: "billing_portal/sessions" },
      { permission: "Webhook Endpoints: read", method: "GET", path: "webhook_endpoints?limit=1" },
      { permission: "Webhook Endpoints: write", method: "POST", path: "webhook_endpoints" },
      { permission: "Subscriptions: read", method: "GET", path: "subscriptions?limit=1" },
      { permission: "Invoices: read", method: "GET", path: "invoices?limit=1" },
      { permission: "Charges: read", method: "GET", path: "charges?limit=1" },
      { permission: "PaymentIntents: read", method: "GET", path: "payment_intents?limit=1" },
    ];
    const missing: Array<{ permission: string; detail: string }> = [];
    const allowed: string[] = [];
    let livemode: boolean | null = null;
    for (const probe of probes) {
      const res = await fetch(`https://api.stripe.com/v1/${probe.path}`, {
        method: probe.method,
        headers: {
          Authorization: `Bearer ${key}`,
          ...(probe.method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        // An unknown parameter makes every write probe a guaranteed 400:
        // a bare POST to /customers, for one, would otherwise create a row.
        body: probe.method === "POST" ? "recalldesk_permission_probe=1" : undefined,
      });
      const live = res.headers.get("stripe-livemode");
      if (live !== null) livemode = live === "true";
      if (res.status === 401 || res.status === 403) {
        let detail = `HTTP ${res.status}`;
        try {
          const json = (await res.json()) as { error?: { message?: string } };
          if (json.error?.message) detail = json.error.message.slice(0, 400);
        } catch {
          // keep the status
        }
        missing.push({ permission: probe.permission, detail });
      } else {
        // 200 for reads; 400 for the deliberately incomplete writes.
        allowed.push(`${probe.permission} (${res.status})`);
      }
    }
    return { keyKind, livemode, ready: missing.length === 0 && !key.startsWith("pk_"), missing, allowed };
  },
});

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
