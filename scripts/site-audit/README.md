# Site audit

Two read-only checks of the public site. Neither changes anything.

## Every page, as a crawler reads it

```sh
python3 -I scripts/site-audit/seo_audit.py https://www.recalldesk.store
```

Fetches every URL in the sitemap (ten at a time, about two minutes) and
reports: status codes, canonical addresses, title and description length and
duplicates, heading order, link-preview tags, structured data, images
without sizes, links to pages that are not 200, and pages nothing links to.
The same rules are pinned per page type in `convex/siteSeo.test.ts`.

Run it against the dev site too (`https://<dev>.convex.site`); every page
there is reported as `noindex`, which is by design.

## Nothing wider than a phone's screen

```sh
node scripts/site-audit/webkit_overflow.cjs <path-to-playwright-core> https://www.recalldesk.store / /recalls /pricing
```

Loads each path in WebKit (Safari's engine) at 320, 375, 393, 402 and 430px
and reports anything that makes the page wider than the screen or lets it be
panned sideways. It needs a `playwright-core` package and Playwright's WebKit
build; it is not a dependency of this project.
