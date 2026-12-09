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
  // Cut at a word boundary so a slug never ends mid-word, then drop any
  // function words the cut left hanging ("…-due-to", "…-recalled-by").
  const cut = ascii.slice(0, maxLength);
  const lastHyphen = cut.lastIndexOf("-");
  const words = (lastHyphen > maxLength * 0.6 ? cut.slice(0, lastHyphen) : cut).split("-").filter((w) => w !== "");
  while (words.length > 2 && DANGLING.has(words[words.length - 1])) words.pop();
  return words.join("-");
}

/** Function words that a cut-off title, description or address must not end
 * on: "…Battery Packs for S1 Pro and" reads as broken, "…for S1 Pro" does not. */
const DANGLING = new Set([
  "a", "an", "and", "are", "as", "at", "because", "by", "due", "for", "from", "in", "into", "is",
  "its", "of", "on", "or", "that", "the", "their", "to", "under", "which", "with", "without",
]);

/**
 * `text` in at most `max` characters. Returned whole when it fits; otherwise
 * cut at a word boundary, never on a function word or on punctuation, and
 * closed with a single ellipsis.
 */
export function fitWords(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim().replace(/[…\s]*…$/, "…");
  if (flat.length <= max) return flat;
  const room = Math.max(max - 1, 1);
  const words = flat.slice(0, room).split(" ");
  // The last word is whole only if the cut fell exactly on a space.
  if (flat[room] !== " " && words.length > 1) words.pop();
  while (words.length > 1 && DANGLING.has(words[words.length - 1].toLowerCase().replace(/[^a-z]/g, ""))) {
    words.pop();
  }
  return `${words.join(" ").replace(/[\s.,;:…(&/–—-]+$/, "")}…`;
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
  const clause = (cuts.length > 0 ? flat.slice(0, Math.min(...cuts)) : flat).replace(/[.,;:\s]+$/, "");
  return fitWords(clause, maxLength);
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
 * The part of an agency headline that names the thing: "X Recalls Y" out of
 * "X Recalls Y Due to Z; Violates W". Boilerplate that pushes the product
 * out of view is shortened: FSIS alerts lose their long opening, the old
 * "CPSC, X Announce Recall of Y" form loses the agency, and a firm loses its
 * "Inc." or "LLC".
 */
export function headlineLead(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim();
  const lead = flat.split(/\s+(?:due to|because of)\s+/i)[0].split(/;\s/)[0].trim();
  return lead
    .replace(/^FSIS Issues Public Health Alert (?:for|on)\s+/i, "FSIS Alert: ")
    .replace(/^CPSC,\s+(.+?),?\s+Announce[sd]?\s+(?:a\s+)?Recall\b/i, "$1 Recall")
    .replace(
      /,?\s+(?:Inc|LLC|L\.L\.C|Corp|Corporation|Co|Company|Ltd|LP|L\.P)\.?(?=,?\s+(?:Recalls?|Expands?|Announces?|Reannounces?|Voluntarily)\b)/g,
      "",
    );
}

/** What the recall is of, in the fewest words that still identify it: the
 * headline lead for CPSC and FSIS, the product itself for FDA. */
function subject(recall: TitleFields): string {
  return recall.source === "fda"
    ? firstClause(recall.productDesc || recall.title, 200)
    : headlineLead(recall.title);
}

/**
 * Stable public slug: the fewest readable words that name the recall, then
 * the agency and the agency's own record number, which is what makes it
 * unique. Built from the headline lead, so it never trails off into
 * "…-due-to-risk-of".
 */
export function recallSlug(recall: TitleFields & { sourceId: string }): string {
  const words = slugify(subject(recall).replace(/…$/, ""), 64);
  const key = `${recall.source}-${slugify(recall.sourceId, 40)}`;
  return words === "" ? key : `${words}-${key}`;
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Longest <title> a search result shows in full. */
export const TITLE_MAX = 65;
/** Longest meta description a search result shows in full. */
export const DESCRIPTION_MAX = 158;

/** `core`, with the site name after it when both fit in a search result. */
export function brandedTitle(core: string, siteName: string): string {
  const fitted = fitWords(core, TITLE_MAX);
  const branded = `${fitted} | ${siteName}`;
  return branded.length <= TITLE_MAX ? branded : fitted;
}

/**
 * The <title> of a recall page: what was recalled, in full wherever that
 * fits in a search result. The words that name the product come before
 * anything else, so a qualifier is added only when there is room for it:
 * the month for CPSC and FSIS (a firm recalls "Beef Products" more than
 * once), and FDA's own recall number for FDA (one record per strength or
 * lot, under the same product and firm).
 */
export function seoTitle(
  recall: TitleFields & { sourceId: string; publishedAt: number; recallNumber?: string },
  siteName: string,
  /** `distinct`: another notice would get this same title (the agency used
   * one headline twice in a month), so close with the notice's own number
   * instead of the date. Decided where page rows are kept: site/data.ts. */
  opts: { distinct?: boolean } = {},
): string {
  const what = subject(recall);
  const candidates: string[] = [];
  if (recall.source === "fda") {
    const firm = (recall.brandNames[0] ?? "").replace(/\s+/g, " ").trim();
    if (firm !== "") candidates.push(`${what} recalled by ${firm} (${recall.sourceId})`);
    candidates.push(`${what} recall (FDA ${recall.sourceId})`, `${what} recall (${recall.sourceId})`);
    const fits = candidates.find((c) => c.length <= TITLE_MAX);
    if (fits !== undefined) return brandedTitle(fits, siteName);
    const tail = ` recall (${recall.sourceId})`;
    return `${fitWords(what, TITLE_MAX - tail.length)}${tail}`;
  }
  const published = new Date(recall.publishedAt);
  const year = published.getUTCFullYear();
  const month = `${SHORT_MONTHS[published.getUTCMonth()]} ${year}`;
  // FSIS files an expanded recall under the original number plus "EXP", and
  // usually under the original headline too. Unless the headline itself says
  // "Expands", the title has to, or it would be the original notice's title.
  const expansion = /exp/i.test(recall.sourceId) && !/\bexpand/i.test(what);
  let tails: string[];
  if (opts.distinct === true) {
    const agency = recall.source === "fsis" ? "FSIS" : SOURCE_LABEL[recall.source];
    // "014-2015(Original)" reads better inside brackets as "014-2015 Original".
    const number = (publicNumber(recall) ?? `record ${recall.sourceId}`).replace(/[()]+/g, " ").replace(/\s+/g, " ").trim();
    tails = [
      // "FSIS Alert: … (FSIS …)" would name the agency twice.
      ...(what.includes(agency) ? [] : [` (${agency} ${number})`]),
      ` (${number})`,
    ];
  } else if (expansion) {
    tails = [` (expanded ${month})`, ` (expanded ${year})`, " (expanded)"];
  } else {
    tails = [` (${month})`, ` (${year})`];
  }
  // The most telling ending that fits, on the whole headline or, failing
  // that, on the headline without its closing "Products" (FSIS ends most of
  // them that way): the month says more than that word does.
  const shorter = what.replace(/\s+Products?$/i, "");
  const leads = shorter === what ? [what] : [what, shorter];
  for (const tail of tails) {
    const lead = leads.find((l) => l.length + tail.length <= TITLE_MAX);
    if (lead !== undefined) return brandedTitle(`${lead}${tail}`, siteName);
  }
  // A headline that fits alone is shown whole and undated, unless its ending
  // is what tells it from another notice.
  const mustTell = opts.distinct === true || expansion;
  if (!mustTell && what.length <= TITLE_MAX) return brandedTitle(what, siteName);
  // Too long either way: cut it, leaving room for the ending.
  const tail = mustTell ? tails[tails.length - 1] : tails[0];
  return `${fitWords(shorter, TITLE_MAX - tail.length)}${tail}`;
}

/**
 * One sentence in at most `max` characters. A sentence that is too long is
 * ended at its last comma or semicolon when that keeps at least half of it
 * ("…can break while in use, posing a risk of…" ends at "in use."), and is
 * cut at a word with an ellipsis only when there is no such place.
 */
export function fitClause(sentence: string, max: number): string {
  const flat = sentence.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const head = flat.slice(0, max);
  const comma = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "));
  return comma > max * 0.5 ? `${head.slice(0, comma)}.` : fitWords(flat, max);
}

/** Sentences joined until the next one would not fit. The first is cut to
 * fit when it is too long on its own; later ones are kept whole or left out. */
export function fitSentences(sentences: string[], max: number): string {
  const parts = sentences.map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s !== "");
  if (parts.length === 0) return "";
  let out = fitClause(parts[0], max);
  for (const next of parts.slice(1)) {
    if (out.length + 1 + next.length <= max) out = `${out} ${next}`;
  }
  return out;
}

const period = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/**
 * The number printed on the agency's notice, or null when it is not known.
 * FDA and FSIS key their records by that number, so it is the sourceId.
 * CPSC's data service keys them by an internal id instead ("10818" for
 * recall 26-554), so a CPSC row has the printed number only once it has
 * been read (recallNumber); the internal id is never shown as a recall
 * number, because nobody can look a recall up by it.
 */
export function publicNumber(recall: { source: Source; sourceId: string; recallNumber?: string }): string | null {
  const read = (recall.recallNumber ?? "").trim();
  if (read !== "") return read;
  return recall.source === "cpsc" ? null : recall.sourceId;
}

/** How a notice is cited in a sentence: "CPSC recall 26-554", "USDA-FSIS
 * public health alert PHA-102517". A CPSC row whose number is not known yet
 * is cited by its record id, which is at least unique to it. */
export function citation(recall: {
  source: Source;
  sourceId: string;
  recallNumber?: string;
  hazard: string;
}): string {
  const number = publicNumber(recall);
  const agency = SOURCE_LABEL[recall.source];
  return number !== null ? `${agency} ${noticeKind(recall)} ${number}` : `${agency} record ${recall.sourceId}`;
}

/**
 * The meta description of a recall page: what it is, why it was recalled,
 * what is on offer, and the agency's own number and date. One per notice,
 * never longer than a search result shows.
 */
export function seoDescription(recall: {
  source: Source;
  sourceId: string;
  recallNumber?: string;
  title: string;
  productDesc: string;
  brandNames: string[];
  hazard: string;
  remedyOptions: string[];
  unitsText?: string;
  publishedAt: number;
}): string {
  const tail = `${citation(recall)}, ${longDate(recall.publishedAt)}.`;
  const room = DESCRIPTION_MAX - tail.length - 1;
  const why = recall.hazard.replace(/\s+/g, " ").trim();
  let out: string;
  if (recall.source === "cpsc" && why !== "") {
    // CPSC hazards are full sentences; the first one says what can happen.
    const end = sentenceEnd(why);
    out = period(fitClause(end === -1 ? why : why.slice(0, end), room));
  } else {
    // FDA and FSIS give a classification, not a sentence: say what it is of
    // first. The full headline when it fits, its lead when it does not.
    const full = displayTitle(recall);
    out = period(full.length < room ? full : fitClause(subject(recall), room - 1));
    // Then the classification, cut to whatever room is left:
    // "Class II — Failed stability specifications" reads as its own sentence.
    const left = room - out.length - 2;
    if (why !== "" && recall.source !== "cpsc" && left >= 30) {
      out = `${out} ${period(fitClause(why.replace(/\s+—\s+/, ": "), left))}`;
    }
  }
  const extras: string[] = [];
  if (recall.remedyOptions.length > 0) extras.push(`Remedy: ${recall.remedyOptions.join(", ").toLowerCase()}.`);
  const units = recall.unitsText ? unitsLabel(recall.unitsText) : "";
  if (units !== "" && units.length <= 40) extras.push(period(units));
  return `${fitSentences([out, ...extras], room)} ${tail}`;
}

/** First sentence of the (often long) hazard text. */
export function hazardShort(hazard: string, maxLength = 160): string {
  const flat = hazard.replace(/\s+/g, " ").trim();
  const end = sentenceEnd(flat);
  return fitClause(end === -1 ? flat : flat.slice(0, end), maxLength);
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

/** One official notice address, however it was written: with or without
 * "www.", a trailing slash or a query string. Two records with the same key
 * are the same notice. */
export function noticeKey(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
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
  // Agencies write "N/A" or "Unknown" when they have no count: say nothing.
  if (/^(n\/?a|none|unknown|not available|not applicable|tbd|-+)\.?$/i.test(trimmed)) return "";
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
