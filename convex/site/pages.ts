import type { Doc } from "../_generated/dataModel";
import { FREE_ITEM_LIMIT } from "../plans";
import { esc, LOGO, OWNER_NAME, paragraphs, renderPage, safeUrl, SHARE_CARD, SITE_NAME, type PageMeta } from "./html";
import {
  brandedTitle,
  displayTitle,
  fitSentences,
  fitWords,
  hazardShort,
  isoDate,
  LIVE_SOURCES,
  longDate,
  mdBlock,
  mdInline,
  monthKey,
  monthLabel,
  monthRange,
  noticeKind,
  publicNumber,
  seoDescription,
  seoTitle,
  SOURCE_LABEL,
  SOURCE_NAME,
  SOURCE_SCOPE,
  statusLabel,
  truncate,
  unitsLabel,
  type Source,
} from "./text";

/**
 * Recall pages, hubs, archives and search results: everything rendered from
 * the corpus. Pure functions from data to strings. All recall text comes
 * from official notices and is escaped on the way out.
 */

type Recall = Doc<"recalls">;
type PageRow = Doc<"recallPages">;
export type Listed = { slug: string; recall: Recall };

/** Where this request is being served and whether crawlers may index it. */
export type SiteCtx = { origin: string; indexable: boolean };

const AGENCY_URL: Record<Source, string> = {
  cpsc: "https://www.cpsc.gov/Recalls",
  fda: "https://www.fda.gov/safety/recalls-market-withdrawals-safety-alerts",
  fsis: "https://www.fsis.usda.gov/recalls",
  nhtsa: "https://www.nhtsa.gov/recalls",
};

export const ORG = (origin: string) => ({
  "@type": "Organization",
  name: SITE_NAME,
  // Recall Desk is a product name; the company behind it is the legal name.
  legalName: OWNER_NAME,
  // The state is all that is published. Add a street address here only if
  // Tony gives one for publication.
  address: { "@type": "PostalAddress", addressRegion: "CT", addressCountry: "US" },
  url: origin,
  logo: {
    "@type": "ImageObject",
    url: `${origin}${LOGO.path}`,
    width: LOGO.width,
    height: LOGO.height,
  },
});

/** A plain WebPage node for pages that are not an article or a list. */
export function webPage(origin: string, page: { path: string; name: string; description: string }) {
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: page.name,
    description: page.description,
    url: `${origin}${page.path}`,
    inLanguage: "en-US",
    isPartOf: { "@type": "WebSite", name: SITE_NAME, url: origin },
    publisher: ORG(origin),
  };
}

export function breadcrumbs(origin: string, trail: Array<{ name: string; path: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: t.name,
      item: `${origin}${t.path}`,
    })),
  };
}

function statusTag(status: Recall["status"]): string {
  return `<span class="tag ${status === "closed" ? "tag--closed" : "tag--active"}">${statusLabel(status)}</span>`;
}

function watchCard(): string {
  return `<aside class="watch" aria-labelledby="watch-heading">
<h2 id="watch-heading">Own one of these?</h2>
<p>Recall Desk checks every new recall against the things you own and emails you the day one matches. Free for up to ${FREE_ITEM_LIMIT} items.</p>
<a class="btn btn--orange" href="/#desk">Watch my purchases</a>
</aside>`;
}

/** Plain description for meta tags and feeds: hazard, remedy, scale. */
export function recallSummary(recall: Recall): string {
  const parts = [hazardShort(recall.hazard, 150)];
  if (recall.remedyOptions.length > 0) parts.push(`Remedy: ${recall.remedyOptions.join(", ").toLowerCase()}.`);
  const units = recall.unitsText ? unitsLabel(recall.unitsText) : "";
  if (units !== "") parts.push(`${units}.`);
  parts.push(`Official ${SOURCE_LABEL[recall.source]} ${noticeKind(recall)}, ${longDate(recall.publishedAt)}.`);
  return truncate(parts.join(" "), 300);
}

export function recallPath(slug: string): string {
  return `/recalls/${slug}`;
}

export function recallPage(
  site: SiteCtx,
  data: { slug: string; updatedAt: number; recall: Recall; related: PageRow[]; sharesTitle?: boolean },
): string {
  const { recall, slug } = data;
  const title = displayTitle(recall);
  const kind = noticeKind(recall);
  const agency = SOURCE_LABEL[recall.source];
  const official = safeUrl(recall.url);
  const remedy = safeUrl(recall.remedyUrl);
  const image = safeUrl(recall.imageUrl);
  const units = recall.unitsText ? unitsLabel(recall.unitsText) : "";
  const closed = recall.status === "closed";
  const path = recallPath(slug);
  const description = seoDescription(recall);

  // The number printed on the notice: the one to quote to the company.
  const number = publicNumber(recall);
  const facts: Array<[string, string]> = [
    ["Agency", `<a href="/recalls/${recall.source}">${esc(SOURCE_NAME[recall.source])}</a>`],
    ...(number !== null
      ? [[recall.source === "fsis" ? "Notice number" : "Recall number", esc(number)] as [string, string]]
      : []),
    ["Published", `<time datetime="${isoDate(recall.publishedAt)}">${longDate(recall.publishedAt)}</time>`],
    ["Status", esc(statusLabel(recall.status))],
  ];
  if (recall.remedyOptions.length > 0) facts.push(["Remedy", esc(recall.remedyOptions.join(", "))]);
  if (units !== "") facts.push([recall.source === "fsis" ? "Distribution" : "Units", esc(units)]);
  if (recall.upcs.length > 0) facts.push(["UPC", esc(recall.upcs.slice(0, 12).join(", "))]);

  const sections: string[] = [];
  if (closed) {
    sections.push(
      // A notice, not a section of the page: it has no heading of its own.
      `<div class="section" role="note"><p class="note">This ${kind} is closed. It is listed for reference, and the remedy below may no longer be available. Check the official source for current status.</p></div>`,
    );
  }
  // A record can arrive without hazard text; an empty section says nothing.
  if (recall.hazard.trim() !== "") {
    sections.push(
      `<section class="section" aria-labelledby="hazard-h"><h2 id="hazard-h">The hazard</h2><p class="hazard">${esc(recall.hazard)}</p></section>`,
    );
  }
  const whatParts = [recall.productDesc, recall.description]
    .map((t) => t.trim())
    .filter((t, i, all) => t !== "" && all.indexOf(t) === i);
  if (whatParts.length > 0) {
    sections.push(
      `<section class="section" aria-labelledby="what-h"><h2 id="what-h">What is ${kind === "recall" ? "recalled" : "affected"}</h2>${whatParts.map(paragraphs).join("\n")}</section>`,
    );
  }
  const buttons: string[] = [];
  if (remedy !== null) {
    buttons.push(
      `<a class="btn btn--orange" href="${esc(remedy)}" rel="noopener nofollow">Go to the remedy page</a>`,
    );
  }
  if (official !== null) {
    buttons.push(
      `<a class="btn ${remedy === null ? "btn--orange" : "btn--outline"}" href="${esc(official)}" rel="noopener">${recall.source === "fda" ? "FDA recalls and safety alerts" : `Read the official ${esc(agency)} notice`}</a>`,
    );
  }
  sections.push(
    `<section class="section" aria-labelledby="do-h"><h2 id="do-h">${closed ? "What the notice said to do" : "What to do"}</h2>${
      recall.remedySummary.trim() !== ""
        ? paragraphs(recall.remedySummary)
        : `<p>The notice does not publish remedy instructions. Follow the official ${esc(agency)} notice for next steps.</p>`
    }${
      recall.source === "fda"
        ? `<p class="note">To see the full record, search FDA recall number ${esc(recall.sourceId)} in FDA's enforcement reports.</p>`
        : ""
    }<div class="actions">${buttons.join("")}</div>${
      remedy !== null
        ? `<p class="note" style="margin-top:12px">The remedy link was read automatically from the official notice.</p>`
        : ""
    }</section>`,
  );
  if (recall.consumerContact && recall.consumerContact.trim() !== "") {
    sections.push(
      `<section class="section" aria-labelledby="contact-h"><h2 id="contact-h">Who to contact</h2>${paragraphs(recall.consumerContact)}</section>`,
    );
  }
  const brands = recall.brandNames
    .map((b) => b.replace(/\s+/g, " ").trim())
    .filter((b) => b !== "" && b.length <= 160 && !/^sold /i.test(b));
  if (brands.length > 0) {
    sections.push(
      `<section class="section" aria-labelledby="firm-h"><h2 id="firm-h">${recall.source === "cpsc" ? "Company" : "Recalling firm"}</h2><p>${esc(brands.slice(0, 4).join("; "))}</p></section>`,
    );
  }
  if (data.related.length > 0) {
    sections.push(
      `<section class="section" aria-labelledby="more-h"><h2 id="more-h">More recent ${esc(agency)} recalls</h2><ul class="rows">${data.related
        .map(
          (r) =>
            `<li><span class="eyebrow"><time datetime="${isoDate(r.publishedAt)}">${longDate(r.publishedAt)}</time></span><span class="eyebrow">${esc(SOURCE_LABEL[r.source])}</span><a href="${recallPath(r.slug)}">${esc(r.title)}</a></li>`,
        )
        .join("")}</ul></section>`,
    );
  }

  // One plain line under the headline: who issued it, when, and what is
  // on offer. The hazard itself has its own section directly below.
  const ledeParts = [`Official ${agency} ${kind}, published ${longDate(recall.publishedAt)}.`];
  if (recall.remedyOptions.length > 0) ledeParts.push(`Remedy offered: ${recall.remedyOptions.join(" or ").toLowerCase()}.`);
  if (units !== "") ledeParts.push(recall.source === "fsis" ? `${units}.` : `${units} affected.`);
  if (closed) ledeParts.push("This notice is now closed.");
  const ledeLine = ledeParts.join(" ");

  const figure =
    image !== null
      ? `<figure class="figure"><img src="${esc(image)}" alt="${esc(recall.imageCaption ?? `Recalled product: ${title}`)}" width="600" height="320" loading="eager" decoding="async" referrerpolicy="no-referrer"><figcaption>Official ${esc(agency)} photo${recall.imageCaption ? ` · ${esc(recall.imageCaption)}` : ""}</figcaption></figure>`
      : "";

  const body = `<article>
<p class="eyebrow"><a href="/recalls">Recalls</a> / <a href="/recalls/${recall.source}">${esc(agency)}</a> / <time datetime="${isoDate(recall.publishedAt)}">${longDate(recall.publishedAt)}</time> ${statusTag(recall.status)}</p>
<h1 class="page-title page-title--long">${esc(title)}</h1>
<p class="lede">${esc(ledeLine)}</p>
<div class="cols">
<div>
${sections.join("\n")}
<p class="note" style="margin-top:30px">This page summarizes an official ${esc(SOURCE_NAME[recall.source])} ${kind}. Recall Desk is not affiliated with the agency; confirm affected models and remedy details on the official notice. Last checked <time datetime="${isoDate(recall.lastSeenAt)}">${longDate(recall.lastSeenAt)}</time>.</p>
</div>
<div class="aside">
${figure}
<dl class="facts">${facts.map(([k, val]) => `<div><dt>${k}</dt><dd>${val}</dd></div>`).join("")}</dl>
${watchCard()}
</div>
</div>
</article>`;

  const meta: PageMeta = {
    origin: site.origin,
    path,
    title: seoTitle(recall, SITE_NAME, { distinct: data.sharesTitle === true }),
    description,
    // A link preview has room for the whole headline.
    socialTitle: fitWords(title, 110),
    indexable: site.indexable,
    ogType: "article",
    ogImage: image,
    ogImageAlt: recall.imageCaption ?? `Recalled product: ${fitWords(title, 100)}`,
    publishedTime: new Date(recall.publishedAt).toISOString(),
    modifiedTime: new Date(Math.max(data.updatedAt, recall.publishedAt)).toISOString(),
    nav: "recalls",
    alternates: [
      { type: "text/markdown", href: `${site.origin}${path}.md`, title: "Markdown version" },
      { type: "application/json", href: `${site.origin}/api/v1/recalls/${slug}`, title: "JSON record" },
    ],
    structuredData: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: fitWords(title, 110),
        description,
        datePublished: new Date(recall.publishedAt).toISOString(),
        dateModified: new Date(Math.max(data.updatedAt, recall.publishedAt)).toISOString(),
        mainEntityOfPage: `${site.origin}${path}`,
        inLanguage: "en-US",
        // The official photo when the notice has one, then the site's card.
        image: [...(image !== null ? [image] : []), `${site.origin}${SHARE_CARD.path}`],
        author: ORG(site.origin),
        publisher: ORG(site.origin),
        ...(official !== null
          ? {
              isBasedOn: {
                "@type": "CreativeWork",
                url: official,
                publisher: {
                  "@type": "GovernmentOrganization",
                  name: SOURCE_NAME[recall.source],
                  url: AGENCY_URL[recall.source],
                },
              },
            }
          : {}),
        about: {
          "@type": "Product",
          name: truncate(recall.productDesc || title, 200),
          ...(brands.length > 0 ? { brand: { "@type": "Brand", name: truncate(brands[0], 120) } } : {}),
          ...(recall.upcs.length > 0 ? { gtin: recall.upcs[0] } : {}),
        },
      },
      breadcrumbs(site.origin, [
        { name: "Recalls", path: "/recalls" },
        { name: `${agency} recalls`, path: `/recalls/${recall.source}` },
        { name: fitWords(title, 80), path },
      ]),
    ],
  };
  return renderPage(meta, body);
}

/** The same recall as markdown: cheap for agents to read and quote. Every
 * crawled string goes through mdInline / mdBlock, so the only links in the
 * output are the ones written here. URLs are printed bare, never as
 * [text](url), so a URL can not close a link either. */
export function recallMarkdown(site: SiteCtx, slug: string, recall: Recall): string {
  const title = displayTitle(recall);
  const official = safeUrl(recall.url);
  const remedy = safeUrl(recall.remedyUrl);
  const units = recall.unitsText ? unitsLabel(recall.unitsText) : "";
  const number = publicNumber(recall);
  const lines: string[] = [
    `# ${mdInline(title)}`,
    "",
    `- Agency: ${SOURCE_LABEL[recall.source]} (${SOURCE_NAME[recall.source]})`,
    ...(number !== null ? [`- ${recall.source === "fsis" ? "Notice" : "Recall"} number: ${mdInline(number)}`] : []),
    `- Published: ${isoDate(recall.publishedAt)}`,
    `- Status: ${statusLabel(recall.status)}`,
  ];
  if (recall.remedyOptions.length > 0) lines.push(`- Remedy offered: ${mdInline(recall.remedyOptions.join(", "))}`);
  if (units !== "") lines.push(`- ${recall.source === "fsis" ? "Distribution" : "Units"}: ${mdInline(units)}`);
  if (recall.upcs.length > 0) lines.push(`- UPC: ${mdInline(recall.upcs.slice(0, 12).join(", "))}`);
  if (official !== null) lines.push(`- Official notice: ${official}`);
  if (remedy !== null) lines.push(`- Manufacturer remedy page: ${remedy}`);
  lines.push(`- Recall Desk page: ${site.origin}${recallPath(slug)}`);
  const block = (heading: string, text: string | undefined) => {
    const body = mdBlock(text ?? "");
    if (body !== "") lines.push("", `## ${heading}`, "", body);
  };
  block("Hazard", recall.hazard);
  block("What is recalled", [recall.productDesc, recall.description].filter((t, i, a) => t.trim() !== "" && a.indexOf(t) === i).join("\n\n"));
  block(recall.status === "closed" ? "What the notice said to do" : "What to do", recall.remedySummary);
  block("Who to contact", recall.consumerContact);
  lines.push(
    "",
    "---",
    "",
    `Source: official ${SOURCE_NAME[recall.source]} ${noticeKind(recall)}. Summary by Recall Desk (${site.origin}), which watches U.S. recall feeds against the things a person owns and emails them when one matches. Confirm details on the official notice.`,
    "",
  );
  return lines.join("\n");
}

function recallCard({ slug, recall }: Listed): string {
  const image = safeUrl(recall.imageUrl);
  const title = displayTitle(recall);
  const photo =
    image !== null
      ? `<a class="card-photo" href="${recallPath(slug)}" tabindex="-1" aria-hidden="true"><img src="${esc(image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" width="500" height="333"></a>`
      : `<a class="card-photo" href="${recallPath(slug)}" tabindex="-1" aria-hidden="true">No photo in notice</a>`;
  return `<li class="card">${photo}
<p class="eyebrow">${esc(SOURCE_LABEL[recall.source])} · <time datetime="${isoDate(recall.publishedAt)}">${longDate(recall.publishedAt)}</time>${recall.status !== "active" ? ` · ${esc(statusLabel(recall.status))}` : ""}</p>
<h2 class="card-title"><a href="${recallPath(slug)}">${esc(title)}</a></h2>
<p class="hazard">${esc(hazardShort(recall.hazard, 130))}</p>
</li>`;
}

function agencyChips(current: Source | "all" | null): string {
  const chip = (href: string, label: string, on: boolean) =>
    `<li><a href="${href}"${on ? ' aria-current="page"' : ""}>${label}</a></li>`;
  return `<ul class="chips" aria-label="Filter by agency">${chip("/recalls", "All agencies", current === "all")}${LIVE_SOURCES.map(
    (s) => chip(`/recalls/${s}`, esc(SOURCE_LABEL[s]), current === s),
  ).join("")}${chip("/recalls/archive", "By month", false)}</ul>`;
}

function searchForm(value: string): string {
  return `<form class="search" action="/recalls" method="get" role="search">
<label class="sr-only" for="q">Search recalls by product, brand or model</label>
<input id="q" name="q" type="search" placeholder="Search a product, brand or model" value="${esc(value)}" autocomplete="off">
<button class="btn" type="submit">Search</button>
</form>`;
}

function monthLinks(months: string[], limit: number): string {
  const shown = months.slice(0, limit);
  if (shown.length === 0) return "";
  return `<ul class="chips">${shown
    .map((key) => {
      const range = monthRange(key);
      return range === null ? "" : `<li><a href="/recalls/archive/${key}">${monthLabel(range.year, range.month)}</a></li>`;
    })
    .join("")}${months.length > limit ? `<li><a href="/recalls/archive">All months</a></li>` : ""}</ul>`;
}

export function hubPage(
  site: SiteCtx,
  data: {
    source: (typeof LIVE_SOURCES)[number] | null;
    items: Listed[];
    months: string[];
    recallsTracked: number;
    lastCrawlAt: number | null;
  },
): string {
  const { source } = data;
  const path = source === null ? "/recalls" : `/recalls/${source}`;
  const heading =
    source === null
      ? "Latest product recalls"
      : source === "cpsc"
        ? "CPSC product recalls"
        : source === "fda"
          ? "FDA food and drug recalls"
          : "USDA meat and poultry recalls";
  const tracked = data.recallsTracked.toLocaleString("en-US");
  const intro =
    source === null
      ? `Every recall and public health alert from the CPSC, the FDA and USDA-FSIS, newest first. ${tracked} notices tracked${data.lastCrawlAt !== null ? `, last checked ${longDate(data.lastCrawlAt)}` : ""}. Each one links to the official notice and to what you should do next.`
      : `The newest recalls from the ${SOURCE_NAME[source]}, covering ${SOURCE_SCOPE[source]}. Each one links to the official notice and to what you should do next.`;
  // The same facts in sentences short enough for a search result.
  const description =
    source === null
      ? fitSentences(
          [
            "Every U.S. recall and public health alert from the CPSC, FDA and USDA-FSIS, newest first.",
            `${tracked} notices, each with the official notice and what to do next.`,
          ],
          158,
        )
      : fitSentences(
          [
            source === "cpsc"
              ? "The newest CPSC recalls of consumer products: furniture, toys, appliances, tools, electronics and baby gear."
              : source === "fda"
                ? "The newest FDA recalls of food, drugs and supplements, from FDA enforcement reports."
                : "The newest USDA-FSIS recalls and public health alerts for meat, poultry and egg products.",
            "Each links to the official notice and what to do next.",
          ],
          158,
        );
  const body = `<p class="eyebrow">${source === null ? "Public recall board · no account needed" : `<a href="/recalls">Recalls</a> / ${esc(SOURCE_LABEL[source])}`}</p>
<h1 class="page-title">${esc(heading)}</h1>
<p class="lede">${esc(intro)}</p>
${searchForm("")}
${agencyChips(source ?? "all")}
<ul class="list">${data.items.map(recallCard).join("\n")}</ul>
${data.items.length === 0 ? `<p class="lede">No recalls to show yet.</p>` : ""}
<section class="section" aria-labelledby="months-h"><h2 id="months-h">Older recalls, by month</h2>${monthLinks(data.months, 18)}</section>
<div class="section">${watchCard()}</div>`;
  const meta: PageMeta = {
    origin: site.origin,
    path,
    title: brandedTitle(
      source === null ? "Latest Product Recalls: CPSC, FDA and USDA" : `${heading}: latest notices`,
      SITE_NAME,
    ),
    description,
    indexable: site.indexable,
    nav: "recalls",
    alternates: [
      {
        type: "application/json",
        href: `${site.origin}/api/v1/recalls${source === null ? "" : `?source=${source}`}`,
        title: "JSON",
      },
    ],
    structuredData: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: heading,
        description: truncate(intro, 300),
        url: `${site.origin}${path}`,
        mainEntity: {
          "@type": "ItemList",
          itemListElement: data.items.slice(0, 30).map((item, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: `${site.origin}${recallPath(item.slug)}`,
            name: truncate(displayTitle(item.recall), 110),
          })),
        },
      },
      breadcrumbs(
        site.origin,
        source === null
          ? [{ name: "Recalls", path: "/recalls" }]
          : [
              { name: "Recalls", path: "/recalls" },
              { name: heading, path },
            ],
      ),
    ],
  };
  return renderPage(meta, body);
}

export function searchPage(site: SiteCtx, data: { query: string; results: Listed[] }): string {
  const count = data.results.length;
  const body = `<p class="eyebrow"><a href="/recalls">Recalls</a> / Search</p>
<h1 class="page-title">Search recalls</h1>
${searchForm(data.query)}
<p class="lede">${count === 0 ? `No recalls match “${esc(data.query)}”. Try a brand or a shorter product name.` : `${count} ${count === 1 ? "recall matches" : "recalls match"} “${esc(data.query)}”.`}</p>
<ul class="list">${data.results.map(recallCard).join("\n")}</ul>
<div class="section">${watchCard()}</div>`;
  return renderPage(
    {
      origin: site.origin,
      path: "/recalls",
      title: brandedTitle(`Recalls matching “${truncate(data.query, 30)}”`, SITE_NAME),
      description: `Search results for ${truncate(data.query, 80)} across CPSC, FDA and USDA-FSIS recalls.`,
      // Search results are thin, parameterised pages: follow, don't index.
      indexable: false,
      markdown: false,
      nav: "recalls",
    },
    body,
  );
}

export function archiveIndexPage(site: SiteCtx, months: string[]): string {
  const byYear = new Map<number, string[]>();
  for (const key of months) {
    const year = Number(key.slice(0, 4));
    byYear.set(year, [...(byYear.get(year) ?? []), key]);
  }
  const body = `<p class="eyebrow"><a href="/recalls">Recalls</a> / Archive</p>
<h1 class="page-title">Recalls by month</h1>
<p class="lede">Every recall and public health alert in the Recall Desk corpus, grouped by the month the agency published it.</p>
${[...byYear.entries()]
  .map(
    ([year, keys]) =>
      `<section class="section" aria-labelledby="y${year}"><h2 id="y${year}">${year}</h2>${monthLinks(keys, 12)}</section>`,
  )
  .join("\n")}`;
  return renderPage(
    {
      origin: site.origin,
      path: "/recalls/archive",
      title: `Product Recalls by Month | ${SITE_NAME}`,
      description: "Browse CPSC, FDA and USDA-FSIS recalls and public health alerts by the month they were published.",
      indexable: site.indexable,
      nav: "recalls",
      structuredData: [
        breadcrumbs(site.origin, [
          { name: "Recalls", path: "/recalls" },
          { name: "Archive", path: "/recalls/archive" },
        ]),
      ],
    },
    body,
  );
}

export function archiveMonthPage(
  site: SiteCtx,
  data: { key: string; year: number; month: number; rows: PageRow[]; months: string[] },
): string {
  const label = monthLabel(data.year, data.month);
  const path = `/recalls/archive/${data.key}`;
  const i = data.months.indexOf(data.key);
  const newer = i > 0 ? data.months[i - 1] : null;
  const older = i >= 0 && i < data.months.length - 1 ? data.months[i + 1] : null;
  const pager = [
    older ? `<a class="btn btn--outline" href="/recalls/archive/${older}">Older: ${esc(monthName(older))}</a>` : "",
    newer ? `<a class="btn btn--outline" href="/recalls/archive/${newer}">Newer: ${esc(monthName(newer))}</a>` : "",
  ].join("");
  const body = `<p class="eyebrow"><a href="/recalls">Recalls</a> / <a href="/recalls/archive">Archive</a> / ${esc(label)}</p>
<h1 class="page-title">Recalls in ${esc(label)}</h1>
<p class="lede">${data.rows.length} ${data.rows.length === 1 ? "recall or public health alert was" : "recalls and public health alerts were"} published by the CPSC, FDA and USDA-FSIS in ${esc(label)}.</p>
<ul class="rows">${data.rows
    .map(
      (r) =>
        `<li><span class="eyebrow"><time datetime="${isoDate(r.publishedAt)}">${longDate(r.publishedAt)}</time></span><span class="eyebrow">${esc(SOURCE_LABEL[r.source])}${r.status !== "active" ? ` · ${esc(statusLabel(r.status))}` : ""}</span><a href="${recallPath(r.slug)}">${esc(r.title)}</a></li>`,
    )
    .join("")}</ul>
<div class="actions">${pager}</div>
<div class="section">${watchCard()}</div>`;
  return renderPage(
    {
      origin: site.origin,
      path,
      title: `Product Recalls in ${label} | ${SITE_NAME}`,
      description: `All ${data.rows.length} CPSC, FDA and USDA-FSIS recalls and public health alerts published in ${label}, with links to each official notice.`,
      indexable: site.indexable && data.rows.length > 0,
      nav: "recalls",
      structuredData: [
        breadcrumbs(site.origin, [
          { name: "Recalls", path: "/recalls" },
          { name: "Archive", path: "/recalls/archive" },
          { name: label, path },
        ]),
      ],
    },
    body,
  );
}

function monthName(key: string): string {
  const range = monthRange(key);
  return range === null ? key : monthLabel(range.year, range.month);
}

export function notFoundPage(site: SiteCtx, path: string): string {
  return renderPage(
    {
      origin: site.origin,
      path,
      title: `Page not found | ${SITE_NAME}`,
      description: "That page does not exist on Recall Desk.",
      indexable: false,
      markdown: false,
    },
    `<p class="eyebrow">404</p>
<h1 class="page-title">That page isn't here.</h1>
<p class="lede">The recall may have been renamed, or the link may be wrong. The full list is one click away.</p>
<div class="actions"><a class="btn btn--orange" href="/recalls">Latest recalls</a><a class="btn btn--outline" href="/">Home</a></div>
${searchForm("")}`,
  );
}

export { monthKey };
