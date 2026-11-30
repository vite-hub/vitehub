// The kv landing demo. Ported from the landing preview (preview/demos/kv.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Edge: kv.get('settings') returns null before any value is saved.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "kv",
  "type": "code-result",
  "label": "Node · fs-lite",
  "summary": "A GET before any save returns null. A PUT saves { theme: 'dark' } under settings. The next GET reads it back.",
  "files": [
    {
      "path": "server/api/settings.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { kv } from 'vite-hub/kv'\n\n// Read the value saved under \"settings\"\nexport default defineEventHandler(async () => {\n  const [error, settings] = await kv.get('settings')\n  if (error) throw error\n  return settings\n})"
    },
    {
      "path": "server/api/settings.put.ts",
      "code": "import { defineEventHandler, readBody } from 'h3'\nimport { kv } from 'vite-hub/kv'\n\n// Save the request body under \"settings\"\nexport default defineEventHandler(async (event) => {\n  const settings = await readBody(event)\n  const [error] = await kv.set('settings', settings)\n  if (error) throw error\n  return { ok: true }\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { host: 'node', kv: true },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ host: 'node', kv: true }), nitro()],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ host: 'node', kv: true })],\n})"
  },
  "code": [
    {
      "path": "server/api/settings.get.ts",
      "lines": [
        "const [error, settings] = await kv.get('settings')",
        "if (error) throw error",
        "return settings"
      ]
    },
    {
      "path": "server/api/settings.put.ts",
      "lines": [
        "const settings = await readBody(event)",
        "const [error] = await kv.set('settings', settings)",
        "return { ok: true }"
      ]
    }
  ],
  "rows": [
    {
      "id": "get1",
      "req": "GET /api/settings",
      "status": "200",
      "body": "null",
      "note": "Nothing saved under settings yet."
    },
    {
      "id": "put",
      "req": "PUT /api/settings",
      "status": "200",
      "tone": "ok",
      "body": "{ \"theme\": \"dark\" }  →  { \"ok\": true }"
    },
    {
      "id": "get2",
      "req": "GET /api/settings",
      "status": "200",
      "tone": "ok",
      "body": "{ \"theme\": \"dark\" }"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "get1",
      "hot": "get1"
    },
    {
      "at": 1300,
      "line": 2,
      "hot": "get1"
    },
    {
      "at": 2300,
      "line": [
        3,
        4
      ],
      "show": "put",
      "hot": "put"
    },
    {
      "at": 3300,
      "line": 5,
      "hot": "put"
    },
    {
      "at": 4300,
      "line": [
        0,
        2
      ],
      "show": "get2",
      "hot": "get2"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "fs-lite, Redis, or Postgres"
    ],
    [
      "Cloudflare",
      "Workers KV"
    ],
    [
      "Vercel",
      "Upstash"
    ],
    [
      "Netlify",
      "Upstash or Redis"
    ],
    [
      "Deno",
      "Deno KV"
    ]
  ],
  "off": []
};

export default spec;
