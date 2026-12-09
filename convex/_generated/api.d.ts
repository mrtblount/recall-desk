/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ai from "../ai.js";
import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as board from "../board.js";
import type * as claims from "../claims.js";
import type * as crawl_cpsc from "../crawl/cpsc.js";
import type * as crawl_detail from "../crawl/detail.js";
import type * as crawl_extract from "../crawl/extract.js";
import type * as crawl_fda from "../crawl/fda.js";
import type * as crawl_feeds from "../crawl/feeds.js";
import type * as crawl_fsis from "../crawl/fsis.js";
import type * as crons from "../crons.js";
import type * as demo from "../demo.js";
import type * as email from "../email.js";
import type * as emailParse from "../emailParse.js";
import type * as gtin from "../gtin.js";
import type * as health from "../health.js";
import type * as http from "../http.js";
import type * as imageSniff from "../imageSniff.js";
import type * as intakeCap from "../intakeCap.js";
import type * as items from "../items.js";
import type * as mail from "../mail.js";
import type * as match from "../match.js";
import type * as matchScore from "../matchScore.js";
import type * as ndc from "../ndc.js";
import type * as plans from "../plans.js";
import type * as pools from "../pools.js";
import type * as recalls from "../recalls.js";
import type * as receipts from "../receipts.js";
import type * as remedy from "../remedy.js";
import type * as remedySanitize from "../remedySanitize.js";
import type * as signInThrottle from "../signInThrottle.js";
import type * as site_api from "../site/api.js";
import type * as site_contact from "../site/contact.js";
import type * as site_data from "../site/data.js";
import type * as site_guides from "../site/guides.js";
import type * as site_html from "../site/html.js";
import type * as site_indexnow from "../site/indexnow.js";
import type * as site_limits from "../site/limits.js";
import type * as site_markdown from "../site/markdown.js";
import type * as site_mcp from "../site/mcp.js";
import type * as site_pages from "../site/pages.js";
import type * as site_routes from "../site/routes.js";
import type * as site_staticPages from "../site/staticPages.js";
import type * as site_text from "../site/text.js";
import type * as tags from "../tags.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  ai: typeof ai;
  auth: typeof auth;
  billing: typeof billing;
  board: typeof board;
  claims: typeof claims;
  "crawl/cpsc": typeof crawl_cpsc;
  "crawl/detail": typeof crawl_detail;
  "crawl/extract": typeof crawl_extract;
  "crawl/fda": typeof crawl_fda;
  "crawl/feeds": typeof crawl_feeds;
  "crawl/fsis": typeof crawl_fsis;
  crons: typeof crons;
  demo: typeof demo;
  email: typeof email;
  emailParse: typeof emailParse;
  gtin: typeof gtin;
  health: typeof health;
  http: typeof http;
  imageSniff: typeof imageSniff;
  intakeCap: typeof intakeCap;
  items: typeof items;
  mail: typeof mail;
  match: typeof match;
  matchScore: typeof matchScore;
  ndc: typeof ndc;
  plans: typeof plans;
  pools: typeof pools;
  recalls: typeof recalls;
  receipts: typeof receipts;
  remedy: typeof remedy;
  remedySanitize: typeof remedySanitize;
  signInThrottle: typeof signInThrottle;
  "site/api": typeof site_api;
  "site/contact": typeof site_contact;
  "site/data": typeof site_data;
  "site/guides": typeof site_guides;
  "site/html": typeof site_html;
  "site/indexnow": typeof site_indexnow;
  "site/limits": typeof site_limits;
  "site/markdown": typeof site_markdown;
  "site/mcp": typeof site_mcp;
  "site/pages": typeof site_pages;
  "site/routes": typeof site_routes;
  "site/staticPages": typeof site_staticPages;
  "site/text": typeof site_text;
  tags: typeof tags;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  firecrawl: import("@firecrawl/firecrawl-convex/_generated/component.js").ComponentApi<"firecrawl">;
  crawlPool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"crawlPool">;
  llmPool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"llmPool">;
  agentmail: import("@agentmail/convex/_generated/component.js").ComponentApi<"agentmail">;
  stripe: import("@convex-dev/stripe/_generated/component.js").ComponentApi<"stripe">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
