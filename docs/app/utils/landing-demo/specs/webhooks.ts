import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "webhooks",
  "type": "code-result",
  "label": "Node · local Queue",
  "summary": "Each comment updates the pending t3 delivery and restarts the 30-minute wait. The first attempt is 30 minutes after the last comment. The receiver answers 500, and the retry sends the same delivery id and gets 200.",
  "files": [
    {
      "path": "server/webhooks/t3.ts",
      "code": "import { defineWebhook } from 'vite-hub/webhooks'\n\n// One file is one webhook. The values are names of server variables.\nexport default defineWebhook({\n  url: 'T3_WEBHOOK_URL',\n  secret: 'T3_WEBHOOK_SECRET',\n  debounce: '30 minutes',\n})"
    },
    {
      "path": "server/comments.ts",
      "code": "import { defineComments } from 'vite-hub/comments'\nimport { sendWebhook } from 'vite-hub/webhooks'\n\n// 10 comments in 30 minutes give one delivery with the last body\nexport const comments = defineComments({\n  onComment: async ({ thread, message }) => {\n    const [error] = await sendWebhook('t3', { thread: thread.id, message: message.body }, { event: 'comments.comment' })\n    if (error) console.error(error)\n  },\n})"
    },
    {
      "path": ".env",
      "code": "T3_WEBHOOK_URL=https://example.com/hooks/vitehub\nT3_WEBHOOK_SECRET=..."
    }
  ],
  "code": [
    {
      "path": "server/webhooks/t3.ts",
      "lines": [
        "url: 'T3_WEBHOOK_URL',",
        "secret: 'T3_WEBHOOK_SECRET',",
        "debounce: '30 minutes',"
      ]
    },
    {
      "path": "server/comments.ts",
      "lines": [
        "const [error] = await sendWebhook('t3', { thread: thread.id, message: message.body }, { event: 'comments.comment' })"
      ]
    }
  ],
  "rows": [
    {
      "id": "events",
      "who": "10:01",
      "req": "1 comments.comment on thread 12",
      "status": "stored",
      "body": "due at 10:31"
    },
    {
      "id": "delivery",
      "who": "11:00",
      "req": "POST example.com/hooks/vitehub",
      "status": "500",
      "tone": "err",
      "body": "attempt 1 of 4"
    }
  ],
  "primaryFiles": {
    "events": "server/comments.ts"
  },
  "steps": [
    {
      "line": 3,
      "show": "events",
      "hot": "events"
    },
    {
      "line": 2,
      "set": {
        "events": {
          "who": "10:30",
          "req": "10 comments.comment on thread 12",
          "status": "stored",
          "tone": "ok",
          "body": "due at 11:00 · body of the 10th"
        }
      },
      "hot": "events"
    },
    {
      "line": [
        0,
        1
      ],
      "show": "delivery",
      "hot": "delivery"
    },
    {
      "line": 0,
      "set": {
        "delivery": {
          "who": "11:00:10",
          "status": "200",
          "tone": "ok",
          "body": "attempt 2 of 4 · x-vitehub-events: 10",
          "note": "Attempt 1 got 500. The retry sends the same delivery id."
        }
      },
      "hot": "delivery"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "local Queue",
      "needs configuration"
    ],
    [
      "Cloudflare",
      "Queues",
      "needs configuration"
    ],
    [
      "Vercel",
      "Vercel Queues",
      "needs configuration"
    ]
  ],
  "off": [
    "Netlify",
    "Deno"
  ]
};

export default spec;
