# Recall Desk

**You bought it. We watch it.** Recall Desk watches the U.S. federal recall feeds (CPSC, FDA, USDA-FSIS) against what you actually own, emails you the day something you have is recalled, and drafts the claim.

- **Live:** https://www.recalldesk.store
- **Recall board (no account):** https://www.recalldesk.store/recalls
- **API and MCP server (no key):** https://www.recalldesk.store/developers
- **Build log:** [hackathon.md](./hackathon.md)

The first version was built solo for the [Convex All Gas Hackathon](https://www.convex.dev/hackathons/all-gas) between Aug 30 and Sep 22, 2026; every commit up to that date was written for it, and the dated log is in `hackathon.md`. Work since then is the public launch: crawlable recall pages, the open API, plans and billing.

## What it does

1. **Add what you own.** A photo of a receipt (iPhone HEIC included), pasted order text, a typed-in item, or receipt emails forwarded to a private address. Pharmacy receipts are read down to the NDC.
2. **It watches for a match.** Every new recall is compared with your items: a deterministic prefilter on brand, model, UPC and drug code, then a model that has to give its reason. Alerts go out above 70% confidence.
3. **Claim your remedy.** The desk shows the steps the company requires, read from its own remedy page. On Plus, the claim email is drafted for you to review and send from your own address.

## For developers and agents

Every recall is public, with no key:

| | |
| --- | --- |
| Page | `https://www.recalldesk.store/recalls/{id}` |
| Markdown | the same address with `.md`, or `Accept: text/markdown` |
| JSON | `GET /api/v1/recalls?q=stroller&source=cpsc&limit=20`, `GET /api/v1/recalls/{id}` ([OpenAPI](https://www.recalldesk.store/openapi.json)) |
| MCP | `https://www.recalldesk.store/mcp` (streamable HTTP, no auth): `search_recalls`, `get_recall`, `latest_recalls` |
| Discovery | [`/llms.txt`](https://www.recalldesk.store/llms.txt), [`/sitemap.xml`](https://www.recalldesk.store/sitemap.xml), [`/feed.xml`](https://www.recalldesk.store/feed.xml) |

```bash
claude mcp add --transport http recall-desk https://www.recalldesk.store/mcp
```

## Plans

Free watches 10 items. Plus ($5 a month or $48 a year) watches up to 1,000 and drafts claim emails. The numbers live in [`convex/plans.ts`](./convex/plans.ts) and are enforced on the server in [`convex/billing.ts`](./convex/billing.ts); Stripe is the system of record.

## Stack

- [Convex](https://convex.dev): database, reactive queries, actions, crons, workpool, static hosting, and the HTTP actions that render every public page
- [Firecrawl](https://firecrawl.dev): crawls the recall feeds and the manufacturers' remedy portals
- [AgentMail](https://agentmail.to): sign-in codes, alerts, and receipts in by email
- [OpenAI](https://openai.com): receipt extraction, remedy-procedure extraction, match adjudication, claim drafting
- [Stripe](https://stripe.com) through `@convex-dev/stripe`: checkout, customer portal, subscription state from signed webhooks
- [heic-to](https://github.com/hoppergee/heic-to) (LGPL-3.0) converts iPhone HEIC photos to JPEG in the browser, loaded unmodified as a separate lazy chunk
- Vite + React + TypeScript

## Run it

```bash
npm install
npx convex dev      # provisions/attaches a dev deployment and writes .env.local
npm run dev         # Vite dev server
npm test            # vitest (convex-test for the backend)
npm run deploy:dev  # backend + site to the dev deployment
npm run deploy      # backend + site to production
```

Secrets live in `.env.local` (gitignored) and Convex environment variables; `convex/convex.config.ts` lists and documents each one. A deployment without `PUBLIC_ORIGIN` marks every page `noindex` and disallows crawling, so a dev deployment never competes with production. A deployment without the two Stripe secrets keeps everyone on Free and says Plus is not open yet.

One-time Stripe setup, after `STRIPE_SECRET_KEY` is set on a deployment:

```bash
npx convex run billing:checkStripeAccess    # which permissions the key has
npx convex run billing:setupStripe          # product, prices, billing portal (idempotent)
npx convex run billing:createWebhookEndpoint  # returns the signing secret for STRIPE_WEBHOOK_SECRET; never print it
```

## Status

Live (Dec 8, 2026): the public board with a page per recall, search, API and MCP; email sign-in; four ways to add items; matching with alerts; remedy checklists; Free and Plus plans with Stripe checkout; drafted claims that you send yourself. Vehicle recalls (NHTSA) are not covered yet. Sending claims from Recall Desk's own address stays limited to an owner allowlist.
