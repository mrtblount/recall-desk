# recalldesk.store → www redirect

Convex custom domains need a CNAME, which a bare root domain can't have, so the app is served at `www.recalldesk.store` (CNAME `convex.domains` + TXT `_convex_domains.www` = `tremendous-bullfrog-311`, both on Vercel DNS).

This folder is the Vercel project `recalldesk-apex-redirect`. It owns `recalldesk.store` and 308-redirects every path to the same path on `www`. Redeploy with `vercel deploy --prod` from this folder.
