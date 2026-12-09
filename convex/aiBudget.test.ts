/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import { costUsd, DAILY_BUDGET_USD, MONTHLY_BUDGET_USD } from "./ai";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

const MODEL = "gpt-5.6-luna";
/** Output tokens that cost exactly `usd` on the cheap model ($1.20 per million). */
const tokensFor = (usd: number) => Math.round((usd / 1.2) * 1_000_000);

function backend() {
  const t = convexTest(schema, modules);
  const spend = (usd: number) =>
    t.mutation(internal.ai.recordUsage, { model: MODEL, purpose: "test", inputTokens: 0, outputTokens: tokensFor(usd) });
  const status = () => t.query(internal.ai.budgetStatus, {});
  return { t, spend, status };
}

test("the caps are the ones Tony set: $5 a day and $50 a month", () => {
  expect(DAILY_BUDGET_USD).toBe(5);
  expect(MONTHLY_BUDGET_USD).toBe(50);
  expect(costUsd(MODEL, 0, tokensFor(4))).toBeCloseTo(4, 4);
});

test("nothing spent is allowed, and spending is counted by day, by month and in total", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 9, 12));
  const { spend, status } = backend();
  expect(await status()).toEqual({ allowed: true, reason: null, dayUsd: 0, monthUsd: 0, totalUsd: 0 });
  await spend(1.5);
  await spend(0.5);
  const now = await status();
  expect(now.allowed).toBe(true);
  expect(now.dayUsd).toBeCloseTo(2, 4);
  expect(now.monthUsd).toBeCloseTo(2, 4);
  expect(now.totalUsd).toBeCloseTo(2, 4);
});

test("the daily cap halts calls and lifts the next day", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 9, 12));
  const { spend, status } = backend();
  await spend(5);
  const halted = await status();
  expect(halted.allowed).toBe(false);
  expect(halted.reason).toContain("daily LLM budget exhausted");

  vi.setSystemTime(Date.UTC(2026, 11, 10, 0, 5));
  const next = await status();
  expect(next.allowed).toBe(true);
  expect(next.dayUsd).toBe(0);
  expect(next.monthUsd).toBeCloseTo(5, 4);
});

test("the monthly cap halts calls and lifts when the month turns", async () => {
  vi.useFakeTimers();
  const { spend, status } = backend();
  // $4.90 a day stays under the daily cap; eleven days pass $50.
  for (let day = 1; day <= 10; day++) {
    vi.setSystemTime(Date.UTC(2026, 11, day, 12));
    await spend(4.9);
  }
  vi.setSystemTime(Date.UTC(2026, 11, 11, 12));
  const before = await status();
  expect(before.allowed).toBe(true);
  expect(before.monthUsd).toBeCloseTo(49, 4);
  await spend(1.2);

  vi.setSystemTime(Date.UTC(2026, 11, 12, 12));
  const halted = await status();
  expect(halted.allowed).toBe(false);
  expect(halted.reason).toContain("monthly LLM budget exhausted");
  expect(halted.dayUsd).toBe(0);

  // Still halted on the last day of the month, allowed again on the first.
  vi.setSystemTime(Date.UTC(2026, 11, 31, 23, 59));
  expect((await status()).allowed).toBe(false);
  vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 1));
  const january = await status();
  expect(january.allowed).toBe(true);
  expect(january.monthUsd).toBe(0);
  expect(january.totalUsd).toBeCloseTo(50.2, 4);

  // And January counts from zero.
  await spend(2);
  expect((await status()).monthUsd).toBeCloseTo(2, 4);
});

test("the old lifetime cap is gone: a large total no longer halts anything", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2027, 2, 3, 12));
  const { t, status } = backend();
  await t.run(async (ctx) => {
    await ctx.db.insert("llmBudget", { day: "2027-02-27", dayUsd: 3, month: "2027-02", monthUsd: 41, totalUsd: 250 });
  });
  expect(await status()).toEqual({ allowed: true, reason: null, dayUsd: 0, monthUsd: 0, totalUsd: 250 });
});

test("a budget row from before the monthly cap counts this month's ledger, once", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 9, 20));
  const { t, spend, status } = backend();
  await t.run(async (ctx) => {
    // The row as production held it: no month. The ledger has one call from
    // November and two from December.
    await ctx.db.insert("llmBudget", { day: "2026-12-08", dayUsd: 0.4, totalUsd: 1.1 });
    const row = { model: MODEL, purpose: "old", inputTokens: 0, outputTokens: 0 };
    await ctx.db.insert("llmUsage", { ...row, day: "2026-11-30", costUsd: 0.5 });
    await ctx.db.insert("llmUsage", { ...row, day: "2026-12-01", costUsd: 0.2 });
    await ctx.db.insert("llmUsage", { ...row, day: "2026-12-08", costUsd: 0.4 });
  });
  const before = await status();
  expect(before.monthUsd).toBeCloseTo(0.6, 4);
  expect(before.dayUsd).toBe(0);

  await spend(1);
  const after = await status();
  // December so far plus this call, not this call counted twice.
  expect(after.monthUsd).toBeCloseTo(1.6, 4);
  expect(after.totalUsd).toBeCloseTo(2.1, 4);
  const stored = await t.run(async (ctx) => await ctx.db.query("llmBudget").unique());
  expect(stored?.month).toBe("2026-12");

  await spend(1);
  expect((await status()).monthUsd).toBeCloseTo(2.6, 4);
});
