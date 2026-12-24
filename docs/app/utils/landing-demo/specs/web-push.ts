import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "web-push",
  "type": "code-result",
  "label": "Node · Database",
  "summary": "Ada turns notifications on in a browser. A build finishes, and the server sends one message to each device of Ada.",
  "files": [
    {
      "path": "server/api/builds.post.ts",
      "code": "import { webPush } from 'vite-hub/web-push'\nimport { defineEventHandler } from 'vite-hub/server'\n\nexport default defineEventHandler(async (event) => {\n  const [error, report] = await webPush.send({ to: { user: 'ada' }, title: 'Build finished' }, { event })\n  if (error) throw error\n  return report\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { auth: true, webPush: true },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ auth: true, webPush: true })],\n})"
  },
  "code": [
    {
      "path": "server/api/builds.post.ts",
      "lines": [
        "export default defineEventHandler(async (event) => {",
        "  const [error, report] = await webPush.send({ to: { user: 'ada' }, title: 'Build finished' }, { event })",
        "  if (error) throw error",
        "  return report",
        "})"
      ]
    }
  ],
  "rows": [
    {
      "id": "subscribe",
      "req": "webPush.subscribe()",
      "who": "Browser",
      "status": "on",
      "tone": "ok",
      "body": "The browser asks Ada for permission.",
      "note": "ViteHub makes the keys and saves the browser."
    },
    {
      "id": "send",
      "req": "POST /api/builds",
      "who": "Server",
      "status": "200",
      "tone": "ok",
      "body": "sent: 2  ·  gone: 0  ·  failed: 0",
      "note": "The laptop and the phone of Ada both get it."
    },
    {
      "id": "show",
      "req": "Notification",
      "who": "Browser",
      "body": "Build finished",
      "note": "It appears with the page closed."
    }
  ],
  "steps": [
    {
      "line": [0],
      "show": "subscribe",
      "hot": "subscribe"
    },
    {
      "line": [1],
      "show": "send",
      "hot": "send"
    },
    {
      "line": [2, 3],
      "show": "show",
      "hot": "show"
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
