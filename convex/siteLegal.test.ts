import { expect, test } from "vitest";
import { llmsTxt } from "./site/api";
import { ORG } from "./site/pages";
import { aboutPage, privacyPage, refundsPage, termsPage } from "./site/staticPages";

const site = { origin: "https://www.recalldesk.store", indexable: true };

test("the terms name the company, the state and the governing law", () => {
  const terms = termsPage(site);
  expect(terms).toContain("Recall Desk is a product of Four30 LLC, a company in Connecticut, United States.");
  expect(terms).toContain("<h2>Governing law</h2>");
  expect(terms).toContain("governed by the laws of the State of Connecticut");
  expect(terms).toContain("Updated December 9, 2026");
  // The refund promise Tony confirmed is still there.
  expect(terms).toContain("within 14 days of a charge");
});

test("the privacy policy says who is responsible, and the refund policy still promises 14 days", () => {
  const privacy = privacyPage(site);
  expect(privacy).toContain("operated by Four30 LLC, a company in Connecticut");
  expect(privacy).toContain("Updated December 9, 2026");
  const refunds = refundsPage(site);
  expect(refunds).toContain("within 14 days of a charge");
  expect(refunds).toContain("Updated December 8, 2026");
});

test("the About page, the footer and llms.txt name the owner", () => {
  const about = aboutPage(site, { recallsTracked: 2638 });
  expect(about).toContain("owned by Four30 LLC, a company in Connecticut");
  // The footer is part of every server-rendered page.
  expect(about).toContain("Recall Desk is a product of Four30 LLC. It is an independent service");
  expect(llmsTxt(site, { latest: [], recallsTracked: 2638 })).toContain("a product of Four30 LLC, a company in Connecticut");
});

test("the organization record carries the legal name and the state, and no street address", () => {
  const org = ORG(site.origin);
  expect(org.name).toBe("Recall Desk");
  expect(org.legalName).toBe("Four30 LLC");
  expect(org.address).toEqual({ "@type": "PostalAddress", addressRegion: "CT", addressCountry: "US" });
});
