import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "analytics",
  "type": "code-result",
  "label": "Node · Database",
  "summary": "A visitor opens the pricing page and pays for an order. Both events are in the app's Database, and the CLI counts them.",
  "files": [
    {
      "path": "server/api/orders.post.ts",
      "code": "import { analytics } from 'vite-hub/analytics'\nimport { defineEventHandler } from 'vite-hub/server'\n\nexport default defineEventHandler(async (event) => {\n  await analytics.track('order_paid', { plan: 'pro' }, { event })\n  return { ok: true }\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { analytics: true },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ analytics: true })],\n})"
  },
  "code": [
    {
      "path": "server/api/orders.post.ts",
      "lines": [
        "export default defineEventHandler(async (event) => {",
        "  await analytics.track('order_paid', { plan: 'pro' }, { event })",
        "  return { ok: true }",
        "})"
      ]
    }
  ],
  "rows": [
    {
      "id": "view",
      "req": "Open /pricing",
      "who": "Browser",
      "status": "204",
      "tone": "ok",
      "body": "pageview  ·  path: /pricing",
      "note": "Recorded without code. No cookie is set."
    },
    {
      "id": "order",
      "req": "POST /api/orders",
      "who": "Browser",
      "status": "200",
      "tone": "ok",
      "body": "order_paid  ·  plan: pro",
      "note": "The route adds the page, device, and daily visitor."
    },
    {
      "id": "read",
      "req": "vitehub analytics funnel --steps pageview --steps order_paid",
      "body": "pageview 1  ·  order_paid 1",
      "note": "The same visitor did both."
    }
  ],
  "steps": [
    {
      "line": [0],
      "show": "view",
      "hot": "view"
    },
    {
      "line": [1, 2],
      "show": "order",
      "hot": "order"
    },
    {
      "line": [1],
      "show": "read",
      "hot": "read"
    }
  ],
  "hosts": [
    ["Node", "SQLite or Postgres"],
    ["Cloudflare", "D1"],
    ["Vercel, Netlify", "libSQL or Postgres"],
    ["Deno", "libSQL or Postgres"]
  ],
  "off": []
};

export default spec;
