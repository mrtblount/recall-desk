import { httpRouter } from "convex/server";
import { registerRoutes as registerStripeRoutes } from "@convex-dev/stripe";
import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { auth } from "./auth";
import { agentmail } from "./email";
import { registerSiteRoutes, registerStaticSite } from "./site/routes";

const http = httpRouter();

// Exact app routes (auth, webhooks) get registered here, ABOVE the static
// catch-all. Exact routes win over the catch-all, so adding them later never
// changes their URLs.

// Convex Auth: /.well-known/openid-configuration + /.well-known/jwks.json —
// these MUST live at the deployment root (the whole reason for app-owned
// root routing, decided Session 0).
auth.addHttpRoutes(http);

// AgentMail inbound webhook: svix-verified by the component, deduped by
// event_id; our routing callback runs via the component's callback pool.
http.route({
  path: "/agentmail/webhook",
  method: "POST",
  handler: httpAction(async (ctx, req) =>
    // @agentmail/convex 0.1.0 types against convex ^1.24 (runMutation had no
    // options arg); on 1.45 the ctx type differs. Known compat issue — the
    // cast is confined to this one call; runtime is unaffected.
    agentmail.handleWebhook(ctx as unknown as Parameters<typeof agentmail.handleWebhook>[0], req),
  ),
});

// Stripe webhooks: the component verifies the signature, dedupes by event
// id and mirrors customers/subscriptions into its tables. Plans are read
// from those tables (convex/billing.ts), so there is no handler code here.
registerStripeRoutes(http, components.stripe, { webhookPath: "/stripe/webhook" });

// Server-rendered public surface: recall pages, hubs, sitemap, robots.txt,
// llms.txt, feeds, the JSON API and the MCP endpoint. Exact paths and
// longer prefixes win over the static catch-all below.
registerSiteRoutes(http);

// Static site, LAST: the Vite build (the React app) from the deployment
// root, served by the static-hosting component's handler. The app routes by
// URL fragment only, so an unknown path is a real 404 rather than a second
// copy of the home page. registerStaticSite wraps that handler so the home
// page can answer agents in markdown and a 404 comes back in the form the
// caller asked for; never call registerStaticRoutes here as well.
registerStaticSite(http);

export default http;
