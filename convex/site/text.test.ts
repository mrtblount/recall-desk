import { describe, expect, test } from "vitest";
import { esc, jsonLd, paragraphs, safeUrl } from "./html";
import { slugFromIdOrUrl } from "./mcp";
import {
  displayTitle,
  firstClause,
  hazardShort,
  monthKeysBetween,
  monthRange,
  recallSlug,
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
    expect(recallSlug(cpsc)).toBe("teton-outfitters-recalls-509-youth-helmets-due-to-lead-cpsc-11085");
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
