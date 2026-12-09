/// <reference types="vite/client" />
import rateLimiter from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { openApi } from "./site/api";
import { addressGroup, callerKey, isWriteConflict, limitHeaders, REQUESTS_PER_MINUTE } from "./site/limits";
import { developersPage, privacyPage } from "./site/staticPages";

// convex-test resolves function modules relative to the convex/ directory,
// so this file lives at its root rather than beside the code in site/.
const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

function backend() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  return t;
}

const request = (headers: Record<string, string>) => new Request("https://www.recalldesk.store/api/v1/recalls", { headers });

test("an IPv4 caller is its own group and an IPv6 caller is grouped by /64", () => {
  expect(addressGroup("203.0.113.9")).toBe("203.0.113.9");
  expect(addressGroup(" 203.0.113.9 ")).toBe("203.0.113.9");
  expect(addressGroup("::ffff:203.0.113.9")).toBe("203.0.113.9");
  // Two addresses in one /64 are the same caller; a different /64 is not.
  expect(addressGroup("2001:db8:12:3400:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:12:3400::/64");
  expect(addressGroup("2001:0DB8:0012:3400::1")).toBe("2001:db8:12:3400::/64");
  expect(addressGroup("2001:db8:12:3401::1")).toBe("2001:db8:12:3401::/64");
  expect(addressGroup("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(addressGroup("::1")).toBe("0:0:0:0::/64");
});

test("an address that is not understood is still a group of its own, and nothing is no group", () => {
  expect(addressGroup("not-an-address")).toBe("not-an-address");
  expect(addressGroup("1:2:3:4:5:6:7:8:9")).toBe("1:2:3:4:5:6:7:8:9");
  expect(addressGroup("")).toBeNull();
  expect(addressGroup("   ")).toBeNull();
  expect(addressGroup(null)).toBeNull();
});

test("the caller key is a hash, reads only Cloudflare's header and is stable", async () => {
  const key = await callerKey(request({ "cf-connecting-ip": "203.0.113.9" }));
  expect(key).toMatch(/^[0-9a-f]{32}$/);
  expect(key).not.toContain("203");
  expect(await callerKey(request({ "cf-connecting-ip": "203.0.113.9" }))).toBe(key);
  expect(await callerKey(request({ "cf-connecting-ip": "203.0.113.10" }))).not.toBe(key);
  // Same /64, same caller.
  expect(await callerKey(request({ "cf-connecting-ip": "2001:db8:12:3400::1" }))).toBe(
    await callerKey(request({ "cf-connecting-ip": "2001:db8:12:3400:ffff::2" })),
  );
  // A header the caller can set says nothing about who they are.
  expect(await callerKey(request({ "x-forwarded-for": "203.0.113.9", "x-real-ip": "203.0.113.9" }))).toBeNull();
  expect(await callerKey(request({}))).toBeNull();
});

test("the headers say the limit, what is left and when to come back", () => {
  expect(limitHeaders({ ok: true, remaining: 117, resetSeconds: 2 })).toEqual({
    "RateLimit-Policy": `"default";q=${REQUESTS_PER_MINUTE};w=60`,
    RateLimit: '"default";a=117;w=2',
    "RateLimit-Limit": String(REQUESTS_PER_MINUTE),
    "RateLimit-Remaining": "117",
    "RateLimit-Reset": "2",
  });
  // Retry-After only on a refusal, and never earlier than the window the
  // RateLimit header gives.
  const refused = limitHeaders({ ok: false, remaining: 0, resetSeconds: 1 });
  expect(refused["Retry-After"]).toBe("1");
  expect(refused.RateLimit).toBe('"default";a=0;w=1');
});

test("only a caller's own colliding requests count as a refusal; any other failure does not", () => {
  // The message Convex gave on the dev deployment under 40 simultaneous requests.
  expect(
    isWriteConflict(
      'Documents read from or written to the "rateLimits" table changed while this mutation was being run and on every subsequent retry. Another call to this mutation changed the document with ID "j9790ddrm4mrhgd0zzp060fw058ks28c". See https://docs.convex.dev/error#1',
    ),
  ).toBe(true);
  expect(isWriteConflict("Could not find public function for 'lib:rateLimit'")).toBe(false);
  expect(isWriteConflict("See https://docs.convex.dev/error#10")).toBe(false);
  expect(isWriteConflict("")).toBe(false);
});

test("a caller gets the full allowance, is refused once it is spent and gets it back over time", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 9, 12, 0, 0));
  const t = backend();
  const take = (caller: string, surface: "api" | "mcp" = "api") => t.mutation(internal.site.limits.take, { surface, caller });

  const first = await take("caller-a");
  expect(first).toEqual({ ok: true, remaining: REQUESTS_PER_MINUTE - 1, resetSeconds: 1 });

  for (let i = 0; i < REQUESTS_PER_MINUTE - 2; i++) await take("caller-a");
  const last = await take("caller-a");
  expect(last.ok).toBe(true);
  expect(last.remaining).toBe(0);
  expect(last.resetSeconds).toBe(60);

  const refused = await take("caller-a");
  expect(refused).toEqual({ ok: false, remaining: 0, resetSeconds: 1 });

  // Someone else is not affected, and neither is the same caller's allowance
  // on the other surface.
  expect((await take("caller-b")).remaining).toBe(REQUESTS_PER_MINUTE - 1);
  expect((await take("caller-a", "mcp")).remaining).toBe(REQUESTS_PER_MINUTE - 1);

  // Two requests a second come back.
  vi.setSystemTime(Date.UTC(2026, 11, 9, 12, 0, 5));
  const later = await take("caller-a");
  expect(later.ok).toBe(true);
  expect(later.remaining).toBe(9);

  // After a quiet minute the allowance is whole again.
  vi.setSystemTime(Date.UTC(2026, 11, 9, 12, 2, 0));
  expect((await take("caller-a")).remaining).toBe(REQUESTS_PER_MINUTE - 1);
});

test("clearing forgets every counter", async () => {
  const t = backend();
  const take = (caller: string) => t.mutation(internal.site.limits.take, { surface: "api", caller });
  await take("caller-a");
  await take("caller-a");
  expect((await take("caller-a")).remaining).toBeLessThan(REQUESTS_PER_MINUTE - 1);
  await t.mutation(internal.site.limits.clear, {});
  expect((await take("caller-a")).remaining).toBe(REQUESTS_PER_MINUTE - 1);
});

test("the limit is documented where a developer and an agent will look", () => {
  const site = { origin: "https://www.recalldesk.store", indexable: true };
  const developers = developersPage(site);
  expect(developers).toContain('id="rate-limits"');
  expect(developers).toContain(`${REQUESTS_PER_MINUTE} requests a minute`);
  expect(developers).toContain("Retry-After");
  expect(developers).toContain("rate_limited");

  const spec = openApi(site);
  for (const path of ["/api/v1/recalls", "/api/v1/recalls/{id}"] as const) {
    const responses = spec.paths[path].get.responses as Record<string, { headers?: Record<string, unknown> }>;
    expect(Object.keys(responses["200"].headers ?? {})).toContain("RateLimit-Remaining");
    expect(Object.keys(responses["429"].headers ?? {})).toContain("Retry-After");
  }
  expect(spec.info.description).toContain(`${REQUESTS_PER_MINUTE} requests a minute`);

  // The privacy page has to say what is kept to do this.
  expect(privacyPage(site)).toContain("scrambled form of the caller's network address");
});
