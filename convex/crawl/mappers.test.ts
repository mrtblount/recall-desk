import { afterEach, expect, test, vi } from "vitest";
import { cpscRecallNumber, fetchAndMapCpsc, hashed, reconcileTitle, titleFromUrlSlug } from "./cpsc";
import { extractUpcsFromText, mapFdaRecord } from "./fda";
import { extractFsisRemedy, mapFsisRecord, stripHtml } from "./fsis";

const fdaRecord = {
  recall_number: "H-1258-2026",
  product_description: "Glutinous Rice Balls NET WT. 14.1 OZ UPC: 6908791000053",
  reason_for_recall: "Potential contamination with Burkholderia cepacia.",
  recalling_firm: "H & U Inc. dba Sun Noodle",
  classification: "Class II",
  status: "Ongoing",
  distribution_pattern: "FL, MI, MS, and OH.",
  report_date: "20260902",
  code_info: "UPC No. 632687615989; Lot No. 30661601.",
  product_quantity: "1,990 bottles",
  voluntary_mandated: "Voluntary: Firm initiated",
  initial_firm_notification: "Letter",
};

test("FDA mapper: full record", () => {
  const doc = mapFdaRecord(fdaRecord)!;
  expect(doc.source).toBe("fda");
  expect(doc.sourceId).toBe("H-1258-2026");
  expect(doc.publishedAt).toBe(Date.parse("2026-09-02T00:00:00Z"));
  expect(doc.hazard).toContain("Class II");
  expect(doc.upcs).toContain("632687615989");
  expect(doc.upcs).toContain("6908791000053");
  expect(doc.statusOverride).toBe("active");
  expect(doc.brandNames).toEqual(["H & U Inc. dba Sun Noodle"]);
});

test("FDA mapper: Terminated maps to closed; degenerate ids skipped", () => {
  expect(mapFdaRecord({ ...fdaRecord, status: "Terminated" })!.statusOverride).toBe("closed");
  expect(mapFdaRecord({ ...fdaRecord, status: "Completed" })!.statusOverride).toBe("closed");
  expect(mapFdaRecord({ ...fdaRecord, recall_number: "N/A" })).toBeNull();
  expect(mapFdaRecord({ ...fdaRecord, recall_number: "" })).toBeNull();
  expect(mapFdaRecord({ ...fdaRecord, report_date: "not-a-date" })).toBeNull();
});

test("FDA mapper: missing more_code_info key is fine (skeptic-verified shape)", () => {
  const doc = mapFdaRecord({ ...fdaRecord, more_code_info: undefined })!;
  expect(doc.upcs.length).toBeGreaterThan(0);
});

test("UPC extraction handles GTIN and separators", () => {
  expect(extractUpcsFromText("GTIN: 20884521128009 and UPC No. 6 32687-61598 9")).toEqual([
    "20884521128009",
    "632687615989",
  ]);
});

const fsisRecord = {
  langcode: "English",
  field_recall_number: "007-2020-EXP ",
  field_title: "Ferrarini USA &amp; Co. Recalls Imported Meat &#039;Products&#039;",
  field_recall_date: "2026-09-06",
  field_recall_type: "Active Recall",
  field_risk_level: "High - Class I",
  field_recall_reason: ["Product Contamination"],
  field_summary:
    "<p><strong>WASHINGTON,&nbsp;</strong>Sept. 06, 2026 – Prime Line is recalling ham. Consumers who have purchased these products are urged not to consume them. These products should be thrown away or returned to the place of purchase.</p>",
  field_product_items: ["•\tCardboard cases containing two pieces of ham"],
  field_states: ["Texas", "Idaho", "Texas"],
  field_recall_url: "http://www.fsis.usda.gov/recalls-alerts/example",
};

test("FSIS mapper: Active Recall asserts active (reopen path)", () => {
  const doc = mapFsisRecord({ ...fsisRecord, field_recall_number: "019-2026" })!;
  expect(doc.statusOverride).toBe("active");
  expect(doc.hazard).toBe("Product Contamination (High - Class I)");
});

test("FSIS mapper: trims id, detects -EXP expansion despite trailing space", () => {
  const doc = mapFsisRecord(fsisRecord)!;
  expect(doc.sourceId).toBe("007-2020-EXP");
  expect(doc.statusOverride).toBe("expanded");
  expect(doc.title).toBe("Ferrarini USA & Co. Recalls Imported Meat 'Products'");
  expect(doc.url).toBe("https://www.fsis.usda.gov/recalls-alerts/example");
  expect(doc.productDesc).toBe("Cardboard cases containing two pieces of ham");
  expect(doc.unitsText).toBe("Distributed in 2 states");
  expect(doc.remedySummary).toContain("urged not to consume");
  expect(doc.remedySummary).toContain("thrown away or returned");
});

test("FSIS mapper: Closed Recall -> closed; Spanish rows skipped", () => {
  expect(
    mapFsisRecord({ ...fsisRecord, field_recall_number: "019-2026", field_recall_type: "Closed Recall" })!
      .statusOverride,
  ).toBe("closed");
  expect(mapFsisRecord({ ...fsisRecord, langcode: "Spanish" })).toBeNull();
});

test("FSIS helpers: entity decoding and remedy extraction stay verbatim", () => {
  expect(stripHtml("<p>a&nbsp;&amp;&nbsp;b</p>")).toBe("a & b");
  expect(extractFsisRemedy("Intro. Nothing relevant here.")).toBe("");
});


// ---- CPSC ------------------------------------------------------------------

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const CPSC_BASE = "https://www.cpsc.gov/Recalls/2026/";

test("CPSC: a headline that names the wrong product is corrected from the notice's own address", () => {
  // Real record 10818: the data service titled a pajamas recall with the
  // product of the record before it.
  expect(
    reconcileTitle(
      "Arctic Zone Titan Pro Coolers Recalled Due to Risk of Serious Injury or Death from Burn Hazard; Violates Mandatory Flammability Standards for Children's Sleepwear",
      `${CPSC_BASE}The-Black-Sheep-Fam-Recalls-Childrens-Pajamas-Due-to-Risk-of-Serious-Injury-or-Death-from-Burn-Hazard-Violates-Mandatory-Flammability-Standards-for-Childrens-Sleepwear`,
      "Girls' Sleepshirt and Kids' Unisex Jogger Pajama Sets The Black Sheep Fam, of Kewaskum, Wisconsin This recall involves The Black Sheep Fam Kids' Unisex Jogger Pajama Sets and Girls' Sleepshirts. The recalled pajamas were sold in various children's sizes.",
    ),
  ).toBe(
    "The Black Sheep Fam Recalls Children's Pajamas Due to Risk of Serious Injury or Death from Burn Hazard; Violates Mandatory Flammability Standards for Children's Sleepwear",
  );
  // Real record 10830.
  expect(
    reconcileTitle(
      "Joolz Recalls Aer2 Car Seat Adapters for Strollers Due to Risk of Serious Injury or Death from Suffocation and Fall Hazards; Violates Mandatory Standard for Infant Sleep Products",
      `${CPSC_BASE}CooCooBaby-Baby-Loungers-Recalled-Due-to-Risk-of-Serious-Injury-or-Death-from-Suffocation-and-Fall-Hazards-Violates-Mandatory-Standard-for-Infant-Sleep-Products`,
      'CooCooBaby Baby Loungers CooCooBaby, of China This recall involves the "Classic" and "Deluxe" CooCooBaby Baby Loungers.',
    ),
  ).toBe(
    "CooCooBaby Baby Loungers Recalled Due to Risk of Serious Injury or Death from Suffocation and Fall Hazards; Violates Mandatory Standard for Infant Sleep Products",
  );
});

test("CPSC: a headline is left exactly as written when the record's own text backs it", () => {
  const same = (title: string, slug: string, evidence: string) =>
    expect(reconcileTitle(title, `${CPSC_BASE}${slug}`, evidence)).toBe(title);
  // Punctuation the address cannot carry.
  same(
    "C.A.M.P. Recalls Mountain Ice Axes Due to Risk of Serious Injury or Death from Fall Hazard",
    "CAMP-Recalls-Mountain-Ice-Axes-Due-to-Risk-of-Serious-Injury-or-Death-from-Fall-Hazard",
    "X-Dream, X-Dream Total Dry C.A.M.P. USA Inc., of Golden, Colorado",
  );
  same(
    "Target Recalls Cat & Jack Children's Sandals Due to Risk of Serious Injury or Death from Choking Hazard",
    "Target-Recalls-Cat-Jack-Childrens-Sandals-Due-to-Risk-of-Serious-Injury-or-Death-from-Choking-Hazard",
    "Cat & Jack Children's Sandals Target, of Minneapolis, Minnesota",
  );
  // A typo in the address, a typo in the title: neither is ours to fix.
  same(
    "7-Drawer Dressers Recalled Due to Risk of Serious Injury or Death from Tip-Over and Entrapment Hazards; Sold on Amazon.com by Hasuit Direct",
    "7-Drawer-Dressers-Recalled-Du-to-Risk-of-Serious-Injury-or-Death-from-Tip-Over-and-Entrapment-Hazards-Sold-on-Amazon-com-by-Hasuit-Direct",
    "Hasuit 7-Drawer Dressers Shenzhen DUOMENGDUO Electronic Commerce Co., Ltd., dba Hasuit Direct, of China",
  );
  same(
    "Madewell Recalls Women's Sweaters Due to Due to Risk of Serious Injury or Death from Burn Hazard",
    "Madewell-Recalls-Womens-Sweaters-Due-to-Risk-of-Serious-Injury-or-Death-from-Burn-Hazard",
    "Madewell Double V-Neck Pullover and V-Neck Cardigan Sweaters J. Crew Group, LLC of New York, New York",
  );
  // An address CPSC cut short, or numbered to keep two apart.
  same(
    "Golden Link Recalls Fantastic Four Cups with LED Lights Due to Risk of Serious Injury; Violate Mandatory Standard for Consumer Products",
    "Golden-Link-Recalls-Fantastic-Four-Cups-with-LED-Lights-Due-to-Risk-of-Serious-Injury-Violate-Mandatory-Standard-for-Consumer",
    "Fantastic Four Drinking Cups Golden Link, of Middletown, New York",
  );
  same("Trouble Lights Recalled by Big Roc Tools", "Trouble-Lights-Recalled-by-Big-Roc-Tools1", "Trouble Lights Big Roc Tools Inc.");
  // Both headlines unsupported: no grounds to prefer either.
  same("Alpha Beta Widgets Recalled Due to Fire Hazard", "Gamma-Delta-Gadgets-Recalled-Due-to-Fire-Hazard", "Something else entirely");
  // Not a notice address at all.
  expect(reconcileTitle("Alpha Beta Widgets Recalled", "https://example.com/x/Gamma-Delta-Gadgets-Recalled", "Gamma Delta Gadgets")).toBe(
    "Alpha Beta Widgets Recalled",
  );
});

test("CPSC: the address is read as words, without its numbering or a malformed escape breaking the crawl", () => {
  expect(titleFromUrlSlug(`${CPSC_BASE}Hayward-Industries-Recalls-Universal-Pool-Heaters-0`)).toBe(
    "Hayward Industries Recalls Universal Pool Heaters",
  );
  expect(titleFromUrlSlug(`${CPSC_BASE}Friedrich-Recalls-K%C3%9CHL-Units?x=1`)).toBe("Friedrich Recalls KÜHL Units");
  expect(titleFromUrlSlug(`${CPSC_BASE}Bad-%E0%A4%A-Escape`)).toBe("Bad %E0%A4%A Escape");
});

test("CPSC: the public recall number is printed the way the notice prints it", () => {
  expect(cpscRecallNumber("26554")).toBe("26-554");
  expect(cpscRecallNumber("26-554")).toBe("26-554");
  expect(cpscRecallNumber(" 00123 ")).toBe("00-123");
  expect(cpscRecallNumber("")).toBeUndefined();
  expect(cpscRecallNumber(null)).toBeUndefined();
  // Older releases covered several recalls: the notice prints "99-003b".
  expect(cpscRecallNumber("99003b")).toBe("99-003b");
  expect(cpscRecallNumber("99-003a")).toBe("99-003a");
  expect(cpscRecallNumber("2655")).toBe("2655");
  expect(cpscRecallNumber("26554AB")).toBe("26554AB");
});

const cpscRecord = {
  RecallID: 10818,
  RecallNumber: "26554",
  RecallDate: "2026-06-11T00:00:00",
  LastPublishDate: "2026-06-11T00:00:00",
  Title:
    "Arctic Zone Titan Pro Coolers Recalled Due to Risk of Serious Injury or Death from Burn Hazard; Violates Mandatory Flammability Standards for Children's Sleepwear",
  URL: `${CPSC_BASE}The-Black-Sheep-Fam-Recalls-Childrens-Pajamas-Due-to-Risk-of-Serious-Injury-or-Death-from-Burn-Hazard-Violates-Mandatory-Flammability-Standards-for-Childrens-Sleepwear`,
  Description: "This recall involves The Black Sheep Fam Kids' Unisex Jogger Pajama Sets and Girls' Sleepshirts.",
  Products: [{ Name: "Girls' Sleepshirt and Kids' Unisex Jogger Pajama Sets", NumberOfUnits: "About 2,100" }],
  Manufacturers: [],
  Retailers: [{ Name: "The Black Sheep Fam, of Kewaskum, Wisconsin" }],
  Hazards: [{ Name: "The recalled children's pajamas violate the mandatory flammability safety standard." }],
  Remedies: [{ Name: "Consumers should stop using the pajamas immediately." }],
  RemedyOptions: [{ Option: "Refund" }],
};

const respondWith = (body: unknown) =>
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 200 }));

test("CPSC: a fetched record carries the corrected headline and its public number", async () => {
  respondWith([cpscRecord]);
  const { docs, fetched, skipped } = await fetchAndMapCpsc("2026-06-01");
  expect({ fetched, skipped }).toEqual({ fetched: 1, skipped: 0 });
  expect(docs[0].sourceId).toBe("10818");
  expect(docs[0].recallNumber).toBe("26-554");
  expect(docs[0].title).toMatch(/^The Black Sheep Fam Recalls Children's Pajamas Due to/);
});

test("CPSC: the public number is not part of the content hash, so reading it never looks like a changed notice", async () => {
  respondWith([cpscRecord]);
  const withNumber = (await fetchAndMapCpsc("2026-06-01")).docs[0];
  respondWith([{ ...cpscRecord, RecallNumber: null }]);
  const without = (await fetchAndMapCpsc("2026-06-01")).docs[0];
  expect(without.recallNumber).toBeUndefined();
  expect(withNumber.contentHash).toBe(without.contentHash);
  // And it is the hash of the content alone.
  const { contentHash: _hash, recallNumber: _number, ...content } = withNumber;
  expect((await hashed(content)).contentHash).toBe(withNumber.contentHash);
});

const SERVICE_ERROR = [
  // Seen 2026-12-09, with HTTP 200.
  { RecallID: 0, RecallNumber: null, URL: null, Title: "Error retrieving Recalls: The underlying provider failed on Open." },
];

test("CPSC: the service's own error reply fails the run instead of passing as an empty result", async () => {
  vi.useFakeTimers();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(new URL(url).search);
    return new Response(JSON.stringify(SERVICE_ERROR), { status: 200 });
  });
  const outcome = expect(fetchAndMapCpsc("2026-12-01")).rejects.toThrow(/reported a failure: Error retrieving Recalls/);
  await vi.runAllTimersAsync();
  await outcome;
  // It asked again before giving up, did not ask forever, and asked the
  // second and third time at addresses the service has no stored answer for.
  expect(asked).toHaveLength(3);
  expect(asked[0]).toBe("?format=json&LastPublishDateStart=2026-12-01");
  expect(asked[1]).toMatch(/^\?format=json&LastPublishDateStart=2026-12-01&try=[a-z0-9]+$/);
  expect(asked[2]).toMatch(/^\?format=json&LastPublishDateStart=2026-12-01&try=[a-z0-9]+$/);
  expect(new Set(asked).size).toBe(3);
});

test("CPSC: a momentary failure is ridden out", async () => {
  vi.useFakeTimers();
  const answers = [
    new Response("busy", { status: 503 }),
    new Response(JSON.stringify(SERVICE_ERROR), { status: 200 }),
    new Response(JSON.stringify([cpscRecord]), { status: 200 }),
  ];
  vi.stubGlobal("fetch", async () => answers.shift()!);
  const outcome = fetchAndMapCpsc("2026-06-01");
  await vi.runAllTimersAsync();
  expect((await outcome).docs.map((d) => d.sourceId)).toEqual(["10818"]);
});
