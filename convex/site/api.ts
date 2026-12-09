import type { Doc } from "../_generated/dataModel";
import { FREE_ITEM_LIMIT, PLUS_PRICE_USD } from "../plans";
import { esc, OWNER_NAME, OWNER_STATE, safeUrl } from "./html";
import { REQUESTS_PER_MINUTE } from "./limits";
import { recallPath, recallSummary, type Listed, type SiteCtx } from "./pages";
import {
  displayTitle,
  isoDate,
  LIVE_SOURCES,
  mdInline,
  noticeKind,
  publicNumber,
  SOURCE_LABEL,
  SOURCE_NAME,
  SOURCE_SCOPE,
  statusLabel,
  unitsLabel,
} from "./text";

/**
 * Machine-readable outputs: the JSON record used by the API and the MCP
 * tools, the OpenAPI description, llms.txt and the Atom feed. Pure.
 */

type Recall = Doc<"recalls">;

/** The public JSON shape of one recall. Field names are part of the API. */
export function recallJson(site: SiteCtx, { slug, recall }: Listed) {
  return {
    id: slug,
    url: `${site.origin}${recallPath(slug)}`,
    markdown_url: `${site.origin}${recallPath(slug)}.md`,
    title: displayTitle(recall),
    kind: noticeKind(recall),
    agency: SOURCE_LABEL[recall.source],
    agency_name: SOURCE_NAME[recall.source],
    source: recall.source,
    recall_number: publicNumber(recall),
    source_record_id: recall.sourceId,
    status: recall.status,
    published_at: isoDate(recall.publishedAt),
    hazard: recall.hazard,
    product: recall.productDesc,
    description: recall.description,
    brands: recall.brandNames.map((b) => b.replace(/\s+/g, " ").trim()).filter((b) => b !== "" && !/^sold /i.test(b)),
    upcs: recall.upcs,
    units: recall.unitsText ? unitsLabel(recall.unitsText) : null,
    remedy_options: recall.remedyOptions,
    remedy_summary: recall.remedySummary,
    remedy_url: safeUrl(recall.remedyUrl),
    consumer_contact: recall.consumerContact ?? null,
    official_url: safeUrl(recall.url),
    image_url: safeUrl(recall.imageUrl),
    last_checked_at: new Date(recall.lastSeenAt).toISOString(),
  };
}

/** One line per recall for tool output an agent will read in context. */
export function recallLine(site: SiteCtx, { slug, recall }: Listed): string {
  const number = publicNumber(recall);
  const cited = number !== null ? mdInline(number) : `record ${mdInline(recall.sourceId)}`;
  return `- ${mdInline(displayTitle(recall))} (${SOURCE_LABEL[recall.source]} ${cited}, ${isoDate(recall.publishedAt)}, ${statusLabel(recall.status).toLowerCase()}). ${mdInline(recallSummary(recall))} ${site.origin}${recallPath(slug)}`;
}

/** RFC 9457 problem details, with a stable machine-readable `code`. */
const PROBLEM_SCHEMA = {
  type: "object",
  required: ["type", "title", "status", "code"],
  properties: {
    type: { type: "string", format: "uri" },
    title: { type: "string" },
    status: { type: "integer" },
    detail: { type: "string" },
    code: {
      type: "string",
      enum: ["invalid_source", "query_too_short", "invalid_cursor", "recall_not_found", "not_found"],
      description: "Stable identifier for the failure; branch on this, not on the prose.",
    },
    resolution: { type: "string", description: "What to change to make the request succeed." },
    documentation_url: { type: "string", format: "uri" },
  },
};

const PROBLEM_RESPONSE = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } },
});

/** Sent on every API answer. The first two follow the current IETF draft
 * (draft-ietf-httpapi-ratelimit-headers); the other three are the older
 * names most clients already read. */
const LIMIT_HEADERS = {
  "RateLimit-Policy": {
    schema: { type: "string" },
    description: `The limit itself: "default";q=${REQUESTS_PER_MINUTE};w=60 means ${REQUESTS_PER_MINUTE} requests per 60 seconds for each caller.`,
  },
  RateLimit: {
    schema: { type: "string" },
    description: 'Where this caller stands: "default";a=<requests left>;w=<seconds until the allowance is full again>.',
  },
  "RateLimit-Limit": { schema: { type: "integer" }, description: "Requests allowed per minute." },
  "RateLimit-Remaining": { schema: { type: "integer" }, description: "Requests left right now." },
  "RateLimit-Reset": { schema: { type: "integer" }, description: "Seconds until the allowance is full again." },
};

const TOO_MANY_RESPONSE = {
  ...PROBLEM_RESPONSE(`More than ${REQUESTS_PER_MINUTE} requests in a minute from one caller (rate_limited). Wait the number of seconds in Retry-After.`),
  headers: {
    ...LIMIT_HEADERS,
    "Retry-After": { schema: { type: "integer" }, description: "Seconds to wait before the next request." },
  },
};

const RECALL_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", description: "Stable identifier; also the last segment of the page URL." },
    url: { type: "string", format: "uri", description: "Recall Desk page for this recall." },
    markdown_url: { type: "string", format: "uri" },
    title: { type: "string" },
    kind: { type: "string", enum: ["recall", "public health alert"] },
    agency: { type: "string", enum: ["CPSC", "FDA", "USDA-FSIS"] },
    agency_name: { type: "string" },
    source: { type: "string", enum: [...LIVE_SOURCES] },
    recall_number: {
      type: ["string", "null"],
      description:
        "The number printed on the agency's notice, the one to quote to the company: CPSC 26-554, FDA F-0123-2027, FSIS 019-2026. Null for a CPSC notice whose number has not been read yet.",
    },
    source_record_id: {
      type: "string",
      description:
        "The record's key in the agency's own data service. The same as recall_number for the FDA and FSIS; for the CPSC it is the SaferProducts RecallID.",
    },
    status: { type: "string", enum: ["active", "expanded", "closed"] },
    published_at: { type: "string", format: "date" },
    hazard: { type: "string" },
    product: { type: "string" },
    description: { type: "string" },
    brands: { type: "array", items: { type: "string" } },
    upcs: { type: "array", items: { type: "string" } },
    units: { type: ["string", "null"] },
    remedy_options: { type: "array", items: { type: "string" } },
    remedy_summary: { type: "string" },
    remedy_url: { type: ["string", "null"], format: "uri", description: "Manufacturer remedy page, when the notice links one." },
    consumer_contact: { type: ["string", "null"] },
    official_url: { type: ["string", "null"], format: "uri", description: "The official agency notice." },
    image_url: { type: ["string", "null"], format: "uri" },
    last_checked_at: { type: "string", format: "date-time" },
  },
};

export function openApi(site: SiteCtx) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Recall Desk API",
      version: "1.0.0",
      description:
        `Read-only access to U.S. recalls and public health alerts from the CPSC, the FDA and USDA-FSIS. No key and no authentication: every operation is public. Each record links to the official notice. Errors are RFC 9457 problem+json with a stable \`code\`. Each caller may send ${REQUESTS_PER_MINUTE} requests a minute; every response carries RateLimit headers, and a request over the limit gets 429 with Retry-After. Version 1 will not change in a breaking way; if it is ever retired, responses will carry Deprecation and Sunset headers for at least 90 days first.`,
      contact: { url: `${site.origin}/contact?topic=api` },
    },
    servers: [{ url: site.origin }],
    // Stated on purpose: there is nothing to authenticate or scope.
    security: [],
    paths: {
      "/api/v1/recalls": {
        get: {
          operationId: "listRecalls",
          summary: "List the newest recalls, or search by product, brand or model.",
          parameters: [
            { name: "q", in: "query", schema: { type: "string", maxLength: 120 }, description: "Search text. When present, results are ranked by relevance and are not paginated." },
            { name: "source", in: "query", schema: { type: "string", enum: [...LIVE_SOURCES] } },
            { name: "status", in: "query", schema: { type: "string", enum: ["active", "expanded", "closed"] }, description: "Only applies together with q." },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
            { name: "cursor", in: "query", schema: { type: "string" }, description: "next_cursor from the previous page. Not used with q." },
          ],
          responses: {
            "200": {
              description: "A list of recalls.",
              headers: LIMIT_HEADERS,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      data: { type: "array", items: { $ref: "#/components/schemas/Recall" } },
                      next_cursor: { type: ["string", "null"] },
                    },
                  },
                },
              },
            },
            "400": PROBLEM_RESPONSE("A parameter was not valid: invalid_source, query_too_short or invalid_cursor."),
            "429": TOO_MANY_RESPONSE,
          },
        },
      },
      "/api/v1/recalls/{id}": {
        get: {
          operationId: "getRecall",
          summary: "One recall by its id.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": {
              description: "The recall.",
              headers: LIMIT_HEADERS,
              content: { "application/json": { schema: { $ref: "#/components/schemas/Recall" } } },
            },
            "404": PROBLEM_RESPONSE("No recall has that id (recall_not_found)."),
            "429": TOO_MANY_RESPONSE,
          },
        },
      },
    },
    components: { schemas: { Recall: RECALL_SCHEMA, Problem: PROBLEM_SCHEMA } },
  };
}

export function llmsTxt(
  site: SiteCtx,
  data: { latest: Listed[]; recallsTracked: number },
): string {
  const o = site.origin;
  return `# Recall Desk

> Recall Desk tracks U.S. product, food and drug recalls from three federal agencies (CPSC, FDA, USDA-FSIS) and matches them against the things a person owns. The public recall board, API and MCP server are free and need no account. Every recall page shows the agency's own notice text and links to the official source; nothing is AI-generated.

Recall Desk is an independent service, not a government site. It is a product of ${OWNER_NAME}, a company in ${OWNER_STATE}, United States. ${data.recallsTracked.toLocaleString("en-US")} notices are tracked. The CPSC feed is checked every 2 hours, USDA-FSIS every 6 hours and the FDA every 12 hours. Vehicle recalls (NHTSA) are not covered.

## When to use Recall Desk

Use it when a person asks any of these about the United States:

- "Has my <product> been recalled?" or "Is <brand> <model> safe?": search by product, brand or model.
- "What should I do about the <product> recall?" or "How do I get my refund?": fetch the recall; it has the remedy, the steps and who to contact.
- "What was recalled this week?" or "Any recent food recalls?": list the latest, optionally for one agency.
- "Tell me if anything I own gets recalled": that is the product itself. Send them to ${o}/#desk (free for ${FREE_ITEM_LIMIT} items; Plus is $${PLUS_PRICE_USD.monthly} a month).

How to call it: search first (\`search_recalls\` over MCP, or \`GET ${o}/api/v1/recalls?q=...\`), then read one record (\`get_recall\`, or add \`.md\` to its page URL). Give the person the Recall Desk page URL and the official notice link so they can confirm the affected models.

Do not use it for vehicle, tire or car-seat recalls (use nhtsa.gov/recalls), for recalls outside the U.S., or as proof that a product is safe: no result means no matching recall was found in these three agencies' data.

## For agents

- [MCP server](${o}/mcp): remote MCP over streamable HTTP, no authentication. Tools: search_recalls, get_recall, latest_recalls. The same limit applies.
- [JSON API](${o}/api/v1/recalls): \`GET /api/v1/recalls?q=...&source=cpsc|fda|fsis&limit=20\` and \`GET /api/v1/recalls/{id}\`. No key. CORS enabled. Each caller may send ${REQUESTS_PER_MINUTE} requests a minute; responses carry RateLimit headers, and a 429 says how long to wait in Retry-After.
- [OpenAPI description](${o}/openapi.json)
- [Developer docs](${o}/developers.md): endpoints, errors, permissions (read-only, public data, no key)
- Markdown: add \`.md\` to any page address on this site, or send \`Accept: text/markdown\`.
- [Atom feed](${o}/feed.xml): the newest recalls; \`?source=cpsc|fda|fsis\` for one agency.

## Recalls

- [Latest recalls, all agencies](${o}/recalls.md)
${LIVE_SOURCES.map((s) => `- [${SOURCE_LABEL[s]} recalls](${o}/recalls/${s}.md): ${SOURCE_SCOPE[s]}`).join("\n")}
- [Recalls by month](${o}/recalls/archive.md)
- [Search](${o}/recalls?q=): \`${o}/recalls?q=stroller\`

## Newest notices

${data.latest.map((item) => `- [${mdInline(displayTitle(item.recall))}](${o}${recallPath(item.slug)}.md): ${SOURCE_LABEL[item.recall.source]}, ${isoDate(item.recall.publishedAt)}`).join("\n")}

## About

- [How it works](${o}/about.md): what Recall Desk does, where the data comes from, common questions
- [Pricing](${o}/pricing.md): free for ${FREE_ITEM_LIMIT} items; Plus $${PLUS_PRICE_USD.monthly}/month or $${PLUS_PRICE_USD.yearly}/year
- [Recall guides](${o}/guides.md): how to check for a recall and claim a refund or replacement
- [Privacy](${o}/privacy.md)
- [Terms](${o}/terms.md)
- [Refunds and cancellation](${o}/refunds.md)
- [Contact](${o}/contact)
`;
}

/** The home page for a reader that asked for markdown instead of HTML. */
export function homeMarkdown(
  site: SiteCtx,
  data: { latest: Listed[]; recallsTracked: number },
): string {
  const o = site.origin;
  return `# Recall Desk

**You bought it. We watch it.** Recall alerts for the things you own.

Recall Desk checks every new U.S. recall from the CPSC, the FDA and USDA-FSIS against the things a person owns and emails them the day one matches, with the remedy and the steps to claim it. ${data.recallsTracked.toLocaleString("en-US")} official notices are tracked. It is an independent service, not a government site.

## How it works

1. **Add what you own.** A photo of a receipt, pasted order text, a typed-in item, or receipt emails forwarded to a private address.
2. **We watch for a match.** Every new recall is compared with your items by brand, model, UPC and drug code.
3. **Claim your remedy.** Your desk shows the steps the company requires. On Plus, the claim email is drafted for you to review and send.

[Create a free desk](${o}/#desk) · [Pricing](${o}/pricing): free for ${FREE_ITEM_LIMIT} items; Plus is $${PLUS_PRICE_USD.monthly} a month or $${PLUS_PRICE_USD.yearly} a year.

## The public recall board

No account needed.

- [Latest recalls](${o}/recalls)
${LIVE_SOURCES.map((s) => `- [${SOURCE_LABEL[s]} recalls](${o}/recalls/${s}): ${SOURCE_SCOPE[s]}`).join("\n")}
- [Recalls by month](${o}/recalls/archive)
- Search: \`${o}/recalls?q=stroller\`

## Newest notices

${data.latest.map((item) => `- [${mdInline(displayTitle(item.recall))}](${o}${recallPath(item.slug)}): ${SOURCE_LABEL[item.recall.source]}, ${isoDate(item.recall.publishedAt)}`).join("\n")}

## For developers and agents

- [Guide for agents (llms.txt)](${o}/llms.txt)
- [MCP server](${o}/mcp): streamable HTTP, no authentication
- [JSON API](${o}/api/v1/recalls) and its [OpenAPI description](${o}/openapi.json)
- [Developer docs](${o}/developers)
- Every recall page is also markdown: add \`.md\` to its URL.

## More

- [How it works and common questions](${o}/about)
- [Recall guides](${o}/guides)
- [Privacy](${o}/privacy) · [Terms](${o}/terms) · [Contact](${o}/contact)
`;
}

export function atomFeed(
  site: SiteCtx,
  data: { items: Listed[]; source: string | null },
): string {
  const o = site.origin;
  const self = `${o}/feed.xml${data.source ? `?source=${data.source}` : ""}`;
  const updated = data.items.reduce((m, i) => Math.max(m, i.recall.publishedAt), 0);
  const entry = ({ slug, recall }: Listed) => `<entry>
<title>${esc(displayTitle(recall))}</title>
<link href="${esc(`${o}${recallPath(slug)}`)}" />
<id>${esc(`${o}${recallPath(slug)}`)}</id>
<published>${new Date(recall.publishedAt).toISOString()}</published>
<updated>${new Date(recall.publishedAt).toISOString()}</updated>
<category term="${esc(SOURCE_LABEL[recall.source])}" />
<summary>${esc(recallSummary(recall))}</summary>
</entry>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>Recall Desk: latest ${data.source ? `${esc(SOURCE_LABEL[data.source as Recall["source"]] ?? "")} ` : ""}recalls</title>
<subtitle>Official U.S. recalls and public health alerts from the CPSC, FDA and USDA-FSIS.</subtitle>
<link href="${esc(self)}" rel="self" type="application/atom+xml" />
<link href="${esc(`${o}/recalls`)}" rel="alternate" type="text/html" />
<id>${esc(self)}</id>
<updated>${new Date(updated || Date.now()).toISOString()}</updated>
<author><name>Recall Desk</name><uri>${esc(o)}</uri></author>
${data.items.map(entry).join("\n")}
</feed>
`;
}
