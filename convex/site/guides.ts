import { FREE_ITEM_LIMIT } from "../plans";
import { esc, renderPage, SHARE_CARD, SITE_NAME } from "./html";
import { breadcrumbs, ORG, type SiteCtx } from "./pages";
import { brandedTitle } from "./text";

/** When the guides were written and last checked against the agencies'
 * pages. Change `GUIDES_REVIEWED` when a guide's content changes. */
const GUIDES_PUBLISHED = "2026-12-08";
const GUIDES_REVIEWED = "2026-12-09";

/**
 * Evergreen guides: the questions people actually type when a recall
 * touches them. Hand-written from the agencies' own published processes;
 * each links to the official source. Keep them short and checkable.
 */

export type Guide = {
  slug: string;
  /** The headline on the page. */
  title: string;
  /** A shorter form for the <title>, when the headline does not fit. */
  shortTitle?: string;
  description: string;
  /** The question as a person would ask it (FAQ structured data). */
  question: string;
  /** One-paragraph direct answer, shown first (and quoted by answer engines). */
  answer: string;
  /** Trusted body markup. */
  body: string;
};

const SOURCES = `<h2>Official sources</h2>
<ul>
<li><a href="https://www.cpsc.gov/Recalls" rel="noopener">CPSC recalls</a> and <a href="https://www.saferproducts.gov" rel="noopener">SaferProducts.gov</a> (consumer products)</li>
<li><a href="https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts" rel="noopener">FDA recalls, market withdrawals and safety alerts</a> (food, drugs, medical devices, cosmetics, pet food)</li>
<li><a href="https://www.fsis.usda.gov/recalls" rel="noopener">USDA-FSIS recalls and public health alerts</a> (meat, poultry, egg products)</li>
<li><a href="https://www.nhtsa.gov/recalls" rel="noopener">NHTSA recalls</a> (vehicles, tires, car seats)</li>
</ul>`;

export const GUIDES: Guide[] = [
  {
    slug: "how-to-check-if-a-product-is-recalled",
    title: "How to check if something you own has been recalled",
    question: "How do I check if something I own has been recalled?",
    description:
      "Where U.S. recalls are published, what details to look for on the product, and how to match a recall to the exact model you own.",
    answer:
      "Search the product's brand and name on the agency that regulates it (the CPSC for household products, the FDA for food and medicine, USDA-FSIS for meat and poultry, NHTSA for vehicles), then compare the model number, date code or lot number on your product with the ones listed in the notice. A recall only applies to you if those details match.",
    body: `<h2>1. Find the details on the product</h2>
<p>A recall almost never covers every unit a company made. Notices list specific models, date codes or lots, so collect these before you search:</p>
<ul>
<li><strong>Household products:</strong> brand, model number and serial number or date code. Look on the underside, the back, inside the battery door or on a sewn-in label.</li>
<li><strong>Food:</strong> brand, product name, package size, lot code and best-by date. Meat and poultry also carry an establishment number (“EST.” or “P-”) inside the USDA mark of inspection.</li>
<li><strong>Medicine:</strong> the drug name and strength, the NDC (National Drug Code) and the lot number, printed on the box, bottle or pharmacy label.</li>
</ul>

<h2>2. Search the right agency</h2>
<p>Recalls are published by the agency that regulates the product. There is no single government list that covers everything in one search.</p>
<ul>
<li>Furniture, toys, appliances, tools, electronics, baby gear: the <strong>CPSC</strong>.</li>
<li>Food, supplements, medicine, medical devices, cosmetics, pet food: the <strong>FDA</strong>.</li>
<li>Meat, poultry and egg products: <strong>USDA-FSIS</strong>.</li>
<li>Cars, trucks, tires and car seats: <strong>NHTSA</strong>, which lets you search by VIN.</li>
</ul>
<p>Recall Desk searches the CPSC, FDA and USDA-FSIS together: <a href="/recalls">search all three</a> by product, brand or model.</p>

<h2>3. Compare the notice with what you have</h2>
<p>Open the notice and check, in order: the model or product name, the model numbers or lot codes, and the dates and places it was sold. If all three fit, the recall applies to you. If the model matches but your date code is outside the range, it usually does not; when in doubt, call the number in the notice.</p>

<h2>4. Make it automatic</h2>
<p>Recalls are announced every week, long after most people have thrown away the box. Two things help:</p>
<ul>
<li><strong>Register the product</strong> with the manufacturer when you buy it. Makers of durable infant and toddler products, such as cribs, strollers and high chairs, are required to include a registration card so they can reach you.</li>
<li><strong>Let something watch for you.</strong> Recall Desk checks every new CPSC, FDA and USDA-FSIS recall against the things you own and emails you when one matches. It is free for up to ${FREE_ITEM_LIMIT} items. <a href="/#desk">Create a desk</a>.</li>
</ul>
${SOURCES}`,
  },
  {
    slug: "how-to-get-a-refund-for-a-recalled-product",
    title: "How to get a refund, repair or replacement for a recalled product",
    question: "How do I get a refund or replacement for a recalled product?",
    description:
      "What a recall entitles you to, whether you need a receipt, who to contact, and what to do if the company does not respond.",
    answer:
      "Stop using the product, open the official recall notice and follow the remedy it describes: usually a refund, a free repair or a replacement from the manufacturer. You normally contact the company named in the notice, not the store, and many recalls do not require a receipt.",
    body: `<h2>1. Stop using it</h2>
<p>A recall means the agency and the company have agreed the product carries a hazard. Stop using it even if yours seems fine, and keep it away from children. For food, do not eat it, and do not feed it to pets.</p>

<h2>2. Read the remedy in the notice</h2>
<p>Every notice says what the company is offering. For consumer products it is one of three things: a <strong>refund</strong>, a <strong>repair</strong> (often a free kit) or a <strong>replacement</strong>. For recalled food, the usual instruction is to throw it away or return it to the place of purchase for a refund.</p>

<h2>3. Check whether you need proof</h2>
<p>Many recalls do not ask for a receipt. Companies more often ask for something that proves you have the product:</p>
<ul>
<li>a photo of the product, its label or its serial number;</li>
<li>a photo showing the product has been disabled, for example with the power cord cut or “recalled” written on it;</li>
<li>the model number and date code typed into a form.</li>
</ul>
<p>If the notice asks you to destroy or disable the product, take the photo before you throw it out.</p>

<h2>4. Contact the company the notice names</h2>
<p>Use the phone number, email or web page in the notice. Most consumer product recalls are handled by the manufacturer or importer, not the retailer, unless the notice says to return it to the store. Keep a record of when you filed and any confirmation number.</p>

<h2>5. If you hear nothing</h2>
<ul>
<li>Contact the company again and quote the recall number from the notice.</li>
<li>For consumer products, tell the CPSC: its hotline is 800-638-2772, and you can file a report at SaferProducts.gov.</li>
<li>For medicine, report problems to FDA MedWatch at 1-800-FDA-1088.</li>
<li>For meat and poultry, the USDA Meat and Poultry Hotline is 1-888-674-6854.</li>
</ul>

<h2>Things worth knowing</h2>
<ul>
<li><strong>Most consumer product recalls have no end date.</strong> You can usually still claim years later, although a company that has closed may not be able to honor it.</li>
<li><strong>It is illegal to sell a recalled consumer product</strong> in the United States, including second-hand. Check before you sell or donate.</li>
<li><strong>If someone was hurt or became ill,</strong> get medical help first, then report it to the agency. That is separate from the recall remedy.</li>
</ul>

<h2>Let the claim write itself</h2>
<p>When a recall matches something on your Recall Desk, your desk shows the steps the company requires. On Plus, it drafts the claim email from the notice's own instructions for you to review and send. <a href="/pricing">See what is included</a>.</p>
${SOURCES}`,
  },
  {
    slug: "recall-classes-explained",
    title: "Recall classes explained: Class I, II and III, and public health alerts",
    shortTitle: "Recall classes explained: Class I, II, III and health alerts",
    question: "What do Class I, Class II and Class III recalls mean?",
    description:
      "What FDA and USDA recall classes mean, how serious each one is, and how a public health alert differs from a recall.",
    answer:
      "Class I is the most serious: there is a reasonable probability that the product will cause serious harm or death. Class II covers products that may cause temporary or reversible health problems, or where serious harm is unlikely. Class III covers products that break a rule but are not likely to harm anyone.",
    body: `<h2>FDA recall classes</h2>
<p>The FDA assigns every recall of food, medicine, medical devices and cosmetics to one of three classes according to how much harm the product could do.</p>
<ul>
<li><strong>Class I:</strong> a reasonable probability that using or being exposed to the product will cause serious health problems or death. Examples: food contaminated with Listeria, or an undeclared major allergen such as peanuts.</li>
<li><strong>Class II:</strong> the product may cause temporary or medically reversible health problems, or the chance of serious harm is remote. Examples: a medicine that is slightly under strength, or packaging that does not seal properly.</li>
<li><strong>Class III:</strong> using the product is not likely to cause health problems. Examples: a minor labeling error or an off color.</li>
</ul>
<p>On Recall Desk, FDA recall pages show the class at the start of the hazard line.</p>

<h2>USDA-FSIS recall classes</h2>
<p>The USDA's Food Safety and Inspection Service uses the same three levels for meat, poultry and egg products: Class I for a health hazard with a reasonable probability of serious harm or death, Class II for a remote probability of harm, and Class III where eating the product will not cause harm.</p>

<h2>What a public health alert is</h2>
<p>FSIS issues a public health alert instead of a recall when there is a health risk but a recall cannot be requested, most often because the product is no longer for sale and may only be left in people's refrigerators and freezers. The advice is the same: check what you have, and do not eat it.</p>

<h2>Consumer product recalls have no classes</h2>
<p>The CPSC does not publish a class for the recalls it announces. Each notice describes the hazard and the injuries reported, and the remedy is a refund, repair or replacement.</p>

<h2>Voluntary does not mean optional</h2>
<p>Most recalls are described as voluntary because the company carries them out itself, usually after talking to the agency. It does not mean the hazard is minor or that you can ignore it. Follow the notice whatever the class.</p>

<h2>What to do</h2>
<p>Whatever the class, the steps are the same: stop using or eating the product, check the lot or model against the notice, and follow the remedy. See <a href="/guides/how-to-get-a-refund-for-a-recalled-product">how to get a refund, repair or replacement</a>.</p>
${SOURCES}`,
  },
];

const GUIDES_DESCRIPTION =
  "How to check whether a product is recalled, how to claim a refund or replacement, and what recall classes mean.";

export function guidesIndexPage(site: SiteCtx): string {
  const body = `<p class="eyebrow">Guides</p>
<h1 class="page-title">Recall guides</h1>
<p class="lede">Short, practical answers to the questions a recall raises, written from the agencies' own published processes.</p>
<ul class="rows">${GUIDES.map(
    (g) => `<li style="grid-template-columns:minmax(0,1fr)"><a href="/guides/${g.slug}">${esc(g.title)}</a><span class="note">${esc(g.description)}</span></li>`,
  ).join("")}</ul>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/guides",
      title: brandedTitle("Recall Guides: check, claim and understand recalls", SITE_NAME),
      description: GUIDES_DESCRIPTION,
      indexable: site.indexable,
      structuredData: [
        {
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          name: "Recall guides",
          description: GUIDES_DESCRIPTION,
          url: `${site.origin}/guides`,
          mainEntity: {
            "@type": "ItemList",
            itemListElement: GUIDES.map((g, i) => ({
              "@type": "ListItem",
              position: i + 1,
              url: `${site.origin}/guides/${g.slug}`,
              name: g.title,
            })),
          },
        },
        breadcrumbs(site.origin, [{ name: "Guides", path: "/guides" }]),
      ],
    },
    body,
  );
}

export function guidePage(site: SiteCtx, guide: Guide): string {
  const path = `/guides/${guide.slug}`;
  const body = `<p class="eyebrow"><a href="/guides">Guides</a></p>
<h1 class="page-title page-title--long">${esc(guide.title)}</h1>
<p class="lede">${esc(guide.answer)}</p>
<div class="prose">
${guide.body}
<p class="note" style="margin-top:28px">This guide is general information, not legal or medical advice. Recall Desk is not affiliated with any government agency.</p>
</div>
<div class="actions"><a class="btn btn--orange" href="/recalls">Search recalls</a><a class="btn btn--outline" href="/#desk">Watch my purchases</a></div>`;
  return renderPage(
    {
      origin: site.origin,
      path,
      title: brandedTitle(guide.shortTitle ?? guide.title, SITE_NAME),
      description: guide.description,
      socialTitle: guide.title,
      indexable: site.indexable,
      ogType: "article",
      publishedTime: `${GUIDES_PUBLISHED}T00:00:00.000Z`,
      modifiedTime: `${GUIDES_REVIEWED}T00:00:00.000Z`,
      structuredData: [
        {
          "@context": "https://schema.org",
          "@type": "Article",
          headline: guide.title,
          description: guide.description,
          datePublished: GUIDES_PUBLISHED,
          dateModified: GUIDES_REVIEWED,
          inLanguage: "en-US",
          image: [`${site.origin}${SHARE_CARD.path}`],
          mainEntityOfPage: `${site.origin}${path}`,
          author: ORG(site.origin),
          publisher: ORG(site.origin),
        },
        breadcrumbs(site.origin, [
          { name: "Guides", path: "/guides" },
          { name: guide.shortTitle ?? guide.title, path },
        ]),
        {
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: [
            {
              "@type": "Question",
              name: guide.question,
              acceptedAnswer: { "@type": "Answer", text: guide.answer },
            },
          ],
        },
      ],
    },
    body,
  );
}
