// The logs landing demo. Ported from the landing preview (preview/demos/logs.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// local retention is temporary, so old events go away.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "logs",
  "type": "code-result",
  "label": "vite dev · local capture",
  "summary": "GET /api/status adds a message and an environment to its request event. The event shows in the Console Explorer and in vitehub logs list. Local events are kept for a short time only.",
  "files": [
    {
      "path": "server/api/status.get.ts",
      "code": "import { useLogger } from 'evlog/nitro/v3'\nimport { defineHandler } from 'h3'\n\nexport default defineHandler((event) => {\n  useLogger(event).set({ message: 'Status checked', deployment: { environment: 'development' } })\n  return { ok: true }\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { logs: { source: './server/logs.ts' } },\n  $development: {\n    vitehub: { logs: true },\n  },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig(({ command }) => ({\n  plugins: [\n    vitehub({\n      logs: command === 'serve' ? true : { source: './server/logs.ts' },\n    }),\n    nitro(),\n  ],\n}))",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig(({ command }) => ({\n  plugins: [\n    vitehub({\n      logs: command === 'serve' ? true : { source: './server/logs.ts' },\n    }),\n  ],\n}))"
  },
  "code": [
    {
      "path": "server/api/status.get.ts",
      "lines": [
        "useLogger(event).set({ message: 'Status checked', deployment: { environment: 'development' } })",
        "return { ok: true }"
      ]
    }
  ],
  "rows": [
    {
      "id": "req",
      "who": "09:21:43",
      "req": "GET /api/status",
      "status": "running"
    },
    {
      "id": "cli",
      "who": "CLI",
      "req": "vitehub logs list --json",
      "status": "ok",
      "tone": "ok",
      "body": "1 event · Status checked",
      "note": "Local events are kept for a short time only."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 1,
      "show": "req",
      "hot": "req"
    },
    {
      "at": 1400,
      "line": 0,
      "hot": "req",
      "set": {
        "req": {
          "status": "200",
          "tone": "ok",
          "body": "message: Status checked · deployment.environment: development"
        }
      }
    },
    {
      "at": 3000,
      "show": "cli",
      "hot": "cli"
    }
  ],
  "hosts": [
    [
      "vite dev",
      "local capture"
    ],
    [
      "Existing backend",
      "read in place"
    ]
  ],
  "off": []
};

export default spec;
