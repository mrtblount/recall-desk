/// <reference types="vite/client" />
import stripeComponent from "@convex-dev/stripe/test";
import workpool from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PLUS_REQUIRED_FOR_DRAFT } from "./claims";
import { FREE_ITEM_LIMIT, PLUS_ITEM_LIMIT } from "./plans";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

/** Plans are read from the Stripe component's tables, and item inserts
 * enqueue adjudication on the llmPool workpool, so both are registered. */
function setup() {
  const t = convexTest(schema, modules);
  workpool.register(t, "llmPool");
  stripeComponent.register(t, "stripe");
  return t;
}
type T = ReturnType<typeof setup>;

async function newUser(t: T, tag = "t1") {
  return await t.run(
    async (ctx) => await ctx.db.insert("users", { email: `${tag}@four30.co`, userTag: tag }),
  );
}

async function seedItems(t: T, userId: Id<"users">, count: number) {
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("items", {
        userId,
        sourceMessageId: `seed:${i}`,
        product: `Seeded item ${i}`,
        confidence: 1,
        status: "active",
      });
    }
  });
}

/** What the webhook route does when Stripe reports a subscription. */
async function subscribe(t: T, userId: Id<"users">, status: string, id = "sub_1") {
  await t.run(async (ctx) => {
    await ctx.runMutation(components.stripe.private.handleSubscriptionCreated, {
      stripeSubscriptionId: id,
      stripeCustomerId: "cus_1",
      status,
      currentPeriodEnd: 1_900_000_000,
      cancelAtPeriodEnd: false,
      priceId: "price_plus_yearly",
      metadata: { userId },
    });
  });
}

const receipt = (products: string[]) => ({
  is_receipt: true,
  retailer: "Target",
  order_date: "2026-12-01",
  confidence: 0.9,
  items: products.map((product) => ({
    product, brand: "", model: "", upc: "", ndc: "", lot: "", category: "", quantity: 1,
  })),
});

test("a free desk holds exactly the free limit; the next typed-in item is refused with the upgrade message", async () => {
  const t = setup();
  const userId = await newUser(t);
  await seedItems(t, userId, FREE_ITEM_LIMIT - 1);
  const asOwner = t.withIdentity({ subject: `${userId}|s` });

  await asOwner.mutation(api.items.addManualItem, { product: "The tenth thing" });
  await expect(
    asOwner.mutation(api.items.addManualItem, { product: "One too many" }),
  ).rejects.toThrow(/free desk is full \(10 items\).*Upgrade to Plus/);

  // The refusal spent nothing: no item, and no ledger row against the daily cap.
  const items = await t.run(async (ctx) => await ctx.db.query("items").collect());
  expect(items).toHaveLength(FREE_ITEM_LIMIT);
  const ledger = await t.run(async (ctx) => await ctx.db.query("emailsProcessed").collect());
  expect(ledger).toHaveLength(1);

  // Removing an item makes room again: dismissed items do not count.
  await asOwner.mutation(api.items.dismissItem, { itemId: items[0]._id });
  const { itemId } = await asOwner.mutation(api.items.addManualItem, { product: "Fits now" });
  expect(itemId).toBeTruthy();
});

test("a receipt bigger than the room left adds what fits and counts the rest", async () => {
  const t = setup();
  const userId = await newUser(t);
  await seedItems(t, userId, FREE_ITEM_LIMIT - 2);
  await t.run(async (ctx) => {
    await ctx.db.insert("emailsProcessed", {
      messageId: "paste:big", userId, classification: "receipt", itemIdsCreated: [], manual: true,
    });
  });
  const out = await t.mutation(internal.items.createFromExtraction, {
    messageId: "paste:big",
    userId,
    extraction: receipt(["A", "B", "C", "D", "E"]),
  });
  expect(out.itemsCreated).toBe(2);
  expect(out.skippedForLimit).toBe(3);
  expect(out.limitMessage).toMatch(/free desk is full/);

  const active = await t.run(async (ctx) => await ctx.db.query("items").collect());
  expect(active).toHaveLength(FREE_ITEM_LIMIT);
  const ledger = await t.run(
    async (ctx) =>
      await ctx.db
        .query("emailsProcessed")
        .withIndex("by_messageId", (q) => q.eq("messageId", "paste:big"))
        .unique(),
  );
  expect(ledger!.itemIdsCreated).toHaveLength(2);
  expect(ledger!.classification).toBe("receipt");
  expect(ledger!.error).toMatch(/3 item\(s\) not added/);
});

test("a receipt that fits nothing is terminal, so the stalled-extraction cron can never re-read it", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
  const t = setup();
  const userId = await newUser(t);
  await seedItems(t, userId, FREE_ITEM_LIMIT);
  await t.run(async (ctx) => {
    await ctx.db.insert("emailsProcessed", {
      messageId: "<full-desk@example>", inboxId: "receipts@agentmail.to", userId,
      classification: "receipt", itemIdsCreated: [],
    });
    // Control row: a budget-halted receipt, which the cron MUST pick up.
    await ctx.db.insert("emailsProcessed", {
      messageId: "<halted@example>", inboxId: "receipts@agentmail.to", userId,
      classification: "receipt", itemIdsCreated: [], error: "daily LLM budget exhausted",
    });
  });
  const out = await t.mutation(internal.items.createFromExtraction, {
    messageId: "<full-desk@example>",
    userId,
    extraction: receipt(["A", "B"]),
  });
  expect(out).toMatchObject({ itemsCreated: 0, skippedForLimit: 2 });
  const ledger = await t.run(
    async (ctx) =>
      await ctx.db
        .query("emailsProcessed")
        .withIndex("by_messageId", (q) => q.eq("messageId", "<full-desk@example>"))
        .unique(),
  );
  expect(ledger!.classification).toBe("over_limit");
  expect(ledger!.error).toMatch(/2 item\(s\) not added/);

  // Past the cron's 30-minute settle window, it re-enqueues the halted
  // receipt and leaves the over-limit one alone: exactly one, not two.
  vi.setSystemTime(new Date("2026-12-08T12:45:00Z"));
  const retried = await t.mutation(internal.email.retryStalledExtractions, {});
  expect(retried.reenqueued).toBe(1);
  const after = await t.run(
    async (ctx) =>
      await ctx.db
        .query("emailsProcessed")
        .withIndex("by_messageId", (q) => q.eq("messageId", "<full-desk@example>"))
        .unique(),
  );
  expect(after!.classification).toBe("over_limit");
  expect(after!.error).toMatch(/not added/); // the cron clears `error` on rows it retries
});

test("an active subscription lifts the limit; so do trialing and past_due; canceled and incomplete do not", async () => {
  for (const [status, expected] of [
    ["active", "plus"],
    ["trialing", "plus"],
    ["past_due", "plus"],
    ["canceled", "free"],
    ["incomplete", "free"],
    ["unpaid", "free"],
  ] as const) {
    const t = setup();
    const userId = await newUser(t);
    await subscribe(t, userId, status);
    const plan = await t.query(internal.billing.planOf, { userId });
    expect(plan, status).toBe(expected);
  }
});

test("Plus accepts the item a free desk refuses, and ending the subscription restores the free limit without removing items", async () => {
  const t = setup();
  const userId = await newUser(t);
  await seedItems(t, userId, FREE_ITEM_LIMIT);
  const asOwner = t.withIdentity({ subject: `${userId}|s` });
  await expect(asOwner.mutation(api.items.addManualItem, { product: "Blocked on free" })).rejects.toThrow(
    /free desk is full/,
  );

  await subscribe(t, userId, "active");
  await asOwner.mutation(api.items.addManualItem, { product: "Allowed on Plus" });
  let plan = await asOwner.query(api.billing.myPlan, {});
  expect(plan).toMatchObject({
    plan: "plus",
    itemLimit: PLUS_ITEM_LIMIT,
    itemsUsed: FREE_ITEM_LIMIT + 1,
    full: false,
    complimentary: false,
    subscription: { status: "active", cancelAtPeriodEnd: false, periodEndsAt: 1_900_000_000_000 },
  });

  // Stripe reports the subscription ended.
  await t.run(async (ctx) => {
    await ctx.runMutation(components.stripe.private.handleSubscriptionDeleted, {
      stripeSubscriptionId: "sub_1",
    });
  });
  plan = await asOwner.query(api.billing.myPlan, {});
  expect(plan).toMatchObject({ plan: "free", itemLimit: FREE_ITEM_LIMIT, full: true, subscription: null });
  // Nothing was taken away…
  const items = await t.run(async (ctx) => await ctx.db.query("items").collect());
  expect(items.filter((i) => i.status === "active")).toHaveLength(FREE_ITEM_LIMIT + 1);
  // …but nothing more fits until the desk is under the free limit.
  await expect(asOwner.mutation(api.items.addManualItem, { product: "After cancel" })).rejects.toThrow(
    /free desk is full/,
  );
});

test("one user's subscription never upgrades another user's desk", async () => {
  const t = setup();
  const payer = await newUser(t, "payer");
  const other = await newUser(t, "other");
  await subscribe(t, payer, "active");
  expect(await t.query(internal.billing.planOf, { userId: payer })).toBe("plus");
  expect(await t.query(internal.billing.planOf, { userId: other })).toBe("free");
});

test("complimentary Plus is a flag on the account, with no subscription", async () => {
  const t = setup();
  const userId = await newUser(t);
  await t.run(async (ctx) => await ctx.db.patch("users", userId, { plusComp: true }));
  const plan = await t.withIdentity({ subject: `${userId}|s` }).query(api.billing.myPlan, {});
  expect(plan).toMatchObject({ plan: "plus", complimentary: true, subscription: null, canManageBilling: false });
});

test("the owner's gift by account id turns Plus on and off, and says so when there is no such desk", async () => {
  const t = setup();
  const userId = await newUser(t);
  const as = t.withIdentity({ subject: `${userId}|s` });
  expect(await as.query(api.billing.myPlan, {})).toMatchObject({ plan: "free", complimentary: false });

  expect(await t.mutation(internal.billing.setComplimentaryForUser, { userId, on: true })).toBe("updated");
  expect(await as.query(api.billing.myPlan, {})).toMatchObject({ plan: "plus", complimentary: true });

  expect(await t.mutation(internal.billing.setComplimentaryForUser, { userId, on: false })).toBe("updated");
  expect(await as.query(api.billing.myPlan, {})).toMatchObject({ plan: "free", complimentary: false });

  await t.run(async (ctx) => await ctx.db.delete("users", userId));
  expect(await t.mutation(internal.billing.setComplimentaryForUser, { userId, on: true })).toBe("no such account");
});

test("myPlan is null when signed out and never claims billing is ready without both Stripe secrets", async () => {
  const t = setup();
  expect(await t.query(api.billing.myPlan, {})).toBeNull();
  const userId = await newUser(t);
  const plan = await t.withIdentity({ subject: `${userId}|s` }).query(api.billing.myPlan, {});
  expect(plan).toMatchObject({ plan: "free", itemsUsed: 0, full: false, billingReady: false });
});

test("checkout and the billing portal refuse signed-out callers, and checkout is closed until Stripe is configured", async () => {
  const t = setup();
  await expect(t.action(api.billing.startCheckout, { interval: "yearly" })).rejects.toThrow(/Sign in/);
  await expect(t.action(api.billing.openBillingPortal, {})).rejects.toThrow(/Sign in/);
  const userId = await newUser(t);
  const asOwner = t.withIdentity({ subject: `${userId}|s` });
  await expect(asOwner.action(api.billing.startCheckout, { interval: "yearly" })).rejects.toThrow(
    /not open for sign-ups yet/,
  );
  await expect(asOwner.action(api.billing.openBillingPortal, {})).rejects.toThrow(/no billing to manage/);
});

test("claim drafting is refused on Free before anything is read or billed", async () => {
  const t = setup();
  const userId = await newUser(t);
  const matchId = await t.run(async (ctx) => {
    const recallId = await ctx.db.insert("recalls", {
      source: "cpsc", sourceId: "1", url: "https://cpsc.gov/x", title: "T",
      description: "", brandNames: [], productDesc: "", upcs: [], hazard: "h",
      remedySummary: "", remedyOptions: [], publishedAt: 1, lastSeenAt: 1,
      contentHash: "h", status: "active",
    });
    const itemId = await ctx.db.insert("items", {
      userId, sourceMessageId: "m", product: "P", confidence: 1, status: "active",
    });
    return await ctx.db.insert("matches", {
      userId, itemId, recallId, matchScore: 0.9, prefilterScore: 20, matchRationale: "r", state: "notified",
    });
  });
  await expect(
    t.withIdentity({ subject: `${userId}|s` }).action(api.claims.draftClaim, { matchId }),
  ).rejects.toThrow(PLUS_REQUIRED_FOR_DRAFT);
  expect(await t.run(async (ctx) => await ctx.db.query("claims").collect())).toHaveLength(0);
  expect(await t.run(async (ctx) => await ctx.db.query("llmUsage").collect())).toHaveLength(0);
});

test("a claim the user sent from their own email is recorded, can be reopened, and belongs only to its owner", async () => {
  const t = setup();
  const userId = await newUser(t);
  const stranger = await newUser(t, "stranger");
  const { claimId, matchId } = await t.run(async (ctx) => {
    const recallId = await ctx.db.insert("recalls", {
      source: "cpsc", sourceId: "1", url: "https://cpsc.gov/x", title: "T",
      description: "", brandNames: [], productDesc: "", upcs: [], hazard: "h",
      remedySummary: "", remedyOptions: [], publishedAt: 1, lastSeenAt: 1,
      contentHash: "h", status: "active",
    });
    const itemId = await ctx.db.insert("items", {
      userId, sourceMessageId: "m", product: "P", confidence: 1, status: "active",
    });
    const matchId = await ctx.db.insert("matches", {
      userId, itemId, recallId, matchScore: 0.9, prefilterScore: 20, matchRationale: "r", state: "claim_ready",
    });
    const claimId = await ctx.db.insert("claims", {
      matchId, userId, channel: "email", recipient: "claims@maker.example",
      draftSubject: "s", draftBody: "b", state: "draft",
    });
    return { claimId, matchId };
  });
  const asOwner = t.withIdentity({ subject: `${userId}|s` });
  const asStranger = t.withIdentity({ subject: `${stranger}|s` });

  await expect(asStranger.mutation(api.claims.markClaimSentByUser, { claimId })).rejects.toThrow(/claim not found/);

  // A maker's address is not on the owner's send allowlist, so the desk
  // tells the user up front that this one goes out from their own email.
  const view = await asOwner.query(api.claims.claimForMatch, { matchId });
  expect(view!.canSendFromDesk).toBe(false);

  await asOwner.mutation(api.claims.markClaimSentByUser, { claimId });
  let claim = await t.run(async (ctx) => await ctx.db.get("claims", claimId));
  expect(claim).toMatchObject({ state: "sent" });
  expect(claim!.threadId).toBeUndefined();
  expect((await t.run(async (ctx) => await ctx.db.get("matches", matchId)))!.state).toBe("claim_sent");
  const sent = (await t.run(async (ctx) => await ctx.db.query("claimEvents").collect())).find(
    (e) => e.kind === "sent",
  );
  expect(sent!.payload).toEqual({ via: "own_email" });
  await expect(asOwner.mutation(api.claims.markClaimSentByUser, { claimId })).rejects.toThrow(/already been sent/);

  await expect(asStranger.mutation(api.claims.reopenSelfSentClaim, { claimId })).rejects.toThrow(/claim not found/);
  await asOwner.mutation(api.claims.reopenSelfSentClaim, { claimId });
  claim = await t.run(async (ctx) => await ctx.db.get("claims", claimId));
  expect(claim!.state).toBe("draft");

  // A claim Recall Desk itself transmitted (it has a thread) can never be reopened.
  await t.run(async (ctx) => await ctx.db.patch("claims", claimId, { state: "sent", threadId: "th_1" }));
  await expect(asOwner.mutation(api.claims.reopenSelfSentClaim, { claimId })).rejects.toThrow(/sent yourself/);
});

test("a forwarded receipt for a full desk is ledgered as over_limit and never read; with room it is read as usual", async () => {
  vi.stubEnv("AGENTMAIL_RECEIPTS_ADDRESS", "recalldesk@agentmail.to");
  try {
    const t = setup();
    const full = await newUser(t, "fulldesk");
    const roomy = await newUser(t, "roomydesk");
    await seedItems(t, full, FREE_ITEM_LIMIT);
    const mail = (id: string, tag: string) => ({
      message: {
        message_id: id,
        inbox_id: "recalldesk@agentmail.to",
        thread_id: `thread-${id}`,
        from: "Shop <orders@shop.example>",
        to: [`recalldesk+${tag}@agentmail.to`],
        subject: "Your order confirmation",
        preview: "Thanks for your purchase",
        text: "Order #1: one stroller",
      },
      thread: {},
      eventId: `evt-${id}`,
    });
    await t.mutation(internal.email.onMessageReceived, mail("<m-full@example>", "fulldesk"));
    await t.mutation(internal.email.onMessageReceived, mail("<m-roomy@example>", "roomydesk"));
    const rows = await t.run(async (ctx) => await ctx.db.query("emailsProcessed").collect());
    const forFull = rows.find((r) => r.messageId === "<m-full@example>");
    const forRoomy = rows.find((r) => r.messageId === "<m-roomy@example>");
    expect(forFull).toMatchObject({ userId: full, classification: "over_limit" });
    expect(forFull!.error).toMatch(/desk full on the free plan \(10 items\): receipt not read/);
    expect(forRoomy).toMatchObject({ userId: roomy, classification: "receipt" });
    expect(forRoomy!.error).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a forwarded receipt keeps counting toward the daily cap after it is reclassified", async () => {
  vi.stubEnv("AGENTMAIL_RECEIPTS_ADDRESS", "recalldesk@agentmail.to");
  try {
    const t = setup();
    const userId = await newUser(t, "capped");
    // Twenty forwarded receipts whose model call was spent, then reclassified:
    // some were not receipts after all, some found no room on the plan.
    await t.run(async (ctx) => {
      for (let i = 0; i < 20; i++) {
        await ctx.db.insert("emailsProcessed", {
          messageId: `<spent-${i}@example>`,
          userId,
          classification: i % 2 === 0 ? "unknown" : "over_limit",
          itemIdsCreated: [],
          spentExtraction: true,
        });
      }
    });
    await t.mutation(internal.email.onMessageReceived, {
      message: {
        message_id: "<the-21st@example>",
        inbox_id: "recalldesk@agentmail.to",
        thread_id: "t-21",
        from: "Shop <orders@shop.example>",
        to: ["recalldesk+capped@agentmail.to"],
        subject: "Your order confirmation",
        preview: "Thanks for your purchase",
        text: "Order #21",
      },
      thread: {},
      eventId: "evt-21",
    });
    const row = await t.run(
      async (ctx) =>
        await ctx.db
          .query("emailsProcessed")
          .withIndex("by_messageId", (q) => q.eq("messageId", "<the-21st@example>"))
          .unique(),
    );
    // Capped: ledgered without a model call, and not marked as spent.
    expect(row).toMatchObject({ classification: "unknown" });
    expect(row!.spentExtraction).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a desk of any size can be read to the end, and dismissed rows never hide active ones", async () => {
  const t = setup();
  const userId = await newUser(t, "bigdesk");
  await t.run(async (ctx) => {
    // 130 active items, then 150 newer rows that have all been dismissed.
    for (let i = 0; i < 130; i++) {
      await ctx.db.insert("items", { userId, sourceMessageId: `a:${i}`, product: `Active ${i}`, confidence: 1, status: "active" });
    }
    for (let i = 0; i < 150; i++) {
      await ctx.db.insert("items", { userId, sourceMessageId: `d:${i}`, product: `Gone ${i}`, confidence: 1, status: "dismissed" });
    }
  });
  const asOwner = t.withIdentity({ subject: `${userId}|s` });

  // The older bundle's list: 100 active items, not an empty list behind 100 dismissed rows.
  const legacy = await asOwner.query(api.items.myItems, {});
  expect(legacy).toHaveLength(100);
  expect(legacy.every((i) => i.status === "active")).toBe(true);

  // The desk header counts what is actually watched (capped at 101 for display).
  const desk = await asOwner.query(api.users.myDesk, {});
  expect(desk!.itemsCount).toBe(101);

  // Paging reaches every active item exactly once.
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const out: { page: Array<{ product: string; status: string }>; isDone: boolean; continueCursor: string } =
      await asOwner.query(api.items.myItemsPage, { paginationOpts: { numItems: 24, cursor } });
    for (const item of out.page) {
      expect(item.status).toBe("active");
      seen.add(item.product);
    }
    if (out.isDone) break;
    cursor = out.continueCursor;
  }
  expect(seen.size).toBe(130);

  // Signed out: an empty page, not an error.
  expect(await t.query(api.items.myItemsPage, { paginationOpts: { numItems: 5, cursor: null } })).toMatchObject({
    page: [],
    isDone: true,
  });
});

test("the send allowlist accepts exactly one plain address, so a list can never ride in on an allowed domain", async () => {
  vi.stubEnv("ALLOWED_RECIPIENTS", "owner@four30.co, @four30.co, recalldesk@agentmail.to");
  try {
    const { isAllowedRecipient, assertAllowedRecipient } = await import("./mail");
    // Still allowed, exactly as before.
    expect(isAllowedRecipient("owner@four30.co")).toBe(true);
    expect(isAllowedRecipient("  Anyone@Four30.co ")).toBe(true);
    expect(isAllowedRecipient("recalldesk+test@agentmail.to")).toBe(true);
    // Still refused.
    expect(isAllowedRecipient("claims@maker.example")).toBe(false);
    expect(isAllowedRecipient("x@evilfour30.co")).toBe(false);
    // Refused now: anything that is not a single bare address.
    for (const sneaky of [
      "stranger@evil.example, x@four30.co",
      "stranger@evil.example;x@four30.co",
      "stranger@evil.example x@four30.co",
      "Stranger <stranger@evil.example>, <x@four30.co>",
      "stranger@evil.example\nbcc: x@four30.co",
      "x@four30.co>",
      "",
    ]) {
      expect(isAllowedRecipient(sneaky), JSON.stringify(sneaky)).toBe(false);
      expect(() => assertAllowedRecipient(sneaky), JSON.stringify(sneaky)).toThrow(/allowlist/);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
