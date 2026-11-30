// The rate-limit landing demo. Ported from the landing preview (preview/demos/rate-limit.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// The third upload in one minute from 203.0.113.7 gets 429.
import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "rate-limit",
  "type": "rule",
  "label": "Node · memory",
  "summary": "203.0.113.7 uploads twice and the third upload in the same minute gets 429. Another client, 198.51.100.4, has its own count and gets 200.",
  "files": [
    {
      "path": "server/api/upload.post.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { requireRateLimit } from 'vite-hub/rate-limit'\n\n// 2 requests a minute for each client.\n// The third gets a 429 error.\nexport default defineEventHandler(async (event) => {\n  await requireRateLimit(event, 'image-upload', {\n    limit: 2,\n    window: '1m',\n  })\n  return { ok: true }\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    // On Node, counts stay in memory. Turn on shared KV to share them.\n    rateLimit: true,\n  },\n})",
    "nitro": "import { vitehub } from 'vite-hub'\nimport { defineConfig } from 'vite'\nimport { nitro } from 'nitro/vite'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // On Node, counts stay in memory. Turn on shared KV to share them.\n      rateLimit: true,\n    }),\n    nitro(),\n  ],\n})",
    "vite": "import { vitehub } from 'vite-hub'\nimport { defineConfig } from 'vite'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // On Node, counts stay in memory. Turn on shared KV to share them.\n      rateLimit: true,\n    }),\n  ],\n})"
  },
  "code": [
    {
      "path": "server/api/upload.post.ts",
      "lines": [
        "await requireRateLimit(event, 'image-upload', {",
        "limit: 2,",
        "window: '1m',",
        "})",
        "return { ok: true }"
      ]
    }
  ],
  "rows": [
    {
      "id": "a1",
      "req": "POST /api/upload · 203.0.113.7",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "1 of 2 this minute"
    },
    {
      "id": "a2",
      "req": "POST /api/upload · 203.0.113.7",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "2 of 2 this minute"
    },
    {
      "id": "a3",
      "req": "POST /api/upload · 203.0.113.7",
      "status": "429",
      "tone": "err",
      "verdict": "deny",
      "body": "Too Many Requests · try again after the window"
    },
    {
      "id": "b1",
      "req": "POST /api/upload · 198.51.100.4",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "1 of 2 · its own count"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        0,
        4
      ],
      "show": "a1",
      "hot": "a1"
    },
    {
      "at": 1300,
      "line": [
        0,
        4
      ],
      "show": "a2",
      "hot": "a2"
    },
    {
      "at": 2400,
      "line": [
        1,
        2
      ],
      "show": "a3",
      "hot": "a3"
    },
    {
      "at": 3700,
      "line": [
        0,
        4
      ],
      "show": "b1",
      "hot": "b1"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "memory, or KV"
    ],
    [
      "Cloudflare",
      "Cloudflare Rate Limiting"
    ],
    [
      "Vercel",
      "KV (Upstash)"
    ]
  ],
  "off": [
    "Netlify",
    "Deno"
  ]
};

export default spec;
