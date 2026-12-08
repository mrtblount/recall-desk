import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { FREE_ITEM_LIMIT, PLUS_ITEM_LIMIT, PLUS_PRICE_USD } from './convex/plans.ts'

/** index.html states the plan numbers (meta description, structured data,
 * no-JavaScript copy). They are filled in from convex/plans.ts at build time
 * so the static shell can never disagree with what the server enforces. */
function planNumbers(): Plugin {
  const values: Record<string, string> = {
    FREE_ITEM_LIMIT: String(FREE_ITEM_LIMIT),
    PLUS_ITEM_LIMIT: PLUS_ITEM_LIMIT.toLocaleString('en-US'),
    PLUS_MONTHLY: String(PLUS_PRICE_USD.monthly),
    PLUS_YEARLY: String(PLUS_PRICE_USD.yearly),
  }
  return {
    name: 'recall-desk-plan-numbers',
    transformIndexHtml(html) {
      return html.replace(/%([A-Z_]+)%/g, (whole, key: string) => values[key] ?? whole)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), planNumbers()],
})
