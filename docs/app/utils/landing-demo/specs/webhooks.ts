// The webhooks landing demo. Ported from the landing preview (preview/demos/webhooks.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// The receiver answers 500 on attempt 1; the retry sends the same x-vitehub-delivery and gets 200.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "webhooks",
  "type": "code-result",
  "label": "Node · local Queue",
  "summary": "A comment stores one delivery for the t3 webhook. More comments in the next 30 minutes collapse into it. The receiver answers 500, and the retry sends the same delivery id and gets 200.",
  "files": [
    {
      "path": "server/webhooks/t3.ts",
      "code": "import { defineWebhook } from 'vite-hub/webhooks'\n\n// One file is one webhook. The values are names of server variables.\nexport default defineWebhook({\n  url: 'T3_WEBHOOK_URL',\n  secret: 'T3_WEBHOOK_SECRET',\n  debounce: '30 minutes',\n})"
    },
    {
      "path": "server/comments.ts",
      "code": "import { defineComments } from 'vite-hub/comments'\nimport { sendWebhook } from 'vite-hub/webhooks'\n\n// 10 comments in 30 minutes give one delivery with the last body\nexport const comments = defineComments({\n  onComment: async ({ thread, message }) => {\n    const [error] = await sendWebhook('t3', { thread: thread.id, message: message.body }, { event: 'comments.comment' })\n    if (error) console.error(error)\n  },\n})"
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
      "who": "10:00–10:30",
      "req": "1 comments.comment on thread 12",
      "status": "stored",
      "body": "debounce 30 minutes"
    },
    {
      "id": "delivery",
      "who": "10:30",
      "req": "POST example.com/hooks/vitehub",
      "status": "500",
      "tone": "err",
      "body": "attempt 1 of 4"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 3,
      "show": "events",
      "hot": "events"
    },
    {
      "at": 1400,
      "line": 2,
      "set": {
        "events": {
          "req": "10 comments.comment on thread 12",
          "status": "stored",
          "tone": "ok",
          "body": "1 delivery · body of the 10th"
        }
      },
      "hot": "events"
    },
    {
      "at": 2700,
      "line": [
        0,
        1
      ],
      "show": "delivery",
      "hot": "delivery"
    },
    {
      "at": 4000,
      "line": 0,
      "set": {
        "delivery": {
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
      "local Queue"
    ],
    [
      "Cloudflare",
      "Queues"
    ],
    [
      "Vercel",
      "Vercel Queues"
    ]
  ],
  "off": [
    "Netlify"
  ]
};

export default spec;
