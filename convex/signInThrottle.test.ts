/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { MAX_CODES_PER_DAY, MAX_CODES_PER_TEN_MINUTES } from "./signInThrottle";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

test("an address gets a handful of codes in ten minutes, then waits; other addresses are unaffected", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
  const t = convexTest(schema, modules);
  const send = (email: string) => t.mutation(internal.signInThrottle.noteCodeSend, { email });
  for (let i = 0; i < MAX_CODES_PER_TEN_MINUTES; i++) expect(await send("a@example.org")).toBe(true);
  expect(await send("a@example.org")).toBe(false);
  expect(await send("b@example.org")).toBe(true);
  // A refused request is not recorded, so it does not extend the wait.
  expect(await t.run(async (ctx) => (await ctx.db.query("signInCodeSends").collect()).length)).toBe(
    MAX_CODES_PER_TEN_MINUTES + 1,
  );
  vi.setSystemTime(new Date("2026-12-09T10:10:01Z"));
  expect(await send("a@example.org")).toBe(true);
});

test("an address gets a bounded number of codes in a day, and day-old rows are cleared", async () => {
  vi.useFakeTimers();
  const start = new Date("2026-12-09T00:00:00Z").getTime();
  const t = convexTest(schema, modules);
  const send = () => t.mutation(internal.signInThrottle.noteCodeSend, { email: "a@example.org" });
  // One code every 20 minutes: never too many in ten minutes, but the day's limit in the end.
  for (let i = 0; i < MAX_CODES_PER_DAY; i++) {
    vi.setSystemTime(start + i * 20 * 60 * 1000);
    expect(await send(), `send ${i + 1}`).toBe(true);
  }
  vi.setSystemTime(start + MAX_CODES_PER_DAY * 20 * 60 * 1000);
  expect(await send()).toBe(false);
  // A day after the LAST one, there is room again and the old rows are gone.
  vi.setSystemTime(start + 24 * 60 * 60 * 1000 + (MAX_CODES_PER_DAY + 1) * 20 * 60 * 1000);
  expect(await send()).toBe(true);
  expect(await t.run(async (ctx) => (await ctx.db.query("signInCodeSends").collect()).length)).toBe(1);
});
