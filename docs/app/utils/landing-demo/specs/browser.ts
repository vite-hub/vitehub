import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "browser",
  "type": "code-result",
  "label": "Cloudflare · Browser Run",
  "summary": "The page-html Browser renders https://example.com on Cloudflare. The same request fails with BROWSER_UNAVAILABLE on a Node build with Browser turned off.",
  "files": [
    {
      "path": "server/browsers/page-html.ts",
      "code": "import { defineBrowser } from 'vite-hub/browser'\n\n// Returns the HTML of a page after it renders\nexport default defineBrowser({\n  run: async (input: { url: string }, { browser }) => {\n    const [error, html] = await browser.content(input.url)\n    if (error) throw error\n    return html\n  },\n})"
    },
    {
      "path": "server/api/page-html.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'vite-hub/server'\nimport * as v from 'valibot'\nimport { useBrowser } from 'vite-hub/browser'\nimport { toResponse } from 'vite-hub/runtime'\n\n// Restrict this one-shot demo to its fixed target\nexport default defineEventHandler(async (event) => {\n  const input = await readValidatedBody(event, body => v.parse(v.object({ url: v.literal('https://example.com') }), body))\n  const [error, html] = await useBrowser('page-html').run(input)\n  if (error) return toResponse(error)\n  return html\n})"
    }
  ],
  "config": {
    "nuxt": "// Adds the Cloudflare browser setting for you\n\nexport default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { host: 'cloudflare', browser: true },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\n// Adds the Cloudflare browser setting for you\nexport default defineConfig({\n  plugins: [\n    vitehub({ host: 'cloudflare', browser: true }),\n  ],\n})"
  },
  "code": [
    {
      "path": "server/browsers/page-html.ts",
      "lines": [
        "const [error, html] = await browser.content(input.url)"
      ]
    },
    {
      "path": "server/api/page-html.post.ts",
      "lines": [
        "const [error, html] = await useBrowser('page-html').run(input)",
        "if (error) return toResponse(error)",
        "return html"
      ]
    }
  ],
  "rows": [
    {
      "id": "ok",
      "who": "cloudflare",
      "req": "POST /api/page-html · example.com",
      "status": "200",
      "tone": "ok",
      "body": "<!doctype html>…<h1>Example Domain</h1>…"
    },
    {
      "id": "node",
      "who": "node",
      "req": "POST /api/page-html",
      "status": "unavailable",
      "tone": "err",
      "body": "BROWSER_UNAVAILABLE",
      "note": "Build with host: 'node' and browser: false. To run the same code on Node, set browser: true and provide Chromium."
    }
  ],
  "primaryFiles": {
    "ok": "server/browsers/page-html.ts"
  },
  "steps": [
    {
      "line": 1,
      "show": "ok",
      "hot": "ok"
    },
    {
      "line": 0,
      "hot": "ok"
    },
    {
      "line": 3,
      "hot": "ok"
    },
    {
      "line": 1,
      "show": "node",
      "hot": "node"
    }
  ],
  "hosts": [
    [
      "Cloudflare",
      "Browser Run"
    ],
    [
      "Node, Docker",
      "local or remote Chromium"
    ],
    [
      "Vercel",
      "remote Chromium"
    ]
  ],
  "off": [
    "Netlify",
    "Deno"
  ]
};

export default spec;
