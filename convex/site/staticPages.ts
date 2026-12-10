import { REQUESTS_PER_MINUTE } from "./limits";
import {
  FREE_ITEM_LIMIT,
  PLAN_FEATURES,
  PLUS_ITEM_LIMIT,
  PLUS_PRICE_USD,
} from "../plans";
import { esc, OWNER_NAME, OWNER_STATE, renderPage, REPO_URL, SITE_NAME, type PageMeta } from "./html";
import { breadcrumbs, ORG, webPage, type SiteCtx } from "./pages";
import { brandedTitle } from "./text";

/**
 * Pages whose content does not come from the corpus: pricing, how it works,
 * developer docs, legal, contact. Server-rendered for the same reason as the
 * recall pages — crawlers and agents read them without running scripts.
 */

const li = (items: string[]) => items.map((t) => `<li>${esc(t)}</li>`).join("");

/** Question + answer pairs render as a <dl> and as FAQPage structured data. */
type Faq = { q: string; a: string };

function faqBlock(faqs: Faq[]): string {
  return `<dl class="faq">${faqs.map((f) => `<dt>${esc(f.q)}</dt><dd>${esc(f.a)}</dd>`).join("")}</dl>`;
}

function faqData(faqs: Faq[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

const yearlyPerMonth = (PLUS_PRICE_USD.yearly / 12).toFixed(0);

export const PRICING_FAQ: Faq[] = [
  {
    q: "Is the recall board really free?",
    a: "Yes. Browsing and searching every recall needs no account and costs nothing. So does the API.",
  },
  {
    q: "What counts as an item?",
    a: `One thing you own that we watch: a stroller, a pressure cooker, a prescription. A free desk watches up to ${FREE_ITEM_LIMIT}. Plus watches up to ${PLUS_ITEM_LIMIT.toLocaleString("en-US")}.`,
  },
  {
    q: "Can I cancel?",
    a: "Any time, from your desk. Plus stays active until the end of the period you paid for, and you are not charged again.",
  },
  {
    q: "What happens to my items if I cancel?",
    a: `They stay on your desk and we keep watching them. You can add new items again once you are under the free limit of ${FREE_ITEM_LIMIT}.`,
  },
  {
    q: "Do you offer refunds?",
    a: "Yes. If Plus is not for you, contact us within 14 days of a charge and we will refund it.",
  },
  {
    q: "How do I pay?",
    a: "By card through Stripe. Recall Desk never sees or stores your card number.",
  },
];

/** `plusOpen` is false until Stripe is configured on the deployment: the
 * page then says so, rather than offering a button that cannot check out. */
export function pricingPage(site: SiteCtx, options: { plusOpen: boolean }): string {
  const plusCta = options.plusOpen
    ? `<a class="btn btn--orange" href="/?upgrade=yearly#desk">Get Plus for $${PLUS_PRICE_USD.yearly} a year</a>
<p class="note" style="margin-top:10px;text-align:center"><a href="/?upgrade=monthly#desk">Or pay $${PLUS_PRICE_USD.monthly} monthly</a></p>`
    : `<a class="btn btn--orange" href="/#desk">Start free today</a>
<p class="note" style="margin-top:10px;text-align:center">Plus opens for sign-ups shortly. Your free desk upgrades in place.</p>`;
  const body = `<p class="eyebrow">Pricing</p>
<h1 class="page-title">Free to watch. <br>Plus does the paperwork.</h1>
<p class="lede">The recall board is free for everyone. A free desk watches ${FREE_ITEM_LIMIT} things you own. Plus watches everything and drafts the claim when one is recalled.</p>
<div class="plans">
<section class="plan" aria-labelledby="plan-free">
<h2 id="plan-free">Free</h2>
<p class="price">$0</p>
<p class="note">No card needed.</p>
<ul>${li(PLAN_FEATURES.free)}</ul>
<a class="btn btn--outline" href="/#desk">Start free</a>
</section>
<section class="plan plan--featured" aria-labelledby="plan-plus">
<h2 id="plan-plus">Plus</h2>
<p class="price">$${PLUS_PRICE_USD.monthly}<small>a month</small></p>
<p class="note">Or $${PLUS_PRICE_USD.yearly} a year, which works out to $${yearlyPerMonth} a month.</p>
<ul>${li(PLAN_FEATURES.plus)}</ul>
${plusCta}
</section>
<section class="plan" aria-labelledby="plan-business">
<h2 id="plan-business">Business</h2>
<p class="price">Let's talk</p>
<p class="note">Priced to fit what you need.</p>
<ul>${li(PLAN_FEATURES.business)}</ul>
<a class="btn btn--outline" href="/contact?topic=business">Contact us</a>
</section>
</div>
<section class="section" aria-labelledby="pricing-faq"><h2 id="pricing-faq">Questions about pricing</h2>${faqBlock(PRICING_FAQ)}</section>`;
  const meta: PageMeta = {
    origin: site.origin,
    path: "/pricing",
    title: brandedTitle(`Pricing: free recall alerts, Plus for $${PLUS_PRICE_USD.monthly} a month`, SITE_NAME),
    description: `Recall Desk is free for up to ${FREE_ITEM_LIMIT} items. Plus is $${PLUS_PRICE_USD.monthly} a month or $${PLUS_PRICE_USD.yearly} a year: watch up to ${PLUS_ITEM_LIMIT.toLocaleString("en-US")} things you own and get the recall claim drafted for you.`,
    indexable: site.indexable,
    nav: "pricing",
    structuredData: [
      breadcrumbs(site.origin, [{ name: "Pricing", path: "/pricing" }]),
      {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: SITE_NAME,
        applicationCategory: "LifestyleApplication",
        operatingSystem: "Web",
        url: site.origin,
        description:
          "Recall alerts for the things you own. Add receipts, get an email when a U.S. federal recall matches, and get the claim drafted.",
        offers: [
          { "@type": "Offer", name: "Free", price: "0", priceCurrency: "USD" },
          {
            "@type": "Offer",
            name: "Plus (monthly)",
            price: String(PLUS_PRICE_USD.monthly),
            priceCurrency: "USD",
          },
          {
            "@type": "Offer",
            name: "Plus (yearly)",
            price: String(PLUS_PRICE_USD.yearly),
            priceCurrency: "USD",
          },
        ],
      },
      faqData(PRICING_FAQ),
    ],
  };
  return renderPage(meta, body);
}

export const ABOUT_FAQ: Faq[] = [
  {
    q: "What is Recall Desk?",
    a: "Recall Desk watches U.S. federal recall feeds and compares every new recall with the things you own. When one matches, it emails you, shows you the remedy steps, and can draft the claim.",
  },
  {
    q: "Where does the recall data come from?",
    a: "Directly from three federal agencies: the Consumer Product Safety Commission (CPSC), the Food and Drug Administration (FDA) and the USDA Food Safety and Inspection Service (FSIS). Nothing on the site is invented or summarized by AI; each page shows the agency's own notice text and links to it.",
  },
  {
    q: "How often is it updated?",
    a: "The CPSC feed is checked every 2 hours, USDA-FSIS every 6 hours and the FDA every 12 hours. The FDA publishes its enforcement reports weekly.",
  },
  {
    q: "How does Recall Desk know what I own?",
    a: "You tell it. Take a photo of a receipt, a prescription label or the product itself, paste the text of an order confirmation, type an item in, or forward receipt emails to your private desk address.",
  },
  {
    q: "What happens when something I own is recalled?",
    a: "You get an email the day the match is found. Your desk shows the hazard, the remedy the company is offering and the steps to claim it, with links to the official notice and the manufacturer's remedy page.",
  },
  {
    q: "Does Recall Desk file the claim for me?",
    a: "On Plus, it drafts the claim email from the recall's own instructions and your purchase details. You review it and send it from your own email, so the company replies to you directly. Nothing is ever sent without you.",
  },
  {
    q: "What happens to my receipts?",
    a: "They are used only to work out what you own and to match it against recalls. Photos are deleted as soon as they are read. For pharmacy receipts only the drug, strength, manufacturer and drug code are kept, never patient or prescriber details. Nothing is sold or shared for advertising.",
  },
  {
    q: "Does it cover vehicle recalls?",
    a: "Not yet. For cars, trucks and car seats, use the VIN lookup at nhtsa.gov/recalls.",
  },
  {
    q: "Is Recall Desk a government site?",
    a: "No. It is an independent service and is not affiliated with or endorsed by the CPSC, FDA or USDA. Always confirm details on the official notice.",
  },
  {
    q: "How much does it cost?",
    a: `The recall board is free. A free desk watches up to ${FREE_ITEM_LIMIT} items. Plus is $${PLUS_PRICE_USD.monthly} a month or $${PLUS_PRICE_USD.yearly} a year and watches up to ${PLUS_ITEM_LIMIT.toLocaleString("en-US")} items with claim drafting.`,
  },
];

const ABOUT_DESCRIPTION =
  "Recall Desk checks every new CPSC, FDA and USDA-FSIS recall against the things you own, emails you when one matches, and helps you claim the remedy.";

export function aboutPage(site: SiteCtx, stats: { recallsTracked: number }): string {
  const body = `<p class="eyebrow">How it works</p>
<h1 class="page-title">You bought it. <br>We watch it.</h1>
<p class="lede">Most people never hear about the recall. The notice goes out, the company waits for claims, and the thing stays in the kitchen. Recall Desk closes that gap: tell it what you own once, and it checks every new federal recall against your list.</p>
<div class="prose">
<h2>From receipt to resolution</h2>
<ol>
<li><strong>Add what you own.</strong> A photo of a receipt, pasted order text, a typed-in item, or receipt emails forwarded to your private desk address.</li>
<li><strong>We watch for a match.</strong> Every new recall from the CPSC, FDA and USDA-FSIS is compared with your items by brand, model, UPC and drug code. You get an email the day one matches.</li>
<li><strong>You get your remedy.</strong> Your desk shows the steps the company requires. On Plus, the claim email is drafted for you to review and send.</li>
</ol>
<h2>The public recall board</h2>
<p>You do not need an account to use the board. It holds ${stats.recallsTracked.toLocaleString("en-US")} official notices and is searchable by product, brand or model. <a href="/recalls">Browse the latest recalls</a>.</p>
<h2>What it is built on</h2>
<p>Recall Desk is an independent project, built and run by one person. It is owned by ${OWNER_NAME}, a company in ${OWNER_STATE}. The source code is public on <a href="${REPO_URL}" rel="noopener">GitHub</a>, including the build log.</p>
</div>
<section class="section" aria-labelledby="about-faq"><h2 id="about-faq">Common questions</h2>${faqBlock(ABOUT_FAQ)}</section>
<div class="actions"><a class="btn btn--orange" href="/#desk">Create my desk</a><a class="btn btn--outline" href="/pricing">See pricing</a></div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/about",
      title: brandedTitle("How Recall Desk works: recall alerts for what you own", SITE_NAME),
      description: ABOUT_DESCRIPTION,
      indexable: site.indexable,
      nav: "about",
      structuredData: [
        { ...webPage(site.origin, { path: "/about", name: "How Recall Desk works", description: ABOUT_DESCRIPTION }), "@type": "AboutPage" },
        faqData(ABOUT_FAQ),
        breadcrumbs(site.origin, [{ name: "How it works", path: "/about" }]),
      ],
    },
    body,
  );
}

const DEVELOPERS_DESCRIPTION =
  "Free JSON API, markdown pages and a remote MCP server for U.S. recalls from the CPSC, FDA and USDA-FSIS. No key needed.";

export function developersPage(site: SiteCtx): string {
  const o = esc(site.origin);
  const body = `<p class="eyebrow">For developers and agents</p>
<h1 class="page-title">Recall data your agent can read.</h1>
<p class="lede">Every recall on Recall Desk is available as JSON, as markdown and through an MCP server. No key, no sign-up. The data is official U.S. government recall information.</p>
<div class="prose">
<h2>MCP server</h2>
<p>A remote Model Context Protocol server over streamable HTTP, with no authentication:</p>
<pre class="code">${o}/mcp</pre>
<p>Tools: <code>search_recalls</code>, <code>get_recall</code> and <code>latest_recalls</code>. To add it to Claude Code:</p>
<pre class="code">claude mcp add --transport http recall-desk ${o}/mcp</pre>
<p>In Claude, ChatGPT or any client that accepts a remote MCP URL, add a custom connector with the address above.</p>

<h2>JSON API</h2>
<p>Read-only, CORS-enabled, no key.</p>
<h3>List or search recalls</h3>
<pre class="code">GET ${o}/api/v1/recalls?q=stroller&amp;source=cpsc&amp;limit=20</pre>
<p>Parameters: <code>q</code> (search product, brand or model), <code>source</code> (<code>cpsc</code>, <code>fda</code> or <code>fsis</code>), <code>status</code> (<code>active</code>, <code>expanded</code> or <code>closed</code>, with <code>q</code> only), <code>limit</code> (1 to 50) and <code>cursor</code> (from <code>next_cursor</code>, when not searching).</p>
<h3>One recall</h3>
<pre class="code">GET ${o}/api/v1/recalls/{id}</pre>
<p>The <code>id</code> is the last part of the recall's page address. The full schema is in the <a href="/openapi.json">OpenAPI description</a>.</p>

<h3>Example response</h3>
<pre class="code">{
  "data": [
    {
      "id": "acme-recalls-example-strollers-cpsc-10949",
      "url": "${o}/recalls/acme-recalls-example-strollers-cpsc-10949",
      "title": "Acme Recalls Example Strollers Due to Fall Hazard",
      "agency": "CPSC",
      "recall_number": "26-701",
      "source_record_id": "10949",
      "status": "active",
      "published_at": "2026-11-03",
      "hazard": "The stroller can collapse, posing a fall hazard.",
      "remedy_options": ["Refund"],
      "remedy_url": "https://example.com/recall",
      "official_url": "https://www.cpsc.gov/Recalls/..."
    }
  ],
  "next_cursor": null
}</pre>
<p>The example is illustrative; real records carry more fields, listed in the OpenAPI description.</p>

<h2 id="authentication">Authentication</h2>
<p>None. Every endpoint is public and read-only, so there is no key to create, no token to refresh and nothing to scope. Requests from browsers are allowed from any origin.</p>

<h2 id="permissions">Permissions and scope</h2>
<p>An agent or program that uses the API or the MCP server can do exactly one kind of thing: read public recall notices.</p>
<ul>
<li><strong>Read only.</strong> The API accepts <code>GET</code> and nothing else. The three MCP tools are declared read-only (<code>readOnlyHint: true</code>, <code>destructiveHint: false</code>), so a client can run them without asking each time.</li>
<li><strong>Public data only.</strong> Every record is a notice a U.S. federal agency has already published. Nothing here reads or changes a person's Recall Desk account, their items, or their receipts.</li>
<li><strong>No write, payment or account actions.</strong> There is no endpoint or tool that creates, edits, deletes, buys or sends anything. Signing up and watching items happens only on the website, by a person.</li>
</ul>

<h2 id="rate-limits">Rate limits</h2>
<p>Each caller may send ${REQUESTS_PER_MINUTE} requests a minute to the API, and the same again to the MCP server. The allowance refills steadily, two requests a second, so a short burst is fine. Reading every recall through the list endpoint takes about 60 requests.</p>
<p>Every response says where you stand, so a program can slow itself down before it is refused:</p>
<pre class="code">RateLimit-Policy: "default";q=${REQUESTS_PER_MINUTE};w=60
RateLimit: "default";a=117;w=2
RateLimit-Limit: ${REQUESTS_PER_MINUTE}
RateLimit-Remaining: 117
RateLimit-Reset: 2</pre>
<p><code>RateLimit-Policy</code> and <code>RateLimit</code> follow the IETF's <a href="https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/" rel="noopener">RateLimit header fields</a> draft: <code>q</code> is the limit, <code>a</code> is how many requests are left and <code>w</code> is a number of seconds. The three shorter headers say the same thing for clients that read the older names. The last number is the seconds until your allowance is full again.</p>
<p>A request over the limit gets <code>429 Too Many Requests</code> with a <code>Retry-After</code> header (seconds) and the error code <code>rate_limited</code>. Wait that long and send it again. Send requests a few at a time: dozens at the same instant can be refused before the allowance is spent. The pages on this site, the feeds and the sitemaps are not limited.</p>

<h2 id="errors">Errors</h2>
<p>Errors are JSON in the <a href="https://www.rfc-editor.org/rfc/rfc9457" rel="noopener">RFC 9457</a> problem format, with a stable <code>code</code> to branch on and a <code>resolution</code> that says what to change:</p>
<pre class="code">HTTP/1.1 404 Not Found
Content-Type: application/problem+json

{
  "type": "${o}/developers#errors",
  "title": "Recall not found",
  "status": 404,
  "detail": "No recall has that id.",
  "code": "recall_not_found",
  "resolution": "Find the id with ${o}/api/v1/recalls?q=&lt;product&gt;: it is the \"id\" field of each result.",
  "documentation_url": "${o}/developers"
}</pre>
<p>Codes: <code>invalid_source</code>, <code>query_too_short</code> and <code>invalid_cursor</code> (400); <code>recall_not_found</code> and <code>not_found</code> (404); <code>rate_limited</code> (429, see <a href="#rate-limits">rate limits</a>).</p>

<h2 id="versioning">Versioning and deprecation</h2>
<p>The version is in the path: <code>/api/v1</code>. Fields may be added to version 1; none will be removed or change meaning. If version 1 is ever retired, its responses will carry <code>Deprecation</code> and <code>Sunset</code> headers for at least 90 days first, and the date will be posted on this page. The MCP tools follow the same rule.</p>

<h2>Markdown</h2>
<p>Add <code>.md</code> to any recall page address, or send <code>Accept: text/markdown</code>, to get the same recall as markdown. The home page answers <code>Accept: text/markdown</code> too, and so does a 404.</p>

<h2>Feeds and discovery</h2>
<ul>
<li><a href="/llms.txt">llms.txt</a>: what the site is and where the machine-readable parts are.</li>
<li><a href="/feed.xml">Atom feed</a> of the newest recalls; add <code>?source=cpsc</code>, <code>fda</code> or <code>fsis</code> for one agency.</li>
<li><a href="/sitemap.xml">Sitemap</a> of every recall page.</li>
</ul>

<h2>Fair use</h2>
<p>The underlying recall data is published by U.S. federal agencies and is in the public domain. If you show it to people, please link to the Recall Desk page or the official notice so they can check the details. Keep requests reasonable; if you need bulk access, <a href="/contact?topic=api">get in touch</a>.</p>
</div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/developers",
      title: brandedTitle("Recall API and MCP Server for U.S. Recalls", SITE_NAME),
      description: DEVELOPERS_DESCRIPTION,
      indexable: site.indexable,
      nav: "developers",
      alternates: [{ type: "application/json", href: `${site.origin}/openapi.json`, title: "OpenAPI" }],
      structuredData: [
        {
          "@context": "https://schema.org",
          "@type": "WebAPI",
          name: "Recall Desk API",
          description: DEVELOPERS_DESCRIPTION,
          url: `${site.origin}/developers`,
          documentation: `${site.origin}/developers`,
          termsOfService: `${site.origin}/terms`,
          provider: ORG(site.origin),
        },
        {
          "@context": "https://schema.org",
          "@type": "Dataset",
          name: "U.S. product, food and drug recalls (CPSC, FDA, USDA-FSIS)",
          description:
            "Recall notices and public health alerts published by the U.S. Consumer Product Safety Commission, the Food and Drug Administration and the USDA Food Safety and Inspection Service, in one schema: hazard, affected product, remedy, units, status and a link to the official notice. The source notices are U.S. government works. Checked for new notices every 2 to 12 hours.",
          url: `${site.origin}/developers`,
          keywords: ["product recalls", "food recalls", "drug recalls", "CPSC", "FDA", "USDA FSIS", "consumer product safety"],
          isAccessibleForFree: true,
          // The same statement as the "Fair use" paragraph above, in the form
          // Google's dataset check reads. The address is the federal data
          // catalog's identifier for U.S. government works
          // (resources.data.gov/open-licenses) and is written with http there:
          // it names a status, it is not a link to keep tidy.
          license: {
            "@type": "CreativeWork",
            name: "U.S. Public Domain (the recall notices are works of the U.S. government)",
            url: "http://www.usa.gov/publicdomain/label/1.0/",
          },
          creator: ORG(site.origin),
          spatialCoverage: { "@type": "Place", name: "United States" },
          distribution: [
            { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: `${site.origin}/api/v1/recalls` },
            { "@type": "DataDownload", encodingFormat: "application/atom+xml", contentUrl: `${site.origin}/feed.xml` },
          ],
        },
        breadcrumbs(site.origin, [{ name: "Developers", path: "/developers" }]),
      ],
    },
    body,
  );
}

const MCP_DESCRIPTION =
  "A free remote MCP server for official U.S. product, food and drug recalls. Tools: search_recalls, get_recall, latest_recalls. Streamable HTTP, no key.";

/** What a person (or a crawler) sees at the MCP address in a browser. */
export function mcpPage(site: SiteCtx): string {
  const o = esc(site.origin);
  const body = `<p class="eyebrow"><a href="/developers">For developers and agents</a> / MCP</p>
<h1 class="page-title">Recall Desk MCP server</h1>
<p class="lede">This address is a Model Context Protocol server. Connect an AI assistant to it and it can look up official U.S. recalls from the CPSC, FDA and USDA-FSIS. It is free and needs no key.</p>
<div class="prose">
<h2>Connect</h2>
<pre class="code">${o}/mcp</pre>
<p>Transport: streamable HTTP. Authentication: none. Each caller may send ${REQUESTS_PER_MINUTE} requests a minute; a request over that gets <code>429</code> with a <code>Retry-After</code> header. In Claude Code:</p>
<pre class="code">claude mcp add --transport http recall-desk ${o}/mcp</pre>
<p>In Claude, ChatGPT or any client that accepts a remote MCP server, add a custom connector with the address above.</p>
<h2>Tools</h2>
<ul>
<li><code>search_recalls</code>: search by product, brand or model. Optional <code>agency</code> (<code>cpsc</code>, <code>fda</code>, <code>fsis</code>), <code>status</code> and <code>limit</code>.</li>
<li><code>get_recall</code>: the full record for one recall, by its id or its Recall Desk page address: hazard, affected product, remedy steps, who to contact, official notice.</li>
<li><code>latest_recalls</code>: the newest notices, optionally for one agency.</li>
</ul>
<h2>When to use it</h2>
<p>When someone asks whether something they own has been recalled, what to do about a recall, or what was recalled recently in the United States. It does not cover vehicle recalls, and no result is not proof that a product is safe.</p>
<p>The same data is available as a <a href="/developers">JSON API</a> and as markdown. See <a href="/llms.txt">llms.txt</a>.</p>
</div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/mcp",
      title: brandedTitle("Recall Desk MCP Server: U.S. Recalls for AI Assistants", SITE_NAME),
      description: MCP_DESCRIPTION,
      indexable: site.indexable,
      nav: "developers",
      structuredData: [
        webPage(site.origin, { path: "/mcp", name: "Recall Desk MCP server", description: MCP_DESCRIPTION }),
        breadcrumbs(site.origin, [
          { name: "Developers", path: "/developers" },
          { name: "MCP server", path: "/mcp" },
        ]),
      ],
    },
    body,
  );
}

/** The refund policy has not changed since launch. */
const UPDATED = "December 8, 2026";
/** A day later the privacy policy gained the sentence about request counts,
 * and both it and the terms gained the company that owns Recall Desk; the
 * terms also gained their governing law. */
const PRIVACY_UPDATED = "December 9, 2026";
const TERMS_UPDATED = "December 9, 2026";

const TERMS_DESCRIPTION =
  "The terms that cover your use of Recall Desk, including plans, billing, refunds and the limits of recall matching.";
const PRIVACY_DESCRIPTION =
  "What Recall Desk collects, how receipts are handled, which providers process data, and how to delete your account. No ads, no tracking, no data sales.";
const REFUNDS_DESCRIPTION =
  "Cancel Recall Desk Plus any time from your desk. Refunds are available within 14 days of a charge.";
const CONTACT_DESCRIPTION =
  "Contact Recall Desk about your account, billing, business plans, privacy requests or a recall page that looks wrong.";

export function termsPage(site: SiteCtx): string {
  const body = `<p class="eyebrow">Terms of service · Updated ${TERMS_UPDATED}</p>
<h1 class="page-title">Terms of service</h1>
<div class="prose">
<p>These terms cover your use of Recall Desk at recalldesk.store. Recall Desk is a product of ${OWNER_NAME}, a company in ${OWNER_STATE}, United States. In these terms, “we”, “us” and “Recall Desk” mean ${OWNER_NAME}. By using the site or creating a desk, you agree to them.</p>

<h2>What Recall Desk does</h2>
<p>Recall Desk collects recall notices published by U.S. federal agencies (the CPSC, the FDA and USDA-FSIS), shows them on a public board, and compares them with the items you add to your desk. When a recall appears to match something you own, it emails you and shows you the remedy information from the notice.</p>

<h2>What it does not do</h2>
<ul>
<li>Recall Desk is not a government service and is not affiliated with or endorsed by any agency.</li>
<li>It is not a substitute for official recall notices. Matching depends on the information you provide and on the agencies' data, and it can miss a recall or flag one that does not apply to you. Always confirm on the official notice.</li>
<li>It does not cover every kind of recall. Vehicle recalls, for example, are not included.</li>
<li>It does not give legal, medical or safety advice.</li>
</ul>

<h2>Your account</h2>
<p>You sign in with an email address and a one-time code. You are responsible for the email account you use. You must be at least 18, or have a parent or guardian's permission.</p>

<h2>What you add</h2>
<p>You keep ownership of the receipts and item details you add. You give Recall Desk permission to process them to provide the service, as described in the <a href="/privacy">privacy policy</a>. Do not add information about other people's purchases without their permission.</p>

<h2>Drafted claims</h2>
<p>Claim emails are drafted by software from the recall notice and your item details. They can contain mistakes. You are responsible for reviewing a draft and for anything you send. Recall Desk does not guarantee that a company will accept a claim or provide a remedy.</p>

<h2>Plans and billing</h2>
<ul>
<li>A free desk and the public board cost nothing.</li>
<li>Plus is a subscription billed in advance, monthly or yearly, through Stripe. It renews automatically until you cancel.</li>
<li>You can cancel at any time from your desk. Plus stays active until the end of the period you paid for.</li>
<li>If Plus is not for you, contact us within 14 days of a charge and we will refund that charge. See <a href="/refunds">refunds</a>.</li>
<li>Prices can change. We will tell you by email before a new price applies to your subscription.</li>
</ul>

<h2>Acceptable use</h2>
<p>Do not misuse the service: no attempts to break or overload it, no accessing other people's desks, no sending spam or unlawful content through it. The public API and MCP server are free for reasonable use; we may limit or block use that degrades the service for others.</p>

<h2>Availability and changes</h2>
<p>We work to keep Recall Desk running and accurate, but it is provided as is, without warranties of any kind. We may change or discontinue features. If we discontinue a paid plan, we will refund the unused part of what you paid.</p>

<h2>Liability</h2>
<p>To the extent the law allows, Recall Desk is not liable for indirect or consequential losses, or for losses arising from a recall that was missed, delayed or matched incorrectly. Our total liability for any claim is limited to the amount you paid us in the 12 months before it arose.</p>

<h2>Ending your account</h2>
<p>You can stop using Recall Desk at any time and ask us to delete your account. We may suspend or close accounts that break these terms.</p>

<h2>Changes to these terms</h2>
<p>If we make a material change, we will post it here and email account holders before it takes effect.</p>

<h2>Governing law</h2>
<p>These terms are governed by the laws of the State of ${OWNER_STATE}, United States, without regard to its conflict-of-law rules. Disputes will be heard in the state or federal courts located in ${OWNER_STATE}, unless the consumer-protection law where you live gives you the right to bring a claim there.</p>

<h2>Contact</h2>
<p>Questions about these terms: <a href="/contact">contact us</a>. Recall Desk is operated by ${OWNER_NAME}, ${OWNER_STATE}, United States.</p>
</div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/terms",
      title: `Terms of Service | ${SITE_NAME}`,
      description: TERMS_DESCRIPTION,
      indexable: site.indexable,
      structuredData: [
        webPage(site.origin, { path: "/terms", name: "Terms of Service", description: TERMS_DESCRIPTION }),
        breadcrumbs(site.origin, [{ name: "Terms of Service", path: "/terms" }]),
      ],
    },
    body,
  );
}

export function privacyPage(site: SiteCtx): string {
  const body = `<p class="eyebrow">Privacy policy · Updated ${PRIVACY_UPDATED}</p>
<h1 class="page-title">Your receipts stay yours.</h1>
<div class="prose">
<p>This policy explains what Recall Desk collects, why, and who handles it. The short version: we use what you give us to match your purchases against recalls, and for nothing else. We do not sell data and we do not run ads or tracking.</p>

<h2>The public board</h2>
<p>Browsing and searching recalls needs no account. We do not use analytics or advertising cookies. Our hosting provider keeps standard request logs (such as IP address and browser type) for security and reliability. To stop one caller from overloading the free API and MCP server, we count requests against a scrambled form of the caller's network address. The address itself is not stored, and the counts are deleted every day.</p>

<h2>What we collect when you create a desk</h2>
<ul>
<li><strong>Your email address.</strong> Used to sign you in and to send recall alerts.</li>
<li><strong>The items you add.</strong> Product name, brand, model, UPC, drug code (NDC), lot number, purchase date and retailer, where those are present.</li>
<li><strong>Receipts.</strong> Photos are read to extract the items and are then deleted. Pasted text is read and not kept. Emails you forward to your desk address are kept by our email provider so that replies and attachments can be processed.</li>
<li><strong>Pharmacy receipts and prescription labels.</strong> We keep only the drug, strength, manufacturer and drug code. Patient and prescriber details are not stored.</li>
<li><strong>Matches and claims.</strong> Which recalls matched your items, the claim drafts you create, and the status you record for them.</li>
<li><strong>Billing.</strong> If you subscribe, Stripe processes the payment. We receive your subscription status, not your card number.</li>
</ul>

<h2>How we use it</h2>
<ul>
<li>To match your items against recall notices and email you when one matches.</li>
<li>To show remedy steps and draft claim emails at your request.</li>
<li>To operate, secure and improve the service, and to contact you about your account.</li>
</ul>

<h2>Who handles your data</h2>
<p>We use a small number of service providers, each only for the purpose listed:</p>
<ul>
<li><strong>Convex</strong>: hosting and database.</li>
<li><strong>AgentMail</strong>: sending sign-in codes and alerts, and receiving forwarded receipts.</li>
<li><strong>OpenAI</strong>: reading receipts, judging whether a recall matches an item, and drafting claim emails. Receipt content and item details are sent to OpenAI's API for this. OpenAI states that it does not use API data to train its models by default.</li>
<li><strong>Firecrawl</strong>: reading public recall and manufacturer pages. No personal data is sent.</li>
<li><strong>Stripe</strong>: payments.</li>
</ul>
<p>We do not sell personal information or share it for advertising.</p>

<h2>In your browser</h2>
<p>Recall Desk stores a sign-in token in your browser's local storage so you stay signed in. It does not set advertising or analytics cookies. Stripe sets its own cookies on its checkout pages.</p>

<h2>Keeping and deleting</h2>
<p>We keep your desk data while your account is open. You can remove items and dismiss matches at any time. To delete your account and everything on it, <a href="/contact?topic=privacy">contact us</a> from the email address on the account and we will do it within 30 days.</p>

<h2>Your choices</h2>
<p>You can ask for a copy of your data, ask us to correct it, or ask us to delete it. Depending on where you live, you may have further rights under local law; we will honor them.</p>

<h2>Children</h2>
<p>Recall Desk is not directed to children under 13 and we do not knowingly collect their information.</p>

<h2>Changes</h2>
<p>If this policy changes in a way that matters, we will post it here and email account holders.</p>

<h2>Contact</h2>
<p>Privacy questions and requests: <a href="/contact?topic=privacy">contact us</a>. Recall Desk is operated by ${OWNER_NAME}, a company in ${OWNER_STATE}, United States, which is responsible for the information described in this policy.</p>
</div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/privacy",
      title: `Privacy Policy | ${SITE_NAME}`,
      description: PRIVACY_DESCRIPTION,
      indexable: site.indexable,
      structuredData: [
        webPage(site.origin, { path: "/privacy", name: "Privacy Policy", description: PRIVACY_DESCRIPTION }),
        breadcrumbs(site.origin, [{ name: "Privacy Policy", path: "/privacy" }]),
      ],
    },
    body,
  );
}

export function refundsPage(site: SiteCtx): string {
  const body = `<p class="eyebrow">Refund and cancellation policy · Updated ${UPDATED}</p>
<h1 class="page-title">Refunds and cancellation</h1>
<div class="prose">
<h2>Cancelling</h2>
<p>You can cancel Plus at any time from your desk, under “Manage billing”. Your plan stays active until the end of the period you have paid for, and you are not charged again.</p>
<h2>Refunds</h2>
<p>If Plus is not for you, <a href="/contact?topic=billing">contact us</a> within 14 days of a charge and we will refund that charge in full to the original payment method. Refunds usually reach your account within 5 to 10 business days, depending on your bank.</p>
<h2>After a refund or cancellation</h2>
<p>Your desk returns to the free plan. The items already on it stay, and we keep watching them.</p>
<h2>Billing questions</h2>
<p>If you see a charge you do not recognize, <a href="/contact?topic=billing">contact us</a> before disputing it with your bank; we can usually sort it out the same day.</p>
</div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/refunds",
      title: `Refund and Cancellation Policy | ${SITE_NAME}`,
      description: REFUNDS_DESCRIPTION,
      indexable: site.indexable,
      structuredData: [
        webPage(site.origin, { path: "/refunds", name: "Refund and Cancellation Policy", description: REFUNDS_DESCRIPTION }),
        breadcrumbs(site.origin, [{ name: "Refunds", path: "/refunds" }]),
      ],
    },
    body,
  );
}

const TOPICS: Record<string, string> = {
  general: "General question",
  billing: "Billing or refund",
  business: "Business plan",
  privacy: "Privacy or account deletion",
  api: "API or data access",
  correction: "A recall page looks wrong",
};

export function contactPage(
  site: SiteCtx,
  state: { topic?: string; sent?: boolean; error?: string; email?: string; message?: string },
): string {
  const topic = state.topic !== undefined && state.topic in TOPICS ? state.topic : "general";
  const form = `<form method="post" action="/contact">
<div class="field"><label for="topic">What is this about?</label>
<select id="topic" name="topic" style="min-height:48px;padding:10px 14px;border:1px solid #a7aaa0;border-radius:5px;background:#fff;font:inherit">
${Object.entries(TOPICS)
  .map(([key, label]) => `<option value="${key}"${key === topic ? " selected" : ""}>${esc(label)}</option>`)
  .join("")}
</select></div>
<div class="field"><label for="email">Your email</label><input id="email" name="email" type="email" required autocomplete="email" maxlength="200" value="${esc(state.email ?? "")}"></div>
<div class="field"><label for="message">Message</label><textarea id="message" name="message" required minlength="10" maxlength="4000">${esc(state.message ?? "")}</textarea></div>
<div class="hp" aria-hidden="true"><label for="website">Leave this empty</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="actions"><button class="btn btn--orange" type="submit">Send message</button></div>
</form>`;
  const body = state.sent
    ? `<p class="eyebrow">Contact</p>
<h1 class="page-title">Message sent.</h1>
<p class="lede">Thanks. We read everything and reply by email, usually within two business days.</p>
<div class="actions"><a class="btn btn--orange" href="/recalls">Latest recalls</a><a class="btn btn--outline" href="/">Home</a></div>`
    : `<p class="eyebrow">Contact</p>
<h1 class="page-title">Get in touch.</h1>
<p class="lede">Questions, billing, a recall page that looks wrong, or a business that needs to watch more than a household does. We reply by email, usually within two business days.</p>
${state.error ? `<p class="lede hazard" role="alert">${esc(state.error)}</p>` : ""}
${form}
<p class="note" style="margin-top:22px">For a product safety emergency, follow the official notice and contact the company directly. To report an unsafe product, use <a href="https://www.saferproducts.gov" rel="noopener">SaferProducts.gov</a>.</p>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/contact",
      title: `Contact | ${SITE_NAME}`,
      description: CONTACT_DESCRIPTION,
      indexable: site.indexable && !state.sent && !state.error,
      // A form has nothing to say as markdown.
      markdown: false,
      structuredData: [
        { ...webPage(site.origin, { path: "/contact", name: "Contact Recall Desk", description: CONTACT_DESCRIPTION }), "@type": "ContactPage" },
        breadcrumbs(site.origin, [{ name: "Contact", path: "/contact" }]),
      ],
    },
    body,
  );
}
