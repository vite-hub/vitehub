import type { QueueSpec } from "../types";

const spec: QueueSpec = {
  "key": "queue",
  "type": "queue",
  "label": "Node · local driver",
  "summary": "Each route returns when the queue accepts the job. Playback compresses the reminder's 10-minute delay and simulates a failure on Ben's first attempt. The sample consumer logs the payload instead of sending email.",
  "files": [
    {
      "path": "server/api/signup.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'vite-hub/server'\nimport * as v from 'valibot'\nimport { useQueue } from 'vite-hub/queue'\n\n// Returns when the queue accepts the job, before it runs\nexport default defineEventHandler(async (event) => {\n  const { email } = await readValidatedBody(event, body => v.parse(v.object({ email: v.string() }), body))\n  const [error, result] = await useQueue('welcome-email').send({ email })\n  if (error) throw error\n  return result\n})"
    },
    {
      "path": "server/queues/welcome-email.ts",
      "code": "import { defineQueue } from 'vite-hub/queue'\n\n// The file name is the queue name.\n// This runs later, after the route replies.\nexport default defineQueue<{ email: string }>({\n  handler: async ({ payload, attempts }) => {\n    // Send the email here\n    console.log(payload.email, attempts)\n  },\n})"
    },
    {
      "path": "server/api/reminder.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'vite-hub/server'\nimport * as v from 'valibot'\nimport { useQueue } from 'vite-hub/queue'\n\n// Run the same job in 10 minutes\nexport default defineEventHandler(async (event) => {\n  const { email } = await readValidatedBody(event, body => v.parse(v.object({ email: v.string() }), body))\n  const [error, result] = await useQueue('welcome-email').send({ email }, { delay: '10m' })\n  if (error) throw error\n  return result\n})"
    }
  ],
  "code": [
    {
      "path": "server/api/signup.post.ts",
      "lines": [
        "const [error, result] = await useQueue('welcome-email').send({ email })",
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
    },
    {
      "path": "server/api/reminder.post.ts",
      "lines": [
        "const [error, result] = await useQueue('welcome-email').send({ email }, { delay: '10m' })",
        "return result"
      ]
    }
  ],
  "scale": 0.5,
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
      "useQueue('welcome-email').send(…)",
      "useQueue().send()"
    ],
    "queue": "welcome-email",
    "consumer": "queues/welcome-email.ts"
  },
  "routes": [
    {
      "path": "POST /api/signup",
      "y": -40,
      "callLines": [0, 2]
    },
    {
      "path": "POST /api/reminder",
      "y": 40,
      "callLines": [8, 9],
      "waitMs": 2800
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
