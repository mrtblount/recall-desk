import { calculateRateLimit, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { v } from "convex/values";
import { components } from "../_generated/api";
import { internalMutation } from "../_generated/server";

/**
 * A per-caller request limit for the two surfaces built for programs: the
 * JSON API and the MCP endpoint. Both are free and need no key, so without a
 * limit one script could run up the bill for everyone. The pages people and
 * search crawlers read are never limited.
 *
 * The limit is generous on purpose (two requests a second, with a full
 * minute's worth available as a burst): reading the whole corpus through the
 * API takes about 60 requests.
 */
export const REQUESTS_PER_MINUTE = 120;

export type Surface = "api" | "mcp";

const limiter = new RateLimiter(components.rateLimiter, {
  api: { kind: "token bucket", rate: REQUESTS_PER_MINUTE, period: MINUTE },
  mcp: { kind: "token bucket", rate: REQUESTS_PER_MINUTE, period: MINUTE },
});

/**
 * The caller's network address as one limit group. An IPv4 address is its own
 * group. An IPv6 caller usually holds a whole /64 and can change the rest of
 * the address at will, so the group is the /64. Anything else is used as it
 * came. Null when there is nothing to go on.
 */
export function addressGroup(raw: string | null): string | null {
  const value = (raw ?? "").trim().toLowerCase().slice(0, 64);
  if (value === "") return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped) return mapped[1];
  if (!/^[0-9a-f:]+$/.test(value) || !value.includes(":")) return value;
  const halves = value.split("::");
  if (halves.length > 2) return value;
  const left = halves[0] === "" ? [] : halves[0].split(":");
  const right = halves.length === 1 || halves[1] === "" ? [] : halves[1].split(":");
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return value;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.some((group) => group === "" || group.length > 4)) return value;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The key a caller's counter is kept under: a hash of the address group, so
 * the database never holds the address itself. Null when the request carries
 * no address we can trust, in which case the caller is not limited.
 *
 * Only `cf-connecting-ip` is read. Every request reaches the deployment
 * through Cloudflare, which sets that header itself and refuses a request
 * that arrives with one (checked 2026-12-09: a forged `cf-connecting-ip` gets
 * a 403 from Cloudflare, and a forged `x-forwarded-for` is replaced).
 */
export async function callerKey(req: Request): Promise<string | null> {
  const group = addressGroup(req.headers.get("cf-connecting-ip"));
  if (group === null) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`recall-desk-limit:${group}`));
  return [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type LimitState = {
  /** False when this request is over the limit and must be refused. */
  ok: boolean;
  /** Whole requests left right now. */
  remaining: number;
  /** Seconds until the allowance is back to full, or, when refused, until
   * one request is available again. */
  resetSeconds: number;
};

/**
 * Response headers that tell a client where it stands. `RateLimit-Policy`
 * and `RateLimit` follow the current IETF draft
 * (draft-ietf-httpapi-ratelimit-headers-12); the three older names are what
 * most clients written before it look for. `Retry-After` goes on a refusal.
 */
export function limitHeaders(state: LimitState): Record<string, string> {
  const headers: Record<string, string> = {
    "RateLimit-Policy": `"default";q=${REQUESTS_PER_MINUTE};w=60`,
    RateLimit: `"default";a=${state.remaining};w=${state.resetSeconds}`,
    "RateLimit-Limit": String(REQUESTS_PER_MINUTE),
    "RateLimit-Remaining": String(state.remaining),
    "RateLimit-Reset": String(state.resetSeconds),
  };
  if (!state.ok) headers["Retry-After"] = String(state.resetSeconds);
  return headers;
}

/** The names above, for `Access-Control-Expose-Headers`: without it a script
 * on another site can call the API but cannot read these. */
export const LIMIT_HEADER_NAMES = "RateLimit-Policy, RateLimit, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After";

/**
 * True when the counter could not be written because other requests from the
 * same caller were writing it at the same moment. Convex retries such a
 * write a few times and then gives up with this message (seen on the dev
 * deployment, 2026-12-09, under 40 simultaneous requests from one address).
 * It only happens to a caller sending many requests at once, so it is
 * treated as being over the limit; letting those through would exempt
 * exactly the caller the limit is for.
 */
export function isWriteConflict(message: string): boolean {
  return /changed while this mutation was being run|docs\.convex\.dev\/error#1\b/.test(message);
}

/** What a caller is told when their own simultaneous requests collided. */
export const COLLIDED: LimitState = { ok: false, remaining: 0, resetSeconds: 1 };

/** Count one request against a caller and say where they stand. */
export const take = internalMutation({
  args: { surface: v.union(v.literal("api"), v.literal("mcp")), caller: v.string() },
  returns: v.object({ ok: v.boolean(), remaining: v.number(), resetSeconds: v.number() }),
  handler: async (ctx, args): Promise<LimitState> => {
    const status = await limiter.limit(ctx, args.surface, { key: args.caller });
    if (!status.ok) {
      return { ok: false, remaining: 0, resetSeconds: Math.max(1, Math.ceil((status.retryAfter ?? 1000) / 1000)) };
    }
    const stored = await limiter.getValue(ctx, args.surface, { key: args.caller });
    const now = calculateRateLimit({ value: stored.value, ts: stored.ts }, stored.config, Date.now(), 0);
    const perMs = REQUESTS_PER_MINUTE / MINUTE;
    return {
      ok: true,
      remaining: Math.max(0, Math.floor(now.value)),
      resetSeconds: Math.max(1, Math.ceil((REQUESTS_PER_MINUTE - now.value) / perMs / 1000)),
    };
  },
});

/**
 * Forget every counter. Run daily: a counter only matters for a minute, the
 * limiter never removes one by itself, and nothing derived from a caller's
 * address should be kept longer than it is useful.
 */
export const clear = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.runMutation(components.rateLimiter.lib.clearAll, {});
    return null;
  },
});
