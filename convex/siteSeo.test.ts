/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { GUIDES, guidePage, guidesIndexPage } from "./site/guides";
import { htmlToMarkdown } from "./site/markdown";
import { mcpGetShowsPage } from "./site/mcp";
import { archiveIndexPage, archiveMonthPage, hubPage, recallPage } from "./site/pages";
import { tidyPath } from "./site/routes";
import {
  aboutPage,
  contactPage,
  developersPage,
  mcpPage,
  pricingPage,
  privacyPage,
  refundsPage,
  termsPage,
} from "./site/staticPages";
import {
  citation,
  DESCRIPTION_MAX,
  fitClause,
  fitWords,
  headlineLead,
  noticeKey,
  publicNumber,
  recallSlug,
  seoDescription,
  seoTitle,
  slugify,
  TITLE_MAX,
  unitsLabel,
} from "./site/text";

// What a search result and an answer engine see: titles, descriptions,
// addresses, structured data and the markdown twins. convex-test resolves
// modules relative to convex/, so this file lives at its root.
const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const site = { origin: "https://www.recalldesk.store", indexable: true };

function recall(overrides: Record<string, unknown> = {}) {
  return {
    _id: "r1" as never,
    _creationTime: 1,
    source: "cpsc" as const,
    sourceId: "11084",
    url: "https://www.cpsc.gov/Recalls/2027/example",
    title:
      "Hunt Arsenal Recalls Climbing Stick Aiders Due to Risk of Serious Injury or Death from Fall Hazard; Violates Standard",
    description: "This recall involves climbing stick aiders.",
    brandNames: ["Hunt Arsenal LLC, of Texas"],
    productDesc: "Hunt Arsenal climbing stick aiders",
    upcs: [],
    hazard:
      "The recalled climbing stick aiders’ support rope can pull apart or break while in use, posing a risk of serious injury or death from a fall hazard. Stop using them.",
    remedySummary: "Stop using the aiders and contact Hunt Arsenal for a repair.",
    remedyOptions: ["Repair"],
    unitsText: "About 8,280",
    publishedAt: Date.UTC(2026, 11, 3),
    lastSeenAt: Date.UTC(2026, 11, 9),
    contentHash: "h",
    status: "active" as const,
    ...overrides,
  };
}

const fda = (overrides: Record<string, unknown> = {}) =>
  recall({
    source: "fda",
    sourceId: "D-0785-2026",
    url: "https://www.fda.gov/safety/recalls",
    title: "Levothyroxine Sodium Tablets, USP, 25 mcg, 90-count bottle",
    productDesc: "Levothyroxine Sodium Tablets, USP, 25 mcg, 90-count bottle, Rx only",
    brandNames: ["ACCORD HEALTHCARE, INC."],
    hazard: "Class II — Subpotent Drug",
    remedyOptions: [],
    unitsText: "N/A",
    publishedAt: Date.UTC(2026, 8, 2),
    ...overrides,
  });

describe("fitWords", () => {
  test("returns text that fits unchanged", () => {
    expect(fitWords("Short and whole", 40)).toBe("Short and whole");
  });
  test("cuts at a word, never on a function word or punctuation, with one ellipsis", () => {
    expect(fitWords("Bose Recalls Lithium-Ion Battery Packs for S1 Pro and S1 Pro+ Speaker Systems", 54)).toBe(
      "Bose Recalls Lithium-Ion Battery Packs for S1 Pro…",
    );
    expect(fitWords("Tom Bumble Candy with Peanut & Chocolate Flakes", 30)).toBe("Tom Bumble Candy with Peanut…");
  });
  test("never doubles an ellipsis and never exceeds the limit", () => {
    expect(fitWords("Already cut here…", 40)).toBe("Already cut here…");
    for (const max of [10, 20, 33, 65]) {
      const out = fitWords("One two three four five six seven eight nine ten eleven twelve thirteen", max);
      expect(out.length).toBeLessThanOrEqual(max);
      expect(out).not.toContain("……");
    }
  });
});

describe("fitClause", () => {
  test("ends a long sentence at its last comma instead of mid-thought", () => {
    expect(
      fitClause("The rope can pull apart or break while in use, posing a risk of serious injury or death.", 60),
    ).toBe("The rope can pull apart or break while in use.");
  });
});

describe("headlineLead", () => {
  test("keeps what was recalled and drops why", () => {
    expect(headlineLead("Yucenan Recalls Sonew Hair Dryers Due to Risk of Shock; Violate Federal Regulations")).toBe(
      "Yucenan Recalls Sonew Hair Dryers",
    );
    expect(headlineLead("Tyson Foods, Inc. Recalls Chicken Fritter Products due to Possible Contamination")).toBe(
      "Tyson Foods Recalls Chicken Fritter Products",
    );
  });
  test("shortens the boilerplate that hides the product", () => {
    expect(headlineLead("FSIS Issues Public Health Alert for Raw Sirloin Beef Tip Product Due to E. coli")).toBe(
      "FSIS Alert: Raw Sirloin Beef Tip Product",
    );
    expect(headlineLead("CPSC, Kidde Safety Announce Recall of Carbon Monoxide Alarms")).toBe(
      "Kidde Safety Recall of Carbon Monoxide Alarms",
    );
  });
});

describe("recall addresses", () => {
  test("name the thing and never trail off into the reason", () => {
    expect(recallSlug(recall())).toBe("hunt-arsenal-recalls-climbing-stick-aiders-cpsc-11084");
    expect(recallSlug(fda())).toBe("levothyroxine-sodium-tablets-usp-fda-d-0785-2026");
  });
  test("a cut never leaves a function word hanging", () => {
    const slug = slugify("Century Packing Recalls Chicken Vienna Sausage Products Containing an Ineligible Ingredient", 64);
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug).not.toMatch(/-(an|a|the|of|to|by|for|and|or|due|with)$/);
  });
});

describe("recall page titles", () => {
  test("fit in a search result and keep the product words whole", () => {
    const title = seoTitle(recall(), "Recall Desk");
    expect(title).toBe("Hunt Arsenal Recalls Climbing Stick Aiders (Dec 2026)");
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
  });
  test("carry the site name only when there is room", () => {
    expect(seoTitle(recall({ title: "Butterball LLC Recalls Turkey Products Due to Salmonella", source: "fsis", sourceId: "030-2019", publishedAt: Date.UTC(2019, 2, 13) }), "Recall Desk")).toBe(
      "Butterball Recalls Turkey Products (Mar 2019) | Recall Desk",
    );
  });
  test("two FDA records for the same product and firm get different titles", () => {
    const a = seoTitle(fda(), "Recall Desk");
    const b = seoTitle(fda({ sourceId: "D-0776-2026" }), "Recall Desk");
    expect(a).not.toBe(b);
    expect(a).toContain("D-0785-2026");
    expect(a.length).toBeLessThanOrEqual(TITLE_MAX);
  });
  test("an expanded FSIS recall is told apart from the original", () => {
    const base = { source: "fsis", title: "Embutidos Fanguito, Inc. Recalls Pork Products Due to Misbranding", publishedAt: Date.UTC(2017, 5, 16) };
    const original = seoTitle(recall({ ...base, sourceId: "074-2017" }), "Recall Desk");
    const expanded = seoTitle(recall({ ...base, sourceId: "074-2017-EXP" }), "Recall Desk");
    expect(original).not.toBe(expanded);
    expect(expanded).toContain("expanded");
  });
  test("an expanded recall says so even when the headline leaves no room for a date", () => {
    // Real pair (FSIS 101-2017): before this rule both pages were titled
    // "America New York RI Wang Food Group Recalls Sausage (Sep 2017)".
    const base = {
      source: "fsis",
      title: "America New York RI Wang Food Group Recalls Sausage Products Due To Misbranding and an Undeclared Allergen",
    };
    const original = seoTitle(recall({ ...base, sourceId: "101-2017", publishedAt: Date.UTC(2017, 8, 15) }), "Recall Desk");
    const expanded = seoTitle(recall({ ...base, sourceId: "101-2017-EXP", publishedAt: Date.UTC(2017, 8, 27) }), "Recall Desk");
    expect(original).toBe("America New York RI Wang Food Group Recalls Sausage (Sep 2017)");
    expect(expanded).toBe("America New York RI Wang Food Group Recalls Sausage (expanded)");
    // A headline cut for length keeps the marker too.
    const cut = seoTitle(
      recall({
        source: "fsis",
        sourceId: "013-2014-EXP",
        title: "California Firm Recalls Unwholesome Meat Products Produced Without the Benefit of Full Inspection",
        publishedAt: Date.UTC(2014, 1, 18),
      }),
      "Recall Desk",
    );
    expect(cut).toMatch(/… \(expanded\)$/);
    expect(cut.length).toBeLessThanOrEqual(TITLE_MAX);
    // A headline that already says "Expands" is dated like any other.
    expect(
      seoTitle(
        recall({
          source: "fsis",
          sourceId: "006-2026-EXP",
          title: "Ajinomoto Foods North America, Inc. Expands Recall of Frozen Chicken Products Due to Possible Foreign Matter",
          publishedAt: Date.UTC(2026, 2, 4),
        }),
        "Recall Desk",
      ),
    ).toBe("Ajinomoto Foods North America Expands Recall… (Mar 2026)");
  });
  test("the month outranks the closing word Products", () => {
    // Real pair (FSIS 007-2017 in January, 080-2017 in July): the year alone
    // gave both the same title.
    const base = { source: "fsis", title: "Willow Tree Poultry Farm, Inc. Recalls Chicken Salad Products Due To Misbranding" };
    const january = seoTitle(recall({ ...base, sourceId: "007-2017", publishedAt: Date.UTC(2017, 0, 18) }), "Recall Desk");
    const july = seoTitle(recall({ ...base, sourceId: "080-2017", publishedAt: Date.UTC(2017, 6, 1) }), "Recall Desk");
    expect(january).toBe("Willow Tree Poultry Farm Recalls Chicken Salad (Jan 2017)");
    expect(july).toBe("Willow Tree Poultry Farm Recalls Chicken Salad (Jul 2017)");
  });
  test("two notices under one headline in one month end with their own numbers", () => {
    const base = { source: "fsis", title: "Texas Firm Recalls Pork Products Due To Misbranding and Undeclared Allergens", publishedAt: Date.UTC(2014, 11, 27) };
    const a = seoTitle(recall({ ...base, sourceId: "089-2014" }), "Recall Desk", { distinct: true });
    const b = seoTitle(recall({ ...base, sourceId: "090-2014" }), "Recall Desk", { distinct: true });
    expect(a).toBe("Texas Firm Recalls Pork Products (FSIS 089-2014) | Recall Desk");
    expect(b).toBe("Texas Firm Recalls Pork Products (FSIS 090-2014) | Recall Desk");
    // The agency is not named twice.
    expect(
      seoTitle(
        recall({
          source: "fsis",
          sourceId: "pha-102517",
          title: "FSIS Issues Public Health Alert for Poultry Products Due to Possible Listeria Contamination",
          hazard: "Public health alert",
          publishedAt: Date.UTC(2017, 9, 25),
        }),
        "Recall Desk",
        { distinct: true },
      ),
    ).toBe("FSIS Alert: Poultry Products (pha-102517) | Recall Desk");
    // A number with brackets of its own does not nest them.
    expect(
      seoTitle(
        recall({
          source: "fsis",
          sourceId: "014-2015(Original)",
          title: "Illinois Firm Recalls Chicken Products Produced Without Adequate Ready-To-Eat HACCP Plan",
          publishedAt: Date.UTC(2015, 0, 17),
        }),
        "Recall Desk",
        { distinct: true },
      ),
    ).toBe("Illinois Firm Recalls Chicken Products… (014-2015 Original)");
    // CPSC: the printed recall number once it is known, never the bare record id.
    const sliders = { title: "Magnetic Fidget Sliders Recalled Due to Risk of Serious Injury; Sold on Amazon by BUSOHA", sourceId: "10900" };
    expect(seoTitle(recall({ ...sliders, recallNumber: "26-612" }), "Recall Desk", { distinct: true })).toBe(
      "Magnetic Fidget Sliders Recalled (CPSC 26-612) | Recall Desk",
    );
    expect(seoTitle(recall(sliders), "Recall Desk", { distinct: true })).toBe(
      "Magnetic Fidget Sliders Recalled (CPSC record 10900)",
    );
  });
  test("never exceed the limit, whatever the headline", () => {
    const long = "A Very Long Company Name Incorporated Recalls An Extremely Long List Of Assorted Household Products And Accessories";
    for (const source of ["cpsc", "fsis", "fda"] as const) {
      for (const sourceId of ["X-0001-2026", "X-0001-2026-EXP"]) {
        for (const distinct of [false, true]) {
          const title = seoTitle(recall({ source, title: long, productDesc: long, sourceId }), "Recall Desk", { distinct });
          expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
          expect(title).not.toContain("……");
        }
      }
    }
  });
});

describe("recall page sections", () => {
  test("every section has a heading, also on a closed notice and one with no hazard text", () => {
    for (const overrides of [{}, { status: "closed" }, { hazard: "" }, { status: "closed", hazard: "", remedySummary: "" }]) {
      const html = recallPage(site, { slug: "s", updatedAt: 1, recall: recall(overrides) as never, related: [] });
      const sections = html.match(/<section\b[\s\S]*?<\/section>/g) ?? [];
      expect(sections.length).toBeGreaterThan(0);
      for (const section of sections) expect(section).toMatch(/<h[2-6]\b/);
      // No heading left standing over an empty paragraph.
      expect(html).not.toMatch(/<p class="hazard"><\/p>/);
    }
    const closed = recallPage(site, { slug: "s", updatedAt: 1, recall: recall({ status: "closed" }) as never, related: [] });
    expect(closed).toContain('<div class="section" role="note">');
  });
});

describe("the number a notice is cited by", () => {
  test("is the number printed on the notice, which for the CPSC is not its record id", () => {
    expect(publicNumber(fda())).toBe("D-0785-2026");
    expect(publicNumber(recall({ source: "fsis", sourceId: "019-2026" }))).toBe("019-2026");
    expect(publicNumber(recall({ recallNumber: "27-051" }))).toBe("27-051");
    // The CPSC record id alone is not a recall number anyone can look up.
    expect(publicNumber(recall())).toBeNull();
  });
  test("reads as a citation in a sentence", () => {
    expect(citation(recall({ recallNumber: "27-051" }))).toBe("CPSC recall 27-051");
    expect(citation(recall())).toBe("CPSC record 11084");
    expect(citation(recall({ source: "fsis", sourceId: "pha-102517", hazard: "Public health alert" }))).toBe(
      "USDA-FSIS public health alert pha-102517",
    );
  });
  test("one notice address has one key however it was written", () => {
    expect(noticeKey("https://cpsc.gov/Recalls/2026/Char-Broil-Recalls-Grills")).toBe(
      noticeKey("https://www.cpsc.gov/Recalls/2026/Char-Broil-Recalls-Grills/?utm=x"),
    );
    expect(noticeKey("https://www.cpsc.gov/Recalls/2026/A")).not.toBe(noticeKey("https://www.cpsc.gov/Recalls/2026/B"));
  });
});

describe("recall page descriptions", () => {
  test("say what can happen, what is offered, and the agency's own number and date", () => {
    const text = seoDescription(recall({ recallNumber: "27-051" }));
    expect(text).toBe(
      "The recalled climbing stick aiders’ support rope can pull apart or break while in use. Remedy: repair. CPSC recall 27-051, December 3, 2026.",
    );
    expect(text.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
  });
  test("never pass a CPSC record id off as a recall number", () => {
    const text = seoDescription(recall());
    expect(text).toContain("CPSC record 11084, December 3, 2026.");
    expect(text).not.toContain("recall 11084");
  });
  test("name the product for FDA records and never print a missing count", () => {
    const text = seoDescription(fda());
    expect(text).toContain("Levothyroxine Sodium Tablets, USP recalled by ACCORD HEALTHCARE, INC.");
    expect(text).toContain("Class II: Subpotent Drug.");
    expect(text).toContain("FDA recall D-0785-2026, September 2, 2026.");
    expect(text).not.toContain("N/A");
  });
  test("differ between two records that share everything but their number", () => {
    expect(seoDescription(fda())).not.toBe(seoDescription(fda({ sourceId: "D-0776-2026" })));
  });
  test("stay inside the limit for long text and survive an empty hazard", () => {
    const wordy = "The product ".repeat(60);
    expect(seoDescription(recall({ hazard: wordy })).length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    const empty = seoDescription(recall({ hazard: "" }));
    expect(empty.startsWith(".")).toBe(false);
    expect(empty).toContain("Hunt Arsenal Recalls Climbing Stick Aiders");
  });
});

test("unitsLabel says nothing when the agency gave no count", () => {
  for (const blank of ["N/A", "n/a", "NA", "Unknown", "None", "-"]) expect(unitsLabel(blank)).toBe("");
  expect(unitsLabel("About 8,280")).toBe("About 8,280 units");
});

// ---- every page, as a crawler reads it -----------------------------------

function head(html: string) {
  const meta = (name: string) =>
    new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(html)?.[1] ?? null;
  return {
    title: (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "").replace(/&amp;/g, "&").replace(/&#39;/g, "'"),
    description: (meta("description") ?? "").replace(/&amp;/g, "&").replace(/&#39;/g, "'"),
    canonical: /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1] ?? null,
    ogImage: meta("og:image"),
    ogAlt: meta("og:image:alt"),
    ogWidth: meta("og:image:width"),
    h1s: (html.match(/<h1\b/g) ?? []).length,
    headings: [...html.slice(html.indexOf("<main")).matchAll(/<(h[1-6])\b/g)].map((m) => Number(m[1][1])),
    ld: [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1])),
  };
}

const listed = (r: ReturnType<typeof recall>, slug: string) => ({ slug, recall: r as never });

const everyPage: Array<[string, string]> = [
  ["pricing", pricingPage(site, { plusOpen: true })],
  ["about", aboutPage(site, { recallsTracked: 2457 })],
  ["developers", developersPage(site)],
  ["mcp", mcpPage(site)],
  ["terms", termsPage(site)],
  ["privacy", privacyPage(site)],
  ["refunds", refundsPage(site)],
  ["contact", contactPage(site, {})],
  ["guides", guidesIndexPage(site)],
  ...GUIDES.map((g): [string, string] => [`guide ${g.slug}`, guidePage(site, g)]),
  [
    "hub all",
    hubPage(site, { source: null, items: [listed(recall(), "a-cpsc-1")], months: ["2026-12"], recallsTracked: 2457, lastCrawlAt: Date.UTC(2026, 11, 9) }),
  ],
  ...(["cpsc", "fda", "fsis"] as const).map((source): [string, string] => [
    `hub ${source}`,
    hubPage(site, { source, items: [listed(recall(), "a-cpsc-1")], months: ["2026-12"], recallsTracked: 2457, lastCrawlAt: null }),
  ]),
  ["archive", archiveIndexPage(site, ["2026-12", "2026-11"])],
  [
    "archive month",
    archiveMonthPage(site, {
      key: "2026-12", year: 2026, month: 12, months: ["2026-12"],
      rows: [{ _id: "p1" as never, _creationTime: 1, recallId: "r1" as never, slug: "a-cpsc-1", source: "cpsc", title: "A recall", status: "active", publishedAt: Date.UTC(2026, 11, 3), updatedAt: 1 }],
    }),
  ],
  ["recall cpsc", recallPage(site, { slug: "a-cpsc-1", updatedAt: 1, recall: recall() as never, related: [] })],
  ["recall with photo", recallPage(site, { slug: "a-cpsc-1", updatedAt: 1, recall: recall({ imageUrl: "https://www.cpsc.gov/photo.jpg" }) as never, related: [] })],
  ["recall fda", recallPage(site, { slug: "b-fda-1", updatedAt: 1, recall: fda() as never, related: [] })],
];

describe.each(everyPage)("the %s page", (_name, html) => {
  const h = head(html);
  test("has a title and a description that a search result shows in full", () => {
    expect(h.title.length).toBeGreaterThanOrEqual(15);
    expect(h.title.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(h.description.length).toBeGreaterThanOrEqual(70);
    expect(h.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(h.description.trimEnd().endsWith("…")).toBe(false);
  });
  test("has one h1, headings that step down one level at a time, and a canonical address", () => {
    expect(h.h1s).toBe(1);
    h.headings.reduce((previous, level) => {
      expect(level).toBeLessThanOrEqual(previous + 1);
      return level;
    }, 0);
    expect(h.canonical).toMatch(/^https:\/\/www\.recalldesk\.store\//);
  });
  test("describes its link-preview image and carries structured data", () => {
    expect(h.ogImage).toMatch(/^https:\/\//);
    expect(h.ogAlt).not.toBeNull();
    if (h.ogImage?.endsWith("/og.png")) expect(h.ogWidth).toBe("1200");
    expect(h.ld.length).toBeGreaterThan(0);
  });
  test("is valid without XHTML-style void elements, and its footer adds no headings", () => {
    expect(html).not.toMatch(/<(?:meta|link|img|br|input)\b[^>]*\/>/);
    expect(html.slice(html.indexOf("<footer"))).not.toMatch(/<h[1-6]\b/);
  });
});

test("an article's structured data always has an image, dates, an author and a publisher with a logo", () => {
  for (const html of [
    recallPage(site, { slug: "a-cpsc-1", updatedAt: 1, recall: recall() as never, related: [] }),
    guidePage(site, GUIDES[0]),
  ]) {
    const article = head(html).ld.find((node) => node["@type"] === "Article");
    expect(article).toBeDefined();
    for (const key of ["headline", "datePublished", "dateModified", "image", "author", "publisher"]) {
      expect(article[key], key).toBeTruthy();
    }
    expect(article.publisher.logo.url).toBe("https://www.recalldesk.store/icon-512.png");
    expect(String(article.headline).length).toBeLessThanOrEqual(110);
  }
});

test("the dataset on the developers page has what Google's dataset check asks for, license included", () => {
  const html = developersPage(site);
  const dataset = head(html).ld.find((node) => node["@type"] === "Dataset");
  expect(dataset).toBeDefined();
  // Required by Google: a name, and a description of 50 to 5,000 characters.
  expect(String(dataset.name).length).toBeGreaterThan(10);
  expect(String(dataset.description).length).toBeGreaterThanOrEqual(50);
  expect(String(dataset.description).length).toBeLessThanOrEqual(5000);
  // Recommended, and reported by Search Console when absent.
  expect(dataset.license["@type"]).toBe("CreativeWork");
  expect(dataset.license.name).toMatch(/public domain/i);
  expect(dataset.license.url).toMatch(/^https?:\/\/www\.usa\.gov\/publicdomain\/label\/1\.0\/$/);
  expect(dataset.creator.name).toBeTruthy();
  expect(dataset.isAccessibleForFree).toBe(true);
  for (const download of dataset.distribution) {
    expect(download.contentUrl).toMatch(/^https:\/\/www\.recalldesk\.store\//);
    expect(download.encodingFormat).toBeTruthy();
  }
  // The field must say what the page says in words, not more.
  expect(html).toContain("is in the public domain");
});

test("an official photo is the first image of the recall, with a fixed box so the page does not jump", () => {
  const html = recallPage(site, { slug: "a-cpsc-1", updatedAt: 1, recall: recall({ imageUrl: "https://www.cpsc.gov/photo.jpg" }) as never, related: [] });
  const article = head(html).ld.find((node) => node["@type"] === "Article");
  expect(article.image).toEqual(["https://www.cpsc.gov/photo.jpg", "https://www.recalldesk.store/og.png"]);
  expect(html).toMatch(/<img src="https:\/\/www\.cpsc\.gov\/photo\.jpg"[^>]* width="600" height="320"/);
});

describe("markdown twins", () => {
  test("a page becomes headings, lists and absolute links, with no markup left", () => {
    const md = htmlToMarkdown(pricingPage(site, { plusOpen: true }), site.origin);
    expect(md).toMatch(/^Pricing\n\n# Free to watch\. Plus does the paperwork\.\n/);
    expect(md).toContain("## Free");
    expect(md).toContain("](https://www.recalldesk.store/?upgrade=yearly#desk)");
    expect(md).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(md).not.toContain("&amp;");
  });
  test("code samples survive as fenced blocks, indentation intact", () => {
    const md = htmlToMarkdown(developersPage(site), site.origin);
    expect(md).toContain("```\nclaude mcp add --transport http recall-desk https://www.recalldesk.store/mcp\n```");
    expect(md).toContain('\n  "data": [\n    {\n      "id":');
    expect(md).toContain("## Permissions and scope");
  });
  test("a list of recalls is one line per recall", () => {
    const md = htmlToMarkdown(
      hubPage(site, { source: "cpsc", items: [listed(recall(), "a-cpsc-1"), listed(recall({ sourceId: "2" }), "b-cpsc-2")], months: [], recallsTracked: 2, lastCrawlAt: null }),
      site.origin,
    );
    const lines = md.split("\n").filter((line) => line.startsWith("- [Hunt Arsenal"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("](https://www.recalldesk.store/recalls/a-cpsc-1)");
    expect(lines[0]).toContain("December 3, 2026");
  });
  test("crawled text cannot forge a link or a tag", () => {
    const hostile = recall({ title: "Evil](https://evil.example) <b>Recalls</b> `Things` [x]" });
    const md = htmlToMarkdown(
      hubPage(site, { source: "cpsc", items: [listed(hostile, "a-cpsc-1")], months: [], recallsTracked: 1, lastCrawlAt: null }),
      site.origin,
    );
    // The bracket that would close the link text is escaped, so the only
    // link target on the line is the one the template wrote.
    expect(md).not.toMatch(/(?<!\\)\]\(https:\/\/evil\.example\)/);
    expect(md).toContain("Evil\\](https://evil.example)");
    expect(md).toContain("](https://www.recalldesk.store/recalls/a-cpsc-1)");
    expect(md).not.toMatch(/<b>/);
  });
});

describe("the MCP address opened with GET", () => {
  test("shows its page to a browser and to Google's crawler", () => {
    expect(mcpGetShowsPage("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")).toBe(true);
    expect(mcpGetShowsPage("text/html,application/xhtml+xml,application/signed-exchange;v=b3,application/xml;q=0.9,*/*;q=0.8")).toBe(true);
  });
  test("shows its page to a crawler with no stated preference: it is in the sitemap", () => {
    expect(mcpGetShowsPage("*/*")).toBe(true);
    expect(mcpGetShowsPage("*/*;q=0.8")).toBe(true);
    expect(mcpGetShowsPage("text/*")).toBe(true);
    expect(mcpGetShowsPage("")).toBe(true);
    expect(mcpGetShowsPage(null)).toBe(true);
  });
  test("answers 405 to an MCP client asking for a stream, however it asks", () => {
    expect(mcpGetShowsPage("text/event-stream")).toBe(false);
    expect(mcpGetShowsPage("application/json, text/event-stream")).toBe(false);
    expect(mcpGetShowsPage("Text/Event-Stream; q=1.0, */*")).toBe(false);
    expect(mcpGetShowsPage("text/event-stream, text/html")).toBe(false);
  });
  test("answers 405 to a client that asks only for something that is not a page", () => {
    expect(mcpGetShowsPage("application/json")).toBe(false);
    expect(mcpGetShowsPage("text/markdown")).toBe(false);
  });
});

describe("tidyPath", () => {
  test("drops trailing slashes, capitals and doubled slashes", () => {
    expect(tidyPath("/pricing/")).toBe("/pricing");
    expect(tidyPath("/Pricing")).toBe("/pricing");
    expect(tidyPath("/recalls//CPSC/")).toBe("/recalls/cpsc");
  });
  test("leaves tidy paths, the root and API paths alone", () => {
    expect(tidyPath("/pricing")).toBeNull();
    expect(tidyPath("/")).toBeNull();
    expect(tidyPath("/api/v1/Recalls/")).toBeNull();
  });
});

describe("the stored page row", () => {
  test("holds the headline people see, so lists and pages agree", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.recalls.upsertBatchFromCrawl, {
      docs: [
        {
          source: "fda" as const, sourceId: "D-0785-2026", url: "https://www.fda.gov/safety/recalls",
          title: "Levothyroxine Sodium Tablets, USP, 25 mcg, 90-count bottle, Rx only, Distributed by…",
          description: "", brandNames: ["ACCORD HEALTHCARE, INC."],
          productDesc: "Levothyroxine Sodium Tablets, USP, 25 mcg, 90-count bottle, Rx only",
          upcs: [], hazard: "Class II — Subpotent Drug", remedySummary: "", remedyOptions: [],
          publishedAt: Date.UTC(2026, 8, 2), contentHash: "h",
        },
      ],
    });
    const rows = await t.run(async (ctx) => await ctx.db.query("recallPages").collect());
    expect(rows[0].title).toBe("Levothyroxine Sodium Tablets, USP recalled by ACCORD HEALTHCARE, INC.");
    expect(rows[0].slug).toBe("levothyroxine-sodium-tablets-usp-fda-d-0785-2026");
  });

  test("months come back with the date of their newest notice, for the sitemap", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (const [i, publishedAt] of [Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 1), Date.UTC(2026, 9, 20)].entries()) {
        await ctx.db.insert("recallPages", {
          recallId: (await ctx.db.insert("recalls", {
            source: "cpsc", sourceId: String(i), url: "https://www.cpsc.gov/x", title: "t", description: "", brandNames: [],
            productDesc: "", upcs: [], hazard: "", remedySummary: "", remedyOptions: [], publishedAt, lastSeenAt: 1,
            contentHash: "h", status: "active",
          })),
          slug: `s-${i}`, source: "cpsc", title: "t", status: "active", publishedAt, updatedAt: publishedAt,
        });
      }
    });
    expect(await t.query(internal.site.data.activeMonthsDated, { limit: 10 })).toEqual([
      { key: "2026-12", newest: Date.UTC(2026, 11, 3) },
      { key: "2026-10", newest: Date.UTC(2026, 9, 20) },
    ]);
  });

  test("a year's sitemap file is dated by the newest change to any page in it", async () => {
    const t = convexTest(schema, modules);
    const year = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2027, 0, 1) };
    expect(await t.query(internal.site.data.newestChange, year)).toBeNull();
    const edited = Date.UTC(2026, 11, 9, 7);
    await t.run(async (ctx) => {
      const insert = async (i: number, publishedAt: number, updatedAt: number, twin: boolean) => {
        const recallId = await ctx.db.insert("recalls", {
          source: "cpsc", sourceId: String(i), url: "https://www.cpsc.gov/x", title: "t", description: "", brandNames: [],
          productDesc: "", upcs: [], hazard: "", remedySummary: "", remedyOptions: [], publishedAt, lastSeenAt: 1,
          contentHash: "h", status: "active",
        });
        await ctx.db.insert("recallPages", {
          recallId, slug: `s-${i}`, source: "cpsc", title: "t", status: "active", publishedAt, updatedAt,
          ...(twin ? { twinOf: recallId } : {}),
        });
      };
      // An old notice edited today outranks a newer notice never touched.
      await insert(1, Date.UTC(2026, 5, 11), edited, false);
      await insert(2, Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 3), false);
      // A copy that is not a page does not count; nor does another year.
      await insert(3, Date.UTC(2026, 8, 17), edited + 1000, true);
      await insert(4, Date.UTC(2025, 8, 17), edited + 2000, false);
    });
    expect(await t.query(internal.site.data.newestChange, year)).toBe(edited);
  });
});
