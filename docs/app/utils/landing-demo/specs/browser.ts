// The browser landing demo. Ported from the landing preview (preview/demos/browser.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// On a host without Browser Run, runBrowser() returns BROWSER_UNAVAILABLE
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "browser",
  "type": "code-result",
  "label": "Cloudflare · Browser Run",
  "summary": "The page-html Browser opens https://example.com on Cloudflare and returns the rendered HTML. The same call on the Node host returns BROWSER_UNAVAILABLE.",
  "files": [
    {
      "path": "server/browsers/page-html.ts",
      "code": "import { defineBrowser } from 'vite-hub/browser'\n\n// Returns the HTML of a page after it renders\nexport default defineBrowser(async (\n  input: { url: string },\n  { browser },\n) => {\n  return await browser.content(input.url)\n})"
    },
    {
      "path": "server/api/page-html.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'h3'\nimport * as v from 'valibot'\nimport { runBrowser } from 'vite-hub/browser'\nimport { toResponse } from 'vite-hub/runtime'\n\n// Run the page-html file by its name\nexport default defineEventHandler(async (event) => {\n  const input = await readValidatedBody(event, body => v.parse(v.object({ url: v.string() }), body))\n  const [error, html] = await runBrowser('page-html', input)\n  if (error) return toResponse(error)\n  return html\n})"
    }
  ],
  "config": {
    "nuxt": "// Adds the Cloudflare browser setting for you\n\nexport default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { host: 'cloudflare', browser: true },\n})",
    "nitro": "import { defineConfig } from 'vite'\nimport { nitro } from 'nitro/vite'\nimport { vitehub } from 'vite-hub'\n\n// Adds the Cloudflare browser setting for you\nexport default defineConfig({\n  plugins: [\n    vitehub({ host: 'cloudflare', browser: true }),\n    nitro(),\n  ],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\n// Adds the Cloudflare browser setting for you\nexport default defineConfig({\n  plugins: [\n    vitehub({ host: 'cloudflare', browser: true }),\n  ],\n})"
  },
  "code": [
    {
      "path": "server/browsers/page-html.ts",
      "lines": [
        "return await browser.content(input.url)"
      ]
    },
    {
      "path": "server/api/page-html.post.ts",
      "lines": [
        "const [error, html] = await runBrowser('page-html', input)",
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
      "req": "POST /api/page-html · example.com",
      "status": "error",
      "tone": "err",
      "body": "BROWSER_UNAVAILABLE",
      "note": "Browser Definitions need the Cloudflare host."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 1,
      "show": "ok",
      "hot": "ok"
    },
    {
      "at": 1500,
      "line": 0,
      "hot": "ok"
    },
    {
      "at": 2700,
      "line": 3,
      "hot": "ok"
    },
    {
      "at": 3900,
      "line": [
        1,
        2
      ],
      "show": "node",
      "hot": "node"
    }
  ],
  "hosts": [
    [
      "Cloudflare",
      "Browser Run"
    ]
  ],
  "off": [
    "Node",
    "Vercel",
    "Netlify",
    "Deno"
  ]
};

export default spec;
