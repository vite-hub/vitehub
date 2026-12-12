import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "compress",
  "type": "code-result",
  "label": "Node · brotli",
  "summary": "A GET with Accept-Encoding: br returns a brotli body and a weak ETag. A repeat GET with that ETag returns 304.",
  "files": [
    {
      "path": "server/api/report.get.ts",
      "code": "import { defineEventHandler } from 'vite-hub/server'\n\n// No compress code in the route.\n// ViteHub compresses the response.\nexport default defineEventHandler(() => {\n  return Array.from({ length: 200 }, (_, id) => ({ id }))\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { host: 'node', compress: true },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ host: 'node', compress: true })],\n})"
  },
  "code": [
    {
      "path": "server/api/report.get.ts",
      "lines": [
        "export default defineEventHandler(() => {",
        "  return Array.from({ length: 200 }, (_, id) => ({ id }))",
        "})"
      ]
    }
  ],
  "rows": [
    {
      "id": "first",
      "req": "GET /api/report",
      "who": "Accept-Encoding: br",
      "status": "200",
      "tone": "ok",
      "body": "content-encoding: br  ·  etag: W/\"…\"",
      "note": "The body is much smaller than the JSON."
    },
    {
      "id": "repeat",
      "req": "GET /api/report",
      "who": "If-None-Match: W/\"…\"",
      "status": "304",
      "tone": "ok",
      "body": "no body",
      "note": "The ETag matches, so ViteHub sends no body."
    }
  ],
  "steps": [
    {
      "line": [0, 1],
      "show": "first",
      "hot": "first"
    },
    {
      "line": 2,
      "show": "repeat",
      "hot": "repeat"
    }
  ],
  "hosts": [
    ["Node, Docker", "Server: zstd, brotli, gzip"],
    ["Cloudflare", "Host edge"],
    ["Vercel", "Host edge"],
    ["Netlify", "Host edge"],
    ["Deno", "Host edge"]
  ],
  "off": []
};

export default spec;
