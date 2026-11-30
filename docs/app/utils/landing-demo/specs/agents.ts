// The agents landing demo. Ported from the landing preview (preview/demos/agents.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A call to a server feature that is not in capabilities is denied.
import type { ChatSpec } from "../types";

const spec: ChatSpec = {
  "key": "agents",
  "type": "chat",
  "label": "GitHub · pull request",
  "summary": "Pull request #48 opens on GitHub. The review Agent opens the preview in the browser tool, is denied a Database call that is not in its capabilities, and posts a review.",
  "files": [
    {
      "path": "server/agents/review.ts",
      "code": "import { codexDriver, defineAgent } from \"vite-hub/agent\"\nimport { browser, kv } from \"vite-hub/agent/capabilities\"\nimport { github } from \"vite-hub/channels/adapters\"\n\nexport default defineAgent({\n  description: \"Reviews pull requests.\",\n  channels: {\n    github: github({ pullRequest: { reconcile: { events: [\"opened\"] } } }),\n  },\n  driver: codexDriver(),\n  workspace: { mode: \"write\" },\n  capabilities: [browser(), kv({ mode: \"write\" })],\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n})",
    "nitro": "import { defineConfig } from \"vite\"\nimport { nitro } from 'nitro/vite'\nimport { vitehub } from \"vite-hub\"\n\nexport default defineConfig({\n  plugins: [\n    vitehub(),\n    nitro(),\n  ],\n})",
    "vite": "import { defineConfig } from \"vite\"\nimport { vitehub } from \"vite-hub\"\n\nexport default defineConfig({\n  plugins: [vitehub()],\n})"
  },
  "code": [
    {
      "path": "server/agents/review.ts",
      "lines": [
        "export default defineAgent({",
        "  description: \"Reviews pull requests.\",",
        "  channels: {",
        "    github: github({ pullRequest: { reconcile: { events: [\"opened\"] } } }),",
        "  },",
        "  driver: codexDriver(),",
        "  workspace: { mode: \"write\" },",
        "  capabilities: [browser(), kv({ mode: \"write\" })],",
        "})"
      ]
    }
  ],
  "messages": [
    {
      "id": "pr",
      "role": "user",
      "who": "GitHub · lumen/web",
      "text": "Pull request #48 opened: Add the signup form"
    },
    {
      "id": "browser",
      "role": "tool",
      "name": "browser",
      "input": "open the preview of #48",
      "status": "ok",
      "tone": "ok",
      "output": "page loaded"
    },
    {
      "id": "db",
      "role": "tool",
      "name": "database",
      "input": "read the users table",
      "status": "denied",
      "tone": "err",
      "output": "not in capabilities"
    },
    {
      "id": "reply",
      "role": "agent",
      "who": "review",
      "text": "Reviewed #48. One comment on src/pages/signup.vue."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        2,
        3,
        4
      ],
      "show": "pr",
      "hot": "pr"
    },
    {
      "at": 1500,
      "line": 7,
      "show": "browser",
      "hot": "browser"
    },
    {
      "at": 2900,
      "line": 7,
      "show": "db",
      "hot": "db"
    },
    {
      "at": 4300,
      "line": [
        5,
        6
      ],
      "show": "reply",
      "hot": "reply"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Nitro"
    ],
    [
      "Cloudflare",
      "Nitro"
    ],
    [
      "Vercel",
      "Nitro"
    ],
    [
      "Netlify",
      "Nitro"
    ],
    [
      "Deno",
      "Nitro"
    ]
  ],
  "off": []
};

export default spec;
