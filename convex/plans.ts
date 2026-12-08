/**
 * The plans, in one place. Pure constants: imported by the backend (limits,
 * checkout), the server-rendered pricing page, and the React app.
 *
 * Only limits that the server actually enforces are listed as features.
 */

export type PlanId = "free" | "plus";
export type BillingInterval = "monthly" | "yearly";

/** Watched items a free desk can hold. */
export const FREE_ITEM_LIMIT = 10;
/** Watched items a Plus desk can hold. */
export const PLUS_ITEM_LIMIT = 1000;

export function itemLimitFor(plan: PlanId): number {
  return plan === "plus" ? PLUS_ITEM_LIMIT : FREE_ITEM_LIMIT;
}

/** Prices in whole US dollars. Stripe is the source of truth for what is
 * charged; these are what the pricing copy shows and what the setup script
 * creates, so change them together. */
export const PLUS_PRICE_USD: Record<BillingInterval, number> = {
  monthly: 5,
  yearly: 48,
};

/** Stripe price lookup keys: the same code finds the right price in a
 * sandbox and in the live account without per-environment price ids. */
export const PLUS_LOOKUP_KEY: Record<BillingInterval, string> = {
  monthly: "recalldesk_plus_monthly",
  yearly: "recalldesk_plus_yearly",
};

export const PLAN_NAME: Record<PlanId, string> = {
  free: "Free",
  plus: "Plus",
};

export const PLAN_FEATURES: Record<PlanId | "business", string[]> = {
  free: [
    `Watch up to ${FREE_ITEM_LIMIT} things you own`,
    "Add items by photo, pasted text, typing or a forwarded receipt",
    "Email alert when a recall matches something you own",
    "Remedy steps and official links for every match",
    "The full public recall board and search",
  ],
  plus: [
    `Watch up to ${PLUS_ITEM_LIMIT.toLocaleString("en-US")} things you own`,
    "Everything in Free",
    "Claim emails drafted for you from the recall's own instructions",
    "A claim timeline for every match you act on",
    "Cancel any time from your desk",
  ],
  business: [
    "For resale shops, daycares, property managers and small retailers",
    "Inventory in bulk rather than one receipt at a time",
    "Higher-volume use of the recall API",
    "More than one person on a desk",
  ],
};
