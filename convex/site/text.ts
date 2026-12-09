/**
 * Pure text helpers shared by every public page, feed and API response.
 * No Convex imports: unit-tested in text.test.ts.
 */

export type Source = "cpsc" | "fda" | "fsis" | "nhtsa";

export const SOURCE_LABEL: Record<Source, string> = {
  cpsc: "CPSC",
  fda: "FDA",
  fsis: "USDA-FSIS",
  nhtsa: "NHTSA",
};

export const SOURCE_NAME: Record<Source, string> = {
  cpsc: "U.S. Consumer Product Safety Commission",
  fda: "U.S. Food and Drug Administration",
  fsis: "USDA Food Safety and Inspection Service",
  nhtsa: "National Highway Traffic Safety Administration",
};

/** What each agency's lane covers, for hub intros and llms.txt. */
export const SOURCE_SCOPE: Record<Source, string> = {
  cpsc: "consumer products: furniture, toys, appliances, tools, electronics, baby gear and sporting goods",
  fda: "food, drugs and supplements from FDA enforcement reports",
  fsis: "meat, poultry and egg products",
  nhtsa: "vehicles and car seats",
};

/** The agencies with live pages. NHTSA is in the schema but not crawled. */
export const LIVE_SOURCES = ["cpsc", "fda", "fsis"] as const;

export function isLiveSource(value: string): value is (typeof LIVE_SOURCES)[number] {
  return (LIVE_SOURCES as readonly string[]).includes(value);
}

/** Lowercase ASCII words joined by single hyphens; never empty. */
export function slugify(text: string, maxLength = 80): string {
  const ascii = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‘’“”'"]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length <= maxLength) return ascii;
  // Cut at a word boundary so a slug never ends mid-word.
  const cut = ascii.slice(0, maxLength);
  const lastHyphen = cut.lastIndexOf("-");
  return (lastHyphen > maxLength * 0.6 ? cut.slice(0, lastHyphen) : cut).replace(/-+$/g, "");
}

type TitleFields = {
  source: Source;
  title: string;
  productDesc: string;
  brandNames: string[];
};

/** Abbreviations that lead into the words after them: a period here never
 * ends anything ("Dr. Praeger's", "Park St. Deli", "Acme Inc. Recalls"). */
const NAME_ABBREVIATIONS = new Set([
  "dr", "mr", "mrs", "ms", "st", "jr", "sr", "no", "inc", "co", "corp", "ltd", "llc", "vs", "etc",
  "approx", "dept", "est", "mfg", "dist", "wt", "spp", "u.s", "e.g", "i.e", "a.m", "p.m",
]);
/** Units. "16 oz. bags" runs on, but "Net Wt. 20 oz. Product is packed…"
 * ends the name of the thing: see clauseStop. */
const UNIT_ABBREVIATIONS = new Set(["oz", "lb", "lbs", "fl", "ct", "pkg", "qt", "gal", "ml", "mg", "kg"]);

type Stop = { at: number; word: string; next: string };

/** Every period that is followed by a space, with the word before it and
 * the first character after it. */
function* periodStops(text: string): Generator<Stop> {
  const stops = /\.(?=\s)/g;
  for (let m = stops.exec(text); m !== null; m = stops.exec(text)) {
    yield {
      at: m.index,
      word: (/([A-Za-z][A-Za-z.]*)$/.exec(text.slice(0, m.index))?.[1] ?? "").toLowerCase(),
      next: text.slice(m.index + 1).trimStart()[0] ?? "",
    };
  }
}

const startsLower = (ch: string) => ch !== "" && ch !== ch.toUpperCase();

/**
 * Index just past the first real end of a sentence, or -1. Recall text is
 * full of periods that end nothing: "E. coli", "Dr. Smith's", "16 oz. bags",
 * "U.S. distributors", "Salmonella spp. contamination". A period counts only
 * when it is not after a single letter or a known abbreviation, and the next
 * word does not start in lower case.
 */
export function sentenceEnd(text: string): number {
  const bang = text.search(/[!?](?=\s)/);
  for (const stop of periodStops(text)) {
    if (bang !== -1 && bang < stop.at) break;
    if (stop.word.length === 1) continue;
    if (NAME_ABBREVIATIONS.has(stop.word) || UNIT_ABBREVIATIONS.has(stop.word)) continue;
    if (startsLower(stop.next)) continue;
    return stop.at + 1;
  }
  return bang === -1 ? -1 : bang + 1;
}

/**
 * Where the NAME of a product ends in an FDA product description, or -1.
 * Like sentenceEnd, except that a unit does end the name once there is a
 * name to end: "Almond Cocoa Spread Net Wt. 8.47 oz. Product is packaged…"
 * stops after "oz", while "28 oz. Gatorade Lemon Lime" and "16 oz. glass
 * jars" run on.
 */
function clauseStop(text: string): number {
  for (const stop of periodStops(text)) {
    if (stop.word.length === 1) continue;
    if (NAME_ABBREVIATIONS.has(stop.word)) continue;
    if (startsLower(stop.next)) continue;
    if (UNIT_ABBREVIATIONS.has(stop.word) && stop.at < 25) continue;
    return stop.at + 1;
  }
  return -1;
}

/** First clause of a long product description, without packaging detail. */
export function firstClause(text: string, maxLength = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  // The clause ends at whichever comes first: a real sentence end, a
  // semicolon, a comma before a number ("…, 16 oz"), a spaced dash, or an
  // opening bracket.
  const semicolon = flat.search(/;\s/);
  const cuts = [
    clauseStop(flat),
    semicolon === -1 ? -1 : semicolon + 1,
    flat.search(/,\s(?=\d)/),
    flat.search(/\s-\s/),
    flat.search(/\s\(/),
  ].filter((i) => i > 0);
  const clause = cuts.length > 0 ? flat.slice(0, Math.min(...cuts)) : flat;
  if (clause.length <= maxLength) return clause.replace(/[.,;:]+$/, "");
  const cut = clause.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:]+$/, "")}…`;
}

/**
 * The headline a person would search for. CPSC and FSIS titles are already
 * written as headlines ("X Recalls Y Due to Z"). FDA enforcement records have
 * no headline, only a product description, so one is built from the product
 * and the recalling firm.
 */
export function displayTitle(recall: TitleFields): string {
  if (recall.source !== "fda") return recall.title.replace(/\s+/g, " ").trim();
  const product = firstClause(recall.productDesc || recall.title);
  const firm = (recall.brandNames[0] ?? "").replace(/\s+/g, " ").trim();
  return firm !== "" ? `${product} recalled by ${firm}` : `${product} recall`;
}

/**
 * Stable public slug: readable words from the headline plus the agency and
 * the agency's own record number, which is what makes it unique.
 */
export function recallSlug(recall: TitleFields & { sourceId: string }): string {
  const words = slugify(displayTitle(recall), 70);
  const key = `${recall.source}-${slugify(recall.sourceId, 40)}`;
  return words === "" ? key : `${words}-${key}`;
}

/** First sentence of the (often long) hazard text. */
export function hazardShort(hazard: string, maxLength = 160): string {
  const flat = hazard.replace(/\s+/g, " ").trim();
  const end = sentenceEnd(flat);
  const first = end === -1 ? flat : flat.slice(0, end);
  return first.length > maxLength ? `${first.slice(0, maxLength - 1).trimEnd()}…` : first;
}

export function truncate(text: string, maxLength: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= maxLength) return flat;
  const cut = flat.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "December 1, 2026" in UTC (recall dates are calendar dates, not instants). */
export function longDate(ts: number): string {
  const d = new Date(ts);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function isoDate(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function monthLabel(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`;
}

/** "2026-12" -> UTC start/end of that month, or null when malformed. */
export function monthRange(key: string): { start: number; end: number; year: number; month: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || year < 1990 || year > 2100) return null;
  return {
    start: Date.UTC(year, month - 1, 1),
    end: Date.UTC(year, month, 1),
    year,
    month,
  };
}

export function monthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Every month key from `fromTs` to `toTs`, newest first. */
export function monthKeysBetween(fromTs: number, toTs: number): string[] {
  const out: string[] = [];
  const end = new Date(toTs);
  let year = end.getUTCFullYear();
  let month = end.getUTCMonth() + 1;
  const start = new Date(fromTs);
  const startYear = start.getUTCFullYear();
  const startMonth = start.getUTCMonth() + 1;
  while (year > startYear || (year === startYear && month >= startMonth)) {
    out.push(`${year}-${String(month).padStart(2, "0")}`);
    month--;
    if (month === 0) {
      month = 12;
      year--;
    }
    if (out.length > 600) break;
  }
  return out;
}

export function statusLabel(status: "active" | "expanded" | "closed"): string {
  return status === "closed" ? "Closed" : status === "expanded" ? "Expanded" : "Active";
}

/** FSIS publishes public health alerts in the same feed as recalls. */
export function noticeKind(recall: { source: Source; hazard: string }): "recall" | "public health alert" {
  return recall.source === "fsis" && /^Public health alert/i.test(recall.hazard)
    ? "public health alert"
    : "recall";
}

/** "About 8,680 (In addition, …)" -> "About 8,680 units". */
export function unitsLabel(unitsText: string): string {
  const trimmed = unitsText.replace(/\s*\(.*$/, "").trim();
  if (trimmed.length === 0) return "";
  return /^(about|approximately)?[\s\d.,]*\d\s*(million|billion)?$/i.test(trimmed)
    ? `${trimmed} units`
    : trimmed;
}


/**
 * Crawled text going into markdown (the .md pages, llms.txt, MCP results).
 * Square brackets, angle brackets, backticks and backslashes are escaped so
 * a title can never form a link, an HTML tag or a code span of its own: the
 * only links in our markdown are the ones our templates write.
 */
export function mdInline(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/[\\\[\]<>`]/g, (c) => `\\${c}`);
}

/** The same for a block of text: line breaks kept, runs of blank lines collapsed. */
export function mdBlock(text: string): string {
  return text
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/[\\\[\]<>`]/g, (c) => `\\${c}`);
}
