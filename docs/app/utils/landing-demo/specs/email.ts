// The email landing demo. Ported from the landing preview (preview/demos/email.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A wrong address returns EMAIL_INVALID_MESSAGE; Email does not retry it
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "email",
  "type": "code-result",
  "label": "vite dev · outbox",
  "summary": "The welcome template renders with Ada's name. In vite dev the email goes to the outbox and nothing is sent. A wrong address returns EMAIL_INVALID_MESSAGE.",
  "files": [
    {
      "path": "server/api/welcome.post.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { email } from 'vite-hub/email'\n\nexport default defineEventHandler(async () => {\n  // Render server/emails/welcome.md. TypeScript checks `data` against the template.\n  const [error, sent] = await email.send({\n    template: 'welcome',\n    data: { user: { name: 'Ada' } },\n    from: 'verified-sender@example.com',\n    to: 'ada@example.com',\n  })\n  if (error) throw error\n  return sent\n})"
    },
    {
      "path": "server/emails/welcome.md",
      "code": "---\nsubject: Welcome, {{ data.user.name }}\n---\n\n# Welcome {{ data.user.name }}\n\nYour workspace is ready."
    }
  ],
  "config": {
    "nuxt": "import { env } from 'vite-hub/env'\n\nexport default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    // Resend sends the email\n    email: {\n      driver: 'resend',\n      // The server reads the key when it sends\n      options: {\n        apiKey: env({\n          secret: true,\n          source: env.source('RESEND_API_KEY'),\n        }),\n      },\n    },\n  },\n})",
    "nitro": "import { vitehub } from 'vite-hub'\nimport { env } from 'vite-hub/env'\nimport { defineConfig } from 'vite'\nimport { nitro } from 'nitro/vite'\n\nexport default defineConfig({\n  plugins: [vitehub({\n    host: 'node',\n    // Resend sends the email\n    email: {\n      driver: 'resend',\n      // The server reads the key when it sends\n      options: {\n        apiKey: env({\n          secret: true,\n          source: env.source('RESEND_API_KEY'),\n        }),\n      },\n    },\n  }), nitro()],\n})",
    "vite": "import { vitehub } from 'vite-hub'\nimport { env } from 'vite-hub/env'\nimport { defineConfig } from 'vite'\n\nexport default defineConfig({\n  plugins: [vitehub({\n    host: 'node',\n    // Resend sends the email\n    email: {\n      driver: 'resend',\n      // The server reads the key when it sends\n      options: {\n        apiKey: env({\n          secret: true,\n          source: env.source('RESEND_API_KEY'),\n        }),\n      },\n    },\n  })],\n})"
  },
  "code": [
    {
      "path": "server/api/welcome.post.ts",
      "lines": [
        "const [error, sent] = await email.send({",
        "  template: 'welcome',",
        "  data: { user: { name: 'Ada' } },",
        "  to: 'ada@example.com',",
        "})",
        "if (error) throw error"
      ]
    },
    {
      "path": "server/emails/welcome.md",
      "lines": [
        "subject: Welcome, {{ data.user.name }}",
        "# Welcome {{ data.user.name }}"
      ]
    }
  ],
  "rows": [
    {
      "id": "render",
      "req": "render server/emails/welcome.md",
      "status": "ok",
      "tone": "ok",
      "body": "Subject: Welcome, Ada"
    },
    {
      "id": "send",
      "req": "POST /api/welcome",
      "status": "200",
      "tone": "ok",
      "body": "outbox · to ada@example.com",
      "note": "vite dev keeps each email in the outbox and sends nothing."
    },
    {
      "id": "bad",
      "req": "POST /api/welcome · to: 'ada@'",
      "status": "error",
      "tone": "err",
      "body": "EMAIL_INVALID_MESSAGE · not retried"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        1,
        2,
        6,
        7
      ],
      "show": "render",
      "hot": "render"
    },
    {
      "at": 1700,
      "line": [
        0,
        3
      ],
      "show": "send",
      "hot": "send"
    },
    {
      "at": 3100,
      "line": [
        3,
        5
      ],
      "show": "bad",
      "hot": "bad"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Resend, SMTP, or custom"
    ],
    [
      "Cloudflare",
      "Cloudflare Email"
    ],
    [
      "Vercel",
      "Resend"
    ],
    [
      "Netlify",
      "Resend"
    ],
    [
      "Deno",
      "Resend"
    ]
  ],
  "off": []
};

export default spec;
