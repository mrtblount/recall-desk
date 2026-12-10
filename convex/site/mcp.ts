import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { recallJson, recallLine } from "./api";
import { LIMIT_HEADER_NAMES } from "./limits";
import { recallMarkdown, type Listed, type SiteCtx } from "./pages";
import { isLiveSource, LIVE_SOURCES } from "./text";

/**
 * A remote MCP server over streamable HTTP, implemented directly on JSON-RPC
 * so it runs inside a Convex HTTP action. It is stateless (no sessions, no
 * server-initiated messages) and read-only: three tools over the recall
 * corpus. No authentication — the data is public government information.
 */

const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL = "2025-06-18";

const AGENCY_PROP = {
  type: "string",
  enum: [...LIVE_SOURCES],
  description:
    "Limit to one agency: cpsc (consumer products), fda (food, drugs, supplements) or fsis (meat, poultry, eggs).",
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: "search_recalls",
    title: "Search U.S. recalls",
    description:
      "Search official U.S. recalls and public health alerts (CPSC, FDA, USDA-FSIS) by product, brand or model. Use this to answer whether something has been recalled. Returns matching recalls with the hazard, the remedy offered, the official notice link and a Recall Desk page with the claim steps. Vehicle recalls are not covered.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Product, brand or model, e.g. 'Fisher-Price swing' or 'ground beef'." },
        agency: AGENCY_PROP,
        status: {
          type: "string",
          enum: ["active", "expanded", "closed"],
          description: "Only recalls in this state. Omit to include all.",
        },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "How many results (default 8)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "Search U.S. recalls", ...READ_ONLY },
  },
  {
    name: "get_recall",
    title: "Get one recall",
    description:
      "Get the full record for one recall: hazard, affected product, remedy instructions, who to contact and links. Pass the id from search_recalls or latest_recalls, or a recalldesk.store recall page URL.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Recall id, or a Recall Desk recall page URL." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { title: "Get one recall", ...READ_ONLY },
  },
  {
    name: "latest_recalls",
    title: "Latest U.S. recalls",
    description:
      "List the newest official U.S. recalls and public health alerts, newest first, optionally for one agency.",
    inputSchema: {
      type: "object",
      properties: {
        agency: AGENCY_PROP,
        limit: { type: "integer", minimum: 1, maximum: 30, description: "How many results (default 10)." },
      },
      additionalProperties: false,
    },
    annotations: { title: "Latest U.S. recalls", ...READ_ONLY },
  },
];

const INSTRUCTIONS =
  "Recall Desk provides official U.S. recall data from the CPSC, FDA and USDA-FSIS. Use search_recalls when someone asks whether a product, food or medicine has been recalled, and get_recall for the remedy steps. Give the person the Recall Desk page URL and the official notice link so they can confirm the affected models. No result does not prove a product is safe: say that no matching recall was found in these three agencies' data. Vehicle recalls (NHTSA) are not included. People who want to be alerted about future recalls of things they own can create a free desk on the site.";

type JsonRpcId = string | number | null;
type RpcResult = { jsonrpc: "2.0"; id: JsonRpcId; result: unknown };
type RpcError = { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string } };

const rpcError = (id: JsonRpcId, code: number, message: string): RpcError => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

/** A tool failure the model can read and correct, per the MCP spec. */
const toolError = (message: string) => ({ content: [{ type: "text", text: message }], isError: true });

function listResult(site: SiteCtx, items: Listed[], empty: string) {
  if (items.length === 0) return { content: [{ type: "text", text: empty }], structuredContent: { results: [] } };
  return {
    content: [{ type: "text", text: items.map((item) => recallLine(site, item)).join("\n") }],
    structuredContent: { results: items.map((item) => recallJson(site, item)) },
  };
}

/** "https://www.recalldesk.store/recalls/foo-cpsc-1.md?x" -> "foo-cpsc-1". */
export function slugFromIdOrUrl(input: string): string {
  let value = input.trim();
  const marker = value.indexOf("/recalls/");
  if (marker >= 0) value = value.slice(marker + "/recalls/".length);
  value = value.split(/[?#]/)[0] ?? value;
  return value.replace(/\.md$/, "").replace(/\/+$/, "");
}

async function callTool(ctx: ActionCtx, site: SiteCtx, name: string, args: Record<string, unknown>) {
  const agency = typeof args.agency === "string" && isLiveSource(args.agency) ? args.agency : undefined;
  if (name === "search_recalls") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (query.length < 2) return toolError("query must be at least 2 characters: a product, brand or model.");
    const status =
      args.status === "active" || args.status === "expanded" || args.status === "closed" ? args.status : undefined;
    const items: Listed[] = await ctx.runQuery(internal.site.data.search, {
      query,
      source: agency,
      status,
      limit: clampInt(args.limit, 8, 1, 20),
    });
    return listResult(
      site,
      items,
      `No recall matching "${query}" was found in CPSC, FDA or USDA-FSIS data. That is not proof the product is safe; try a brand name or a shorter product name. Vehicle recalls are not covered here.`,
    );
  }
  if (name === "latest_recalls") {
    const items: Listed[] = await ctx.runQuery(internal.site.data.latest, {
      source: agency,
      limit: clampInt(args.limit, 10, 1, 30),
    });
    return listResult(site, items, "No recalls are available right now.");
  }
  if (name === "get_recall") {
    const slug = typeof args.id === "string" ? slugFromIdOrUrl(args.id) : "";
    if (slug === "") return toolError("id is required: the id from search_recalls, or a Recall Desk recall URL.");
    let page = await ctx.runQuery(internal.site.data.pageBySlug, { slug });
    if (page === null) {
      const moved: string | null = await ctx.runQuery(internal.site.data.currentSlugFor, { slug });
      if (moved !== null) page = await ctx.runQuery(internal.site.data.pageBySlug, { slug: moved });
    }
    if (page === null) return toolError(`No recall has the id "${slug}". Use search_recalls to find it.`);
    return {
      content: [{ type: "text", text: recallMarkdown(site, page.slug, page.recall) }],
      structuredContent: recallJson(site, { slug: page.slug, recall: page.recall }),
    };
  }
  return null;
}

async function handleMessage(
  ctx: ActionCtx,
  site: SiteCtx,
  message: unknown,
): Promise<RpcResult | RpcError | null> {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return rpcError(null, -32600, "Invalid request");
  }
  const msg = message as Record<string, unknown>;
  const hasId = typeof msg.id === "string" || typeof msg.id === "number";
  const id: JsonRpcId = hasId ? (msg.id as string | number) : null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    // A response to a request we never sent, or malformed input.
    return hasId && msg.method === undefined ? null : rpcError(id, -32600, "Invalid request");
  }
  // Notifications get no response.
  if (!hasId) return null;
  const params = (typeof msg.params === "object" && msg.params !== null ? msg.params : {}) as Record<string, unknown>;
  const ok = (result: unknown): RpcResult => ({ jsonrpc: "2.0", id, result });

  switch (msg.method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok({
        protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "recall-desk", title: "Recall Desk", version: SERVER_VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const args = (typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {}) as Record<string, unknown>;
      try {
        const result = await callTool(ctx, site, name, args);
        if (result === null) return rpcError(id, -32602, `Unknown tool: ${name}`);
        return ok(result);
      } catch (error) {
        console.error(`mcp tool ${name} failed: ${String(error).slice(0, 300)}`);
        return ok(toolError("The recall lookup failed. Try again in a moment."));
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

/**
 * Whether a GET to the MCP address gets the page about the server (true) or
 * the 405 (false).
 *
 * This server opens no stream, so a client that asks for one gets the 405 the
 * MCP spec names. Anyone who can take HTML gets the page, and that includes a
 * visitor with no stated preference (`Accept: * / *`, or no Accept header):
 * the address is in the sitemap, and a crawler told to read it must not get
 * an error. A client that asks only for something else, JSON for example,
 * still gets the 405.
 */
export function mcpGetShowsPage(acceptHeader: string | null): boolean {
  const ranges = (acceptHeader ?? "")
    .toLowerCase()
    .split(",")
    .map((part) => part.split(";")[0].trim())
    .filter(Boolean);
  if (ranges.includes("text/event-stream")) return false;
  if (ranges.length === 0) return true;
  return ranges.some(
    (range) => range === "text/html" || range === "application/xhtml+xml" || range === "text/*" || range === "*/*",
  );
}

export const MCP_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": LIMIT_HEADER_NAMES,
  "Access-Control-Max-Age": "86400",
};

export async function handleMcpPost(ctx: ActionCtx, site: SiteCtx, req: Request): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...MCP_CORS },
    });
  let payload: unknown;
  try {
    const text = await req.text();
    if (text.length > 100_000) return json(rpcError(null, -32600, "Request too large"), 413);
    payload = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  if (Array.isArray(payload)) {
    if (payload.length === 0 || payload.length > 20) return json(rpcError(null, -32600, "Invalid batch"), 400);
    const out: Array<RpcResult | RpcError> = [];
    for (const message of payload) {
      const response = await handleMessage(ctx, site, message);
      if (response !== null) out.push(response);
    }
    return out.length === 0 ? new Response(null, { status: 202, headers: MCP_CORS }) : json(out);
  }
  const response = await handleMessage(ctx, site, payload);
  return response === null ? new Response(null, { status: 202, headers: MCP_CORS }) : json(response);
}
