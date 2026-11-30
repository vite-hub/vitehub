// The channels landing demo. Ported from the landing preview (preview/demos/channels.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Slack sends the same delivery twice: the duplicate is dropped and does not run again
import type { ChatSpec } from "../types";

const spec: ChatSpec = {
  "key": "channels",
  "type": "chat",
  "label": "Node · Slack",
  "summary": "Ada asks about order 8812 in Slack. ViteHub checks the signature and stores the delivery. A repeat of the same delivery is dropped. The support Agent answers in the thread.",
  "files": [
    {
      "path": "server/channels/slack.ts",
      "code": "import { createSlackAdapter } from '@chat-adapter/slack'\nimport { slack } from 'vite-hub/channels/adapters'\nimport { defineChannel } from 'vite-hub/channels'\n\n// The Agent that lists \"slack\" answers its messages.\nexport default defineChannel({\n  adapter: slack({ adapter: createSlackAdapter() }),\n})"
    },
    {
      "path": "server/agents/support.ts",
      "code": "import { defineAgent } from 'vite-hub/agent'\n\nexport default defineAgent({\n  channels: ['slack'],\n  driver: { model: 'openai/gpt-5.1-mini' },\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { queue: true },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ queue: true }), nitro()],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ queue: true })],\n})"
  },
  "code": [
    {
      "path": "server/channels/slack.ts",
      "lines": [
        "export default defineChannel({",
        "  adapter: slack({ adapter: createSlackAdapter() }),",
        "})"
      ]
    },
    {
      "path": "server/agents/support.ts",
      "lines": [
        "  channels: ['slack'],",
        "  driver: { model: 'openai/gpt-5.1-mini' },"
      ]
    }
  ],
  "messages": [
    {
      "id": "ask",
      "role": "user",
      "who": "Slack · #support · ada",
      "text": "Where is order 8812?"
    },
    {
      "id": "in",
      "role": "tool",
      "name": "webhook · slack",
      "input": "signature checked · delivery stored",
      "status": "ok",
      "tone": "ok"
    },
    {
      "id": "dup",
      "role": "tool",
      "name": "webhook · slack",
      "input": "same delivery ID, sent again",
      "status": "dropped",
      "tone": "err",
      "output": "duplicate, not run twice"
    },
    {
      "id": "reply",
      "role": "agent",
      "who": "support",
      "text": "Looking at order 8812 now. I will reply in this thread."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 1,
      "show": "ask",
      "hot": "ask"
    },
    {
      "at": 1500,
      "line": [
        0,
        1,
        2
      ],
      "show": "in",
      "hot": "in"
    },
    {
      "at": 2900,
      "line": 1,
      "show": "dup",
      "hot": "dup"
    },
    {
      "at": 4300,
      "line": [
        3,
        4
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
    ]
  ],
  "off": []
};

export default spec;
