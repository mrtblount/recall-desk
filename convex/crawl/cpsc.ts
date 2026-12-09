import { paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction, internalQuery, type ActionCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { crawlInput } from "../recalls";
import schema from "../schema";

export type CrawlDoc = Infer<typeof crawlInput>;

const API_BASE = "https://www.saferproducts.gov/RestWebServices/Recall?format=json";
const BATCH_SIZE = 40;

function asString(x: unknown): string {
  return typeof x === "string" ? x : "";
}

function cap(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** Pull the `key` string out of each element of a CPSC list-of-objects field. */
function stringsFrom(list: unknown, key: string, max: number, each: number): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const el of list) {
    if (typeof el !== "object" || el === null) continue;
    const val = (el as Record<string, unknown>)[key];
    const s = asString(val).trim();
    if (s.length > 0 && !out.includes(cap(s, each))) out.push(cap(s, each));
    if (out.length >= max) break;
  }
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Map one raw CPSC SaferProducts API record (verified live 2026-09-06) to the
 * corpus shape. Returns null for records missing the identity fields; the
 * caller counts those as skipped instead of inventing values.
 */
/** CPSC occasionally publishes the notice URL in the Title field (verified
 * live: RecallID 10976, 2026-09-10). Their URL slug IS the title, so derive
 * it from the slug rather than showing a raw URL — faithful, not invented. */
export function titleFromUrlSlug(url: string): string {
  return slugTokens(url).join(" ");
}

/** The words of the last path segment of a notice address, as written. A
 * trailing "-0" or "-1" is CPSC's way of keeping two addresses apart, not
 * part of the headline. */
function slugTokens(url: string): string[] {
  const last = url.split(/[?#]/)[0].split("/").filter(Boolean).pop() ?? "";
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    // A malformed escape: compare the raw text instead of failing the crawl.
  }
  return decoded
    .replace(/-\d$/, "")
    .split(/[-_\s]+/)
    .filter((w) => w !== "");
}

/** Lowercase ASCII words, for comparing two spellings of one headline:
 * "Children's" and "Childrens", "KÜHL" and "KUHL", "&" and "and". */
function plainWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "");
}

/** Headline words that say nothing about which product a notice is for. */
const HEADLINE_BOILERPLATE = new Set([
  "recall", "recalls", "recalled", "recalling", "announce", "announces", "announced", "cpsc",
  "expands", "expanded", "voluntary", "risk", "serious", "injury", "injuries", "death", "hazard",
  "hazards", "sold", "exclusively", "mandatory", "standard", "standards", "violate", "violates",
  "from", "with", "products", "product", "imported", "online", "stores",
]);

type Placed = { word: string; token: number };

function place(tokens: string[]): Placed[] {
  const out: Placed[] = [];
  tokens.forEach((token, i) => {
    for (const word of plainWords(token)) out.push({ word, token: i });
  });
  return out;
}

/**
 * CPSC's data service sometimes carries the wrong product in `Title`: the
 * record was started from the one before it and only the end of the headline
 * was rewritten (verified 2026-12-09: RecallID 10818, a pajamas recall, was
 * titled "Arctic Zone Titan Pro Coolers Recalled Due to … Burn Hazard", and
 * 10830, a baby lounger recall, "Joolz Recalls Aer2 Car Seat Adapters …").
 * Publishing that would say a named product has a hazard it does not have.
 *
 * The notice's own address is built from the real headline, so the two are
 * compared word by word from the end. The opening words are taken from the
 * address only when the record's own product, company and description text
 * back the address and none of them back the title. Everything else (the
 * usual "&", "U.S.", typo and trademark differences) is left exactly as the
 * agency wrote it. Nothing is invented: every word comes from the agency.
 */
export function reconcileTitle(title: string, url: string, evidence: string): string {
  if (!/cpsc\.gov\/recalls\/\d{4}\//i.test(url)) return title;
  const slug = slugTokens(url);
  const titleTokens = title.split(/\s+/).filter((t) => t !== "");
  if (slug.length < 3 || titleTokens.length < 3) return title;
  const fromTitle = place(titleTokens);
  const fromSlug = place(slug);
  let shared = 0;
  while (
    shared < fromTitle.length &&
    shared < fromSlug.length &&
    fromTitle[fromTitle.length - 1 - shared].word === fromSlug[fromSlug.length - 1 - shared].word
  ) {
    shared++;
  }
  // Never split one written token ("Tip-Over") between the two halves.
  const splits = (list: Placed[]) =>
    shared > 0 && shared < list.length && list[list.length - shared].token === list[list.length - shared - 1].token;
  while (splits(fromTitle) || splits(fromSlug)) shared--;
  const titleLead = fromTitle.slice(0, fromTitle.length - shared);
  const slugLead = fromSlug.slice(0, fromSlug.length - shared);
  if (titleLead.length === 0 || slugLead.length === 0) return title;

  const known = new Set(plainWords(evidence));
  const telling = (list: Placed[]) =>
    list.map((p) => p.word).filter((w) => w.length >= 4 && !HEADLINE_BOILERPLATE.has(w));
  const titleWords = telling(titleLead);
  const slugWords = telling(slugLead);
  const backed = (list: string[]) => list.filter((w) => known.has(w)).length;
  if (titleWords.length < 2 || backed(titleWords) > 0 || backed(slugWords) < 2) return title;

  // An address has no apostrophes. Where the agency's own text spells one of
  // its words with one ("Children's"), use that spelling.
  const possessives = new Map<string, string>();
  for (const token of [...titleTokens, ...evidence.split(/\s+/)]) {
    const bare = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "");
    if (!/^[A-Za-z]+['’][A-Za-z]+$/.test(bare)) continue;
    const key = plainWords(bare).join("");
    if (!possessives.has(key)) possessives.set(key, bare.replace("’", "'"));
  }
  const leadEnd = shared > 0 ? fromSlug[fromSlug.length - shared].token : slug.length;
  const lead = slug.slice(0, leadEnd).map((token) => {
    const spelled = possessives.get(plainWords(token).join(""));
    if (spelled === undefined) return token;
    return /^[A-Z]/.test(token) ? spelled[0].toUpperCase() + spelled.slice(1) : spelled;
  });
  const rest = shared > 0 ? titleTokens.slice(fromTitle[fromTitle.length - shared].token) : [];
  return [...lead, ...rest].join(" ");
}

/** CPSC's public recall number as its notices print it: the service sends
 * "26554" for recall 26-554, and "99003b" for 99-003b (older releases covered
 * several recalls, told apart by a letter; both checked against the notices
 * on 2026-12-09). Anything in another shape is kept as sent. */
export function cpscRecallNumber(raw: unknown): string | undefined {
  const text = asString(raw).trim();
  if (text === "") return undefined;
  const parts = /^(\d{2})-?(\d{3})([A-Za-z]?)$/.exec(text);
  return parts !== null ? `${parts[1]}-${parts[2]}${parts[3]}` : cap(text, 40);
}

/** The service reports its own failures as a record: HTTP 200, RecallID 0 and
 * the message in Title (seen 2026-12-09: "Error retrieving Recalls: The
 * underlying provider failed on Open."). */
function serviceError(rec: unknown): string | null {
  if (typeof rec !== "object" || rec === null) return null;
  const r = rec as Record<string, unknown>;
  return r.RecallID === 0 && /^error\b/i.test(asString(r.Title)) ? cap(asString(r.Title), 200) : null;
}

/**
 * One request to the service, as an array of records. It fails for a moment
 * now and then (a 503, or its error record under HTTP 200), so a request is
 * tried up to three times, a few seconds apart, before the caller's run is
 * failed and left to its own retry.
 *
 * The service also replays a stored copy of whatever it last answered for
 * the exact same address, failures included (measured 2026-12-09 with its
 * database down: an address answered earlier came back in 80 ms, the same
 * request with one more parameter waited 15 seconds and failed). So the
 * second and third tries add a parameter the service ignores, with a value
 * it has never seen, which gets a fresh answer instead of the stored failure.
 * (A fixed value would be stored in its turn: "&try=2" was, for an hour.)
 */
/** The agency's network turned the request away (403 or 429): it has had
 * enough of us for now, and asking again at once only makes that last. */
class Refused extends Error {}

async function serviceRecords(url: string, timeoutMs: number, tries = 3): Promise<unknown[]> {
  let failure = "no answer";
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    // The service can also accept a request and never answer it.
    const gaveUp = new AbortController();
    const timer = setTimeout(() => gaveUp.abort(), timeoutMs);
    try {
      const res = await fetch(attempt === 0 ? url : `${url}&try=${Date.now().toString(36)}${attempt}`, {
        signal: gaveUp.signal,
      });
      if (res.status === 403 || res.status === 429) {
        throw new Refused(`CPSC API refused the request (${res.status})`);
      }
      if (!res.ok) {
        failure = `CPSC API returned ${res.status}`;
        continue;
      }
      const json: unknown = await res.json();
      if (!Array.isArray(json)) {
        failure = "CPSC API: expected a JSON array";
        continue;
      }
      const reported = json.map(serviceError).find((message) => message !== null);
      if (reported !== undefined && reported !== null) {
        failure = `CPSC API reported a failure: ${reported}`;
        continue;
      }
      return json;
    } catch (error) {
      if (error instanceof Refused) throw error;
      failure = gaveUp.signal.aborted
        ? `CPSC API did not answer in ${Math.round(timeoutMs / 1000)} seconds`
        : `CPSC API request failed: ${String(error)}`;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(failure);
}

function mapRecall(rec: Record<string, unknown>): Omit<CrawlDoc, "contentHash"> | null {
  const recallId = rec.RecallID;
  const rawTitle = cap(asString(rec.Title), 500);
  const url = asString(rec.URL);
  const stated = /^https?:\/\//i.test(rawTitle) ? titleFromUrlSlug(rawTitle || url) : rawTitle;
  if (typeof recallId !== "number" || recallId <= 0 || stated === "" || url === "") return null;

  // Dates arrive as "2026-09-03T00:00:00" with no zone — pin to UTC.
  const dateStr = asString(rec.RecallDate) || asString(rec.LastPublishDate);
  const publishedAt = Date.parse(
    /(Z|[+-]\d\d:?\d\d)$/.test(dateStr) ? dateStr : `${dateStr}Z`,
  );
  if (!Number.isFinite(publishedAt)) return null;

  const products = Array.isArray(rec.Products) ? rec.Products : [];
  const productNames: string[] = [];
  let unitsText: string | undefined;
  for (const p of products) {
    if (typeof p !== "object" || p === null) continue;
    const pr = p as Record<string, unknown>;
    const name = asString(pr.Name).trim();
    const model = asString(pr.Model).trim();
    if (name) productNames.push(model ? `${name} (model ${model})` : name);
    if (unitsText === undefined && asString(pr.NumberOfUnits).trim()) {
      unitsText = cap(asString(pr.NumberOfUnits), 120);
    }
  }

  const upcs: string[] = [];
  if (Array.isArray(rec.ProductUPCs)) {
    for (const el of rec.ProductUPCs) {
      if (typeof el !== "object" || el === null) continue;
      for (const val of Object.values(el as Record<string, unknown>)) {
        const s = asString(val).replace(/\D/g, "");
        if (s.length >= 8 && s.length <= 14 && !upcs.includes(s)) upcs.push(s);
      }
      if (upcs.length >= 50) break;
    }
  }

  const brandNames = [
    ...stringsFrom(rec.Manufacturers, "Name", 8, 160),
    ...stringsFrom(rec.Importers, "Name", 8, 160),
    ...stringsFrom(rec.Distributors, "Name", 8, 160),
    ...stringsFrom(rec.Retailers, "Name", 8, 160),
  ].filter((name, i, all) => all.indexOf(name) === i);

  const images = Array.isArray(rec.Images) ? rec.Images : [];
  const firstImage =
    images.length > 0 && typeof images[0] === "object" && images[0] !== null
      ? (images[0] as Record<string, unknown>)
      : undefined;

  const description = cap(asString(rec.Description), 4000);
  const title = reconcileTitle(
    stated,
    url,
    [productNames.join(" "), brandNames.join(" "), description, asString(rec.ConsumerContact)].join(" "),
  );

  return {
    source: "cpsc" as const,
    sourceId: String(recallId),
    url,
    title,
    description,
    brandNames,
    productDesc: cap(productNames.join("; "), 1500),
    upcs,
    hazard: cap(stringsFrom(rec.Hazards, "Name", 4, 1500).join(" "), 2000),
    remedySummary: cap(stringsFrom(rec.Remedies, "Name", 4, 1500).join(" "), 2000),
    remedyOptions: stringsFrom(rec.RemedyOptions, "Option", 6, 60),
    remedyUrl: undefined,
    consumerContact: cap(asString(rec.ConsumerContact), 500) || undefined,
    imageUrl: firstImage ? asString(firstImage.URL) || undefined : undefined,
    imageCaption: firstImage ? cap(asString(firstImage.Caption), 300) || undefined : undefined,
    unitsText,
    publishedAt,
    // Last on purpose, and left out of the content hash by the caller: see
    // hashed() below.
    recallNumber: cpscRecallNumber(rec.RecallNumber),
  };
}

/**
 * A mapped record with its content hash. The hash covers what it always
 * covered, in the same key order, and not `recallNumber`: a row stored before
 * that number was read must not look like a changed notice (which would
 * re-run its detail scrape and its match sweep). The upsert stores the number
 * on unchanged rows by itself.
 */
export async function hashed(mapped: Omit<CrawlDoc, "contentHash">): Promise<CrawlDoc> {
  const { recallNumber, ...content } = mapped;
  const contentHash = await sha256Hex(JSON.stringify(content));
  return recallNumber === undefined ? { ...content, contentHash } : { ...content, contentHash, recallNumber };
}

/**
 * Fetch + map one CPSC listing window. Shared by the manual seed action and
 * the cron-driven feeds runner (convex/crawl/feeds.ts).
 */
export async function fetchAndMapCpsc(
  since: string,
): Promise<{ fetched: number; skipped: number; docs: CrawlDoc[] }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    throw new Error(`since must be YYYY-MM-DD, got: ${since}`);
  }
  // Window on LAST PUBLISH date, not recall date: CPSC republishes old
  // recalls when they change (verified live 2026-09-06: 15 of 46 records
  // republished in a two-week window had RecallDates outside it).
  // A lookup that fails (also when the service says so under HTTP 200) fails
  // the run, so the feed is retried and is not recorded as checked.
  const json = await serviceRecords(`${API_BASE}&LastPublishDateStart=${since}`, 60_000);
  const docs: CrawlDoc[] = [];
  let skipped = 0;
  for (const raw of json) {
    if (typeof raw !== "object" || raw === null) {
      skipped++;
      continue;
    }
    const mapped = mapRecall(raw as Record<string, unknown>);
    if (mapped === null) {
      skipped++;
      continue;
    }
    // Key order is fixed by the mapper's literal, so stringify is stable.
    docs.push(await hashed(mapped));
  }
  return { fetched: json.length, skipped, docs };
}

/** Upsert mapped docs in bounded batches; returns totals + changed row ids.
 * maxDetailScrapes > 0 lets each batch's mutation enqueue fresh detail
 * scrapes transactionally with its hash writes, up to the cap overall. */
export async function upsertInBatches(
  ctx: ActionCtx,
  docs: Array<CrawlDoc & { statusOverride?: "active" | "expanded" | "closed" }>,
  maxDetailScrapes = 0,
  maxMatchSweeps = 0,
): Promise<{
  inserted: number;
  updated: number;
  unchanged: number;
  changedIds: Id<"recalls">[];
  detailScrapesEnqueued: number;
}> {
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  let detailScrapesEnqueued = 0;
  const changedIds: Id<"recalls">[] = [];
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    const result = await ctx.runMutation(internal.recalls.upsertBatchFromCrawl, {
      docs: docs.slice(i, i + BATCH_SIZE),
      maxDetailScrapes: Math.max(0, maxDetailScrapes - detailScrapesEnqueued),
      maxMatchSweeps,
    });
    inserted += result.inserted;
    updated += result.updated;
    unchanged += result.unchanged;
    detailScrapesEnqueued += result.detailScrapesEnqueued;
    changedIds.push(...result.changedIds);
  }
  return { inserted, updated, unchanged, changedIds, detailScrapesEnqueued };
}

/**
 * Manual seed (M2) — same pipeline the cron drives, arbitrary window.
 */
export const seedFromApi = internalAction({
  args: { since: v.optional(v.string()) },
  returns: v.object({
    fetched: v.number(),
    skipped: v.number(),
    inserted: v.number(),
    updated: v.number(),
    unchanged: v.number(),
  }),
  handler: async (ctx, args) => {
    const since =
      args.since ??
      new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const { fetched, skipped, docs } = await fetchAndMapCpsc(since);
    const totals = await upsertInBatches(ctx, docs);
    console.log(
      `CPSC seed (published since ${since}): fetched=${fetched} skipped=${skipped} inserted=${totals.inserted} updated=${totals.updated} unchanged=${totals.unchanged}`,
    );
    return {
      fetched,
      skipped,
      inserted: totals.inserted,
      updated: totals.updated,
      unchanged: totals.unchanged,
    };
  },
});

// ---- Maintenance: bring rows stored under older rules up to date -----------

/** What the service sent for a stored row, in the mapper's own key order, so
 * hashing it gives the hash a fresh crawl of the same record would give.
 * remedyUrl is our own enrichment and was never part of that. */
function storedContent(row: Doc<"recalls">): Omit<CrawlDoc, "contentHash"> {
  return {
    source: row.source,
    sourceId: row.sourceId,
    url: row.url,
    title: row.title,
    description: row.description,
    brandNames: row.brandNames,
    productDesc: row.productDesc,
    upcs: row.upcs,
    hazard: row.hazard,
    remedySummary: row.remedySummary,
    remedyOptions: row.remedyOptions,
    remedyUrl: undefined,
    consumerContact: row.consumerContact,
    imageUrl: row.imageUrl,
    imageCaption: row.imageCaption,
    unitsText: row.unitsText,
    publishedAt: row.publishedAt,
    recallNumber: row.recallNumber,
  };
}

/** One page of stored CPSC rows: the ones whose headline reconcileTitle
 * would correct, and the ones with no public recall number yet. */
export const storedRowsToRepair = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    checked: v.number(),
    wrongTitles: v.array(v.object({ row: schema.doc("recalls"), title: v.string() })),
    missingNumbers: v.array(v.string()),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("recalls")
      .withIndex("by_source_and_publishedAt", (q) => q.eq("source", "cpsc"))
      .paginate(args.paginationOpts);
    const wrongTitles: Array<{ row: Doc<"recalls">; title: string }> = [];
    const missingNumbers: string[] = [];
    for (const row of page.page) {
      const title = reconcileTitle(
        row.title,
        row.url,
        [row.productDesc, row.brandNames.join(" "), row.description, row.consumerContact ?? ""].join(" "),
      );
      if (title !== row.title) wrongTitles.push({ row, title });
      // No number yet, or one stored before its printed form was known
      // ("99003b" for 99-003b): either way the record is read again.
      if (row.recallNumber === undefined || cpscRecallNumber(row.recallNumber) !== row.recallNumber) {
        missingNumbers.push(row.sourceId);
      }
    }
    return {
      checked: page.page.length,
      wrongTitles,
      missingNumbers,
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});

/**
 * Correct stored CPSC headlines that name the wrong product (see
 * reconcileTitle). Needs no network: every word comes from the stored row.
 * Each correction goes through the normal upsert, so the superseded version
 * is archived, the public page follows, and matching is swept again. With
 * apply false it only reports. Idempotent.
 */
export const reconcileStoredTitles = internalAction({
  args: { apply: v.boolean() },
  returns: v.object({
    checked: v.number(),
    applied: v.number(),
    fixes: v.array(
      v.object({ sourceId: v.string(), from: v.string(), to: v.string(), hashReproduced: v.boolean() }),
    ),
  }),
  handler: async (ctx, args) => {
    let cursor: string | null = null;
    let checked = 0;
    let applied = 0;
    const fixes: Array<{ sourceId: string; from: string; to: string; hashReproduced: boolean }> = [];
    for (let pages = 0; pages < 200; pages++) {
      const page: {
        checked: number;
        wrongTitles: Array<{ row: Doc<"recalls">; title: string }>;
        nextCursor: string | null;
      } = await ctx.runQuery(internal.crawl.cpsc.storedRowsToRepair, {
        paginationOpts: { numItems: 100, cursor },
      });
      checked += page.checked;
      for (const { row, title } of page.wrongTitles) {
        const content = storedContent(row);
        // Proof that storedContent rebuilds what was hashed at crawl time: if
        // it does, the hash written below is the one the next crawl computes.
        const hashReproduced = (await hashed(content)).contentHash === row.contentHash;
        fixes.push({ sourceId: row.sourceId, from: row.title, to: title, hashReproduced });
        if (!args.apply) continue;
        const totals = await upsertInBatches(ctx, [await hashed({ ...content, title })], 0, 5);
        applied += totals.updated;
      }
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    console.log(`CPSC headline check: checked=${checked} wrong=${fixes.length} applied=${applied}`);
    return { checked, applied, fixes };
  },
});

/** One run stays well inside an action's ten minutes, however slow the
 * service is being; the rest is handed to a new run. */
const BACKFILL_RUN_MS = 5 * 60 * 1000;
const BACKFILL_RETRY_MS = 10 * 60 * 1000;
/** Two days of retries. */
const BACKFILL_MAX_ATTEMPTS = 288;
/** The service fails in bursts of some tens of seconds (measured 2026-12-09:
 * nine failures in twenty seconds from here while requests a minute either
 * side were answered). After a record gets no answer, wait this long before
 * asking for the next one, so the run steps past a burst instead of spending
 * all its tries inside it. */
const BACKFILL_BURST_PAUSE_MS = 15 * 1000;
/** This many records in a row without an answer (about two minutes of
 * nothing but failures) and the run stops for now. */
const BACKFILL_FAILURES_IN_A_ROW = 5;
/** Between records. The agency's network refused us (403) after about 550
 * lookups in ten minutes on 2026-12-09; at this pace the same number takes
 * fourteen. A one-off job has no reason to hurry. */
const BACKFILL_SPACING_MS = 1500;

/** Runs of the backfill that are scheduled and have not started. */
export const backfillsWaiting = internalQuery({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").order("desc").take(300);
    return jobs.filter((job) => job.state.kind === "pending" && job.name.includes("backfillRecallNumbers")).length;
  },
});

/**
 * Read the public recall number (and anything else the mapper now reads) for
 * stored CPSC rows that predate it, one record at a time by RecallID. Goes
 * through the normal upsert: an unchanged notice only gains its number.
 *
 * Written for a service that is having a bad day. What was read is stored
 * before anything else happens. A record that gets no answer is left for the
 * next run. A run that has used five minutes hands the rest to a new run. A
 * run stopped by failures comes back in ten minutes, for two days, and only
 * one such retry is ever waiting, so starting the backfill by hand twice does
 * not start two chains.
 */
export const backfillRecallNumbers = internalAction({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    attempt: v.optional(v.number()),
    /** Set on a run scheduled after a failure. */
    retry: v.optional(v.boolean()),
  },
  returns: v.object({
    fetched: v.number(),
    numbered: v.number(),
    notFound: v.number(),
    done: v.boolean(),
    waitingOnService: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const started = Date.now();
    let cursor: string | null = args.cursor ?? null;
    const attempt = args.attempt ?? 0;
    let fetched = 0;
    let numbered = 0;
    let notFound = 0;
    let skipped = 0;
    let failuresInARow = 0;
    const tally = (done: boolean, waitingOnService: boolean) => ({ fetched, numbered, notFound, done, waitingOnService });
    /** Come back in ten minutes, unless a retry is already waiting or the two days are up. */
    const retryLater = async (from: string | null): Promise<string> => {
      const waiting: number = await ctx.runQuery(internal.crawl.cpsc.backfillsWaiting, {});
      if (waiting > 0) return "a retry is already waiting";
      if (attempt >= BACKFILL_MAX_ATTEMPTS) return "giving up";
      await ctx.scheduler.runAfter(BACKFILL_RETRY_MS, internal.crawl.cpsc.backfillRecallNumbers, {
        cursor: from,
        attempt: attempt + 1,
        retry: true,
      });
      return "retrying in 10 minutes";
    };
    // Another retry is already waiting: one chain is enough.
    if (args.retry === true && (await ctx.runQuery(internal.crawl.cpsc.backfillsWaiting, {})) > 0) {
      return tally(false, true);
    }
    for (;;) {
      const page: { missingNumbers: string[]; nextCursor: string | null } = await ctx.runQuery(
        internal.crawl.cpsc.storedRowsToRepair,
        { paginationOpts: { numItems: 40, cursor } },
      );
      const docs: CrawlDoc[] = [];
      let outOfTime = false;
      try {
        for (const sourceId of page.missingNumbers) {
          if (Date.now() - started > BACKFILL_RUN_MS) {
            outOfTime = true;
            break;
          }
          let json: unknown[];
          try {
            // Two tries, 20 seconds each: with its database down the service
            // takes 15 seconds to say so, and this run has five minutes.
            json = await serviceRecords(`${API_BASE}&RecallID=${encodeURIComponent(sourceId)}`, 20_000, 2);
          } catch (error) {
            // Turned away: stop now and come back later.
            if (error instanceof Refused) throw error;
            // One record failing is not the service being down: it answers
            // some requests and not others on a bad day. Leave this record
            // for the next run and go on; stop only when several in a row fail.
            skipped++;
            failuresInARow++;
            if (failuresInARow >= BACKFILL_FAILURES_IN_A_ROW) throw error;
            await new Promise((resolve) => setTimeout(resolve, BACKFILL_BURST_PAUSE_MS));
            continue;
          }
          failuresInARow = 0;
          fetched++;
          await new Promise((resolve) => setTimeout(resolve, BACKFILL_SPACING_MS));
          const record = json.find(
            (raw) =>
              typeof raw === "object" && raw !== null && String((raw as Record<string, unknown>).RecallID) === sourceId,
          );
          // A record the service no longer has (it has withdrawn duplicates
          // before) simply stays without a number.
          const mapped = record === undefined ? null : mapRecall(record as Record<string, unknown>);
          if (mapped === null) {
            notFound++;
            continue;
          }
          if (mapped.recallNumber !== undefined) numbered++;
          docs.push(await hashed(mapped));
        }
      } catch (error) {
        // Keep what was read, then come back later. From the start: records
        // skipped on earlier pages are still without a number.
        if (docs.length > 0) await upsertInBatches(ctx, docs, 0, 5);
        const next = await retryLater(null);
        console.warn(`CPSC recall-number backfill paused after ${fetched} records (${String(error)}); ${next}`);
        return tally(false, true);
      }
      if (docs.length > 0) await upsertInBatches(ctx, docs, 0, 5);
      if (outOfTime) {
        if (failuresInARow > 0) {
          // Out of time while the service was failing: that is a pause, not
          // a hand-over, or a dead service would be asked without a break.
          const next = await retryLater(null);
          console.warn(`CPSC recall-number backfill: ${numbered} numbered, then no answers; ${next}`);
          return tally(false, true);
        }
        // The same page again: the rows that now have a number are no longer on it.
        await ctx.scheduler.runAfter(0, internal.crawl.cpsc.backfillRecallNumbers, { cursor, attempt });
        return tally(false, false);
      }
      if (page.nextCursor === null) {
        if (skipped > 0) {
          const next = await retryLater(null);
          console.warn(`CPSC recall-number backfill: ${numbered} numbered, ${skipped} records got no answer; ${next}`);
          return tally(false, true);
        }
        console.log(`CPSC recall-number backfill done: fetched=${fetched} numbered=${numbered} notFound=${notFound}`);
        return tally(true, false);
      }
      cursor = page.nextCursor;
    }
  },
});
