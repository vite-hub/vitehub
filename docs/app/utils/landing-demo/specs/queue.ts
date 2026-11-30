// The queue landing demo. Ported from the landing preview (preview/demos/queue.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Ben's job fails on attempt 1 and runs again with attempts = 2.
import type { QueueSpec } from "../types";

const spec: QueueSpec = {
  "key": "queue",
  "type": "queue",
  "label": "Node · local driver",
  "summary": "Each route returns as soon as the queue accepts the job. The consumer runs the three welcome emails later. Ben's job fails once and runs again with attempts 2.",
  "files": [
    {
      "path": "server/api/signup.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'h3'\nimport * as v from 'valibot'\nimport { sendQueue } from 'vite-hub/queue'\n\n// Returns when the queue accepts the job, before it runs\nexport default defineEventHandler(async (event) => {\n  const { email } = await readValidatedBody(event, body => v.parse(v.object({ email: v.string() }), body))\n  const [error, result] = await sendQueue('welcome-email', { email })\n  if (error) throw error\n  return result\n})"
    },
    {
      "path": "server/queues/welcome-email.ts",
      "code": "import { defineQueue } from 'vite-hub/queue'\n\n// The file name is the queue name.\n// This runs later, after the route replies.\nexport default defineQueue<{ email: string }>({\n  handler: async ({ payload, attempts }) => {\n    // Send the email here\n    console.log(payload.email, attempts)\n  },\n})"
    },
    {
      "path": "server/api/reminder.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'h3'\nimport * as v from 'valibot'\nimport { sendQueue } from 'vite-hub/queue'\n\n// Run the same job in 10 minutes\nexport default defineEventHandler(async (event) => {\n  const { email } = await readValidatedBody(event, body => v.parse(v.object({ email: v.string() }), body))\n  const [error, result] = await sendQueue('welcome-email', { email }, { delay: '10m' })\n  if (error) throw error\n  return result\n})"
    }
  ],
  "code": [
    {
      "path": "server/api/signup.post.ts",
      "lines": [
        "const [error, result] = await sendQueue('welcome-email', { email })",
        "if (error) throw error",
        "return result"
      ]
    },
    {
      "path": "server/queues/welcome-email.ts",
      "lines": [
        "export default defineQueue<{ email: string }>({",
        "  handler: async ({ payload, attempts }) => {",
        "    console.log(payload.email, attempts)",
        "  },",
        "})"
      ]
    }
  ],
  "scale": 0.5,
  "callLines": [
    0,
    2
  ],
  "runLines": [
    4,
    5
  ],
  "retryLines": [
    4
  ],
  "finalLines": [
    5
  ],
  "finalNote": [
    "ben · attempts 2",
    "ben retried"
  ],
  "heads": {
    "routes": [
      "sendQueue('welcome-email', …)",
      "sendQueue()"
    ],
    "queue": "welcome-email",
    "consumer": "queues/welcome-email.ts"
  },
  "routes": [
    {
      "path": "POST /api/signup",
      "y": -56
    },
    {
      "path": "POST /api/invite",
      "y": 0
    },
    {
      "path": "POST /api/reminder",
      "y": 56
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "local driver or Postgres"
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
    "Netlify",
    "Deno"
  ]
};

export default spec;
