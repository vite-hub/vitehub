import type { ChatSpec } from "../types";

const spec: ChatSpec = {
  "key": "agents",
  "type": "chat",
  "label": "Node · GitHub App",
  "summary": "A GitHub App delivery starts the Agent when pull request #48 opens. The demo shows a sample reply in the pull request conversation.",
  "files": [
    {
      "path": "server/agents/review.ts",
      "code": "import { codexDriver, defineAgent } from \"vite-hub/agent\"\nimport { github } from \"vite-hub/channels/adapters\"\n\nexport default defineAgent({\n  description: \"Reviews pull requests.\",\n  channels: {\n    github: github({\n      app: true,\n      pullRequest: { reconcile: { events: [\"opened\"] } },\n    }),\n  },\n  driver: codexDriver(),\n  workspace: { mode: \"write\" },\n})"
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
        "      app: true,",
        "      pullRequest: { reconcile: { events: [\"opened\"] } },",
        "  driver: codexDriver(),",
        "  workspace: { mode: \"write\" },",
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
      "id": "reply",
      "role": "agent",
      "who": "review · sample comment",
      "text": "Please add a test for submitting the form with an empty email."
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
      "Codex Driver example"
    ]
  ],
  "off": []
};

export default spec;
