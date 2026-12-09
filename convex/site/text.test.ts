import { describe, expect, test } from "vitest";
import { esc, jsonLd, paragraphs, safeUrl } from "./html";
import { slugFromIdOrUrl } from "./mcp";
import {
  displayTitle,
  firstClause,
  hazardShort,
  mdBlock,
  mdInline,
  monthKeysBetween,
  monthRange,
  recallSlug,
  sentenceEnd,
  slugify,
  unitsLabel,
} from "./text";

describe("slugify", () => {
  test("lowercases, strips punctuation and accents, joins with hyphens", () => {
    expect(slugify("Teton Outfitters Recalls 509® Youth “Tactical 2.0” Helmets")).toBe(
      "teton-outfitters-recalls-509-youth-tactical-2-0-helmets",
    );
    expect(slugify("Crème brûlée — Nestlé's")).toBe("creme-brulee-nestles");
  });
  test("cuts at a word boundary, never mid-word or on a hyphen", () => {
    const slug = slugify("one two three four five six seven eight nine ten eleven", 30);
    expect(slug.length).toBeLessThanOrEqual(30);
    expect(slug.endsWith("-")).toBe(false);
    expect("one-two-three-four-five-six-seven-eight-nine-ten-eleven".startsWith(slug)).toBe(true);
    expect(slug.split("-").every((w) => ["one", "two", "three", "four", "five", "six", "seven"].includes(w))).toBe(true);
  });
});

describe("recallSlug", () => {
  const cpsc = {
    source: "cpsc" as const,
    sourceId: "11085",
    title: "Teton Outfitters Recalls 509 Youth Helmets Due to Lead",
    productDesc: "509 Youth Tactical 2.0 Helmets",
    brandNames: ["Teton Outfitters LLC"],
  };
  test("ends with the agency and its record number, which make it unique", () => {
    // The reason ("Due to Lead") is not part of the address: it names the thing.
    expect(recallSlug(cpsc)).toBe("teton-outfitters-recalls-509-youth-helmets-cpsc-11085");
  });
  test("is only url-safe characters", () => {
    const slug = recallSlug({ ...cpsc, source: "fsis", sourceId: "PHA-120222025-001 " });
    expect(slug).toMatch(/^[a-z0-9-]+$/);
    expect(slug.endsWith("-fsis-pha-120222025-001")).toBe(true);
  });
  test("an untitled record still gets a slug", () => {
    expect(recallSlug({ ...cpsc, title: "…", productDesc: "" })).toBe("cpsc-11085");
  });
});

describe("displayTitle", () => {
  test("FDA records get a headline from the product and the recalling firm", () => {
    expect(
      displayTitle({
        source: "fda",
        title: "Oxycodone Hydrochloride Tablets, USP, 5 mg, 100 Tablets per carton (10 x 10 unit dose…",
        productDesc:
          "Oxycodone Hydrochloride Tablets, USP, 5 mg, 100 Tablets per carton (10 x 10 unit dose blister cards), Rx Only",
        brandNames: ["American Health Packaging"],
      }),
    ).toBe("Oxycodone Hydrochloride Tablets, USP recalled by American Health Packaging");
  });
  test("CPSC and FSIS headlines are used as published", () => {
    expect(
      displayTitle({ source: "cpsc", title: "  A  Recalls   B ", productDesc: "x", brandNames: [] }),
    ).toBe("A Recalls B");
  });
});

describe("small formatters", () => {
  test("firstClause stops at packaging detail and never ends in punctuation", () => {
    expect(firstClause("Ground Beef 80/20, 16 oz. tray pack; UPC 1234")).toBe("Ground Beef 80/20");
    expect(firstClause("x".repeat(200)).endsWith("…")).toBe(true);
  });
  test("hazardShort keeps the first sentence", () => {
    expect(hazardShort("The cord can overheat. It poses a fire hazard.")).toBe("The cord can overheat.");
  });
  test("unitsLabel adds the noun only to bare counts", () => {
    expect(unitsLabel("About 8,680 (In addition, 1,800 units sold in Canada)")).toBe("About 8,680 units");
    expect(unitsLabel("24067 cartons")).toBe("24067 cartons");
  });
  test("monthRange rejects malformed keys", () => {
    expect(monthRange("2026-13")).toBeNull();
    expect(monthRange("2026-1")).toBeNull();
    expect(monthRange("2026-12")).toEqual({
      start: Date.UTC(2026, 11, 1),
      end: Date.UTC(2027, 0, 1),
      year: 2026,
      month: 12,
    });
  });
  test("monthKeysBetween lists months newest first across a year boundary", () => {
    expect(monthKeysBetween(Date.UTC(2026, 10, 15), Date.UTC(2027, 1, 2))).toEqual([
      "2027-02", "2027-01", "2026-12", "2026-11",
    ]);
  });
});

describe("html safety", () => {
  test("esc neutralises markup in crawled text", () => {
    expect(esc(`<script>alert("x")</script> & 'y'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;",
    );
  });
  test("safeUrl only passes absolute http(s) links", () => {
    expect(safeUrl("https://ride509.com/pages/recalls")).toBe("https://ride509.com/pages/recalls");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html,<b>x</b>")).toBeNull();
    expect(safeUrl("/relative")).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
  });
  test("paragraphs escapes each paragraph", () => {
    expect(paragraphs("one <b>\n\ntwo")).toBe("<p>one &lt;b&gt;</p>\n<p>two</p>");
  });
  test("jsonLd cannot close its own script element", () => {
    const out = jsonLd({ name: "</script><script>alert(1)</script>" });
    expect(out.match(/<\/script>/g)?.length).toBe(1);
  });
});

describe("slugFromIdOrUrl", () => {
  test("accepts an id, a page url or a markdown url", () => {
    expect(slugFromIdOrUrl("foo-cpsc-1")).toBe("foo-cpsc-1");
    expect(slugFromIdOrUrl("https://www.recalldesk.store/recalls/foo-cpsc-1")).toBe("foo-cpsc-1");
    expect(slugFromIdOrUrl("https://www.recalldesk.store/recalls/foo-cpsc-1.md?utm=x#top")).toBe("foo-cpsc-1");
  });
});

describe("sentences and abbreviations", () => {
  test("a period after an initial or an abbreviation does not end the sentence", () => {
    expect(hazardShort("The ground beef may be contaminated with E. coli O157:H7. Consumers should not eat it.")).toBe(
      "The ground beef may be contaminated with E. coli O157:H7.",
    );
    expect(hazardShort("Class I — Product may contain Salmonella spp. contamination. Do not eat.")).toBe(
      "Class I — Product may contain Salmonella spp. contamination.",
    );
    expect(hazardShort("Sold by Acme Inc. and U.S. distributors in 16 oz. bags. Return it.")).toBe(
      "Sold by Acme Inc. and U.S. distributors in 16 oz. bags.",
    );
    expect(hazardShort("It can overheat! Stop using it.")).toBe("It can overheat!");
    expect(hazardShort("No sentence end here")).toBe("No sentence end here");
  });
  test("sentenceEnd returns -1 when every period is an abbreviation", () => {
    expect(sentenceEnd("Dr. Smith's No. 5 tonic")).toBe(-1);
    expect(sentenceEnd("One. Two.")).toBe(4);
  });
  test("an FDA headline is not cut at an abbreviation", () => {
    expect(firstClause("Dr. Smith's Herbal Tonic, 8 fl. oz. bottle; UPC 1234")).toBe("Dr. Smith's Herbal Tonic");
    expect(
      displayTitle({
        source: "fda",
        title: "x",
        productDesc: "St. Ives Apricot Scrub (6 oz. tube), Lot 44",
        brandNames: ["Unilever"],
      }),
    ).toBe("St. Ives Apricot Scrub recalled by Unilever");
    expect(recallSlug({ source: "fda", sourceId: "F-1-2027", title: "x", productDesc: "Dr. Smith's Tonic. Net wt 8 oz.", brandNames: ["Acme"] })).toBe(
      "dr-smiths-tonic-fda-f-1-2027",
    );
  });
});

describe("markdown escaping", () => {
  test("crawled text cannot form a link, a tag or a code span", () => {
    expect(mdInline("Evil](https://evil.example) [x")).toBe("Evil\\](https://evil.example) \\[x");
    expect(mdInline("a <script>alert(1)</script> `b` \\ c")).toBe("a \\<script\\>alert(1)\\</script\\> \\`b\\` \\\\ c");
    expect(mdInline("  spaced \n out  ")).toBe("spaced out");
    expect(mdBlock("one\n\n\n\ntwo [x](y)")).toBe("one\n\ntwo \\[x\\](y)");
  });
});

describe("the name of an FDA product", () => {
  const name = (productDesc: string, firm: string) =>
    displayTitle({ source: "fda", title: "x", productDesc, brandNames: [firm] });
  test("titles and initials lead into the name", () => {
    expect(name("Dr. Praeger's California Veggie Burgers, 10 oz box", "Dr. Praeger's")).toBe(
      "Dr. Praeger's California Veggie Burgers recalled by Dr. Praeger's",
    );
    expect(name("Mrs. Butterworth's Original Pancakes; 12 ct", "Pinnacle Foods")).toBe(
      "Mrs. Butterworth's Original Pancakes recalled by Pinnacle Foods",
    );
    expect(name("J. Higgs Loaded Bacon Cheddar Potato Chips (7.75 oz)", "Saratoga")).toBe(
      "J. Higgs Loaded Bacon Cheddar Potato Chips recalled by Saratoga",
    );
    expect(name("Man Fon Inc. Won Ton Wrappers Extra Thin, 5 lb case", "Man Fon Inc")).toBe(
      "Man Fon Inc. Won Ton Wrappers Extra Thin recalled by Man Fon Inc",
    );
  });
  test("a unit ends the name only once there is a name", () => {
    expect(name("28 oz. Gatorade Lemon Lime; Gatorade Orange", "PepsiCo")).toBe(
      "28 oz. Gatorade Lemon Lime recalled by PepsiCo",
    );
    expect(name("Prolon Everyday Apulian Almond Cocoa Spread Net Wt. 8.47 oz. Product is packaged in a jar.", "L-Nutra")).toBe(
      "Prolon Everyday Apulian Almond Cocoa Spread Net Wt. 8.47 oz recalled by L-Nutra",
    );
    expect(name("Jalapeno Ranch packed in 16 oz. glass jars, 12 per case", "Jaime's")).toBe(
      "Jalapeno Ranch packed in 16 oz. glass jars recalled by Jaime's",
    );
  });
});
