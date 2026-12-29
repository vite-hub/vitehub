import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "queue",
  "type": "code-result",
  "label": "Node · local driver",
  "summary": "Each route waits for the queue to accept the job, not for the consumer to finish. In this example Ben's first attempt fails and the queue retries it, and the reminder runs 10 minutes after its request.",
  "files": [
    {
      "path": "server/api/signup.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'vite-hub/server'\nimport * as v from 'valibot'\nimport { useQueue } from 'vite-hub/queue'\n\nexport default defineEventHandler(async (event) => {\n  const { email } = await readValidatedBody(event, v.parser(v.object({ email: v.string() })))\n  const [error, result] = await useQueue('welcome-email').send({ email })\n  if (error) throw error\n  return result\n})"
    },
    {
      "path": "server/queues/welcome-email.ts",
      "code": "import { defineQueue } from 'vite-hub/queue'\n\nexport default defineQueue<{ email: string }>({\n  run: async ({ payload, attempts }) => {\n    const response = await fetch('https://mail.example.com/send', { method: 'POST', body: JSON.stringify(payload) })\n    if (!response.ok) throw new Error(`Email failed on attempt ${attempts}`)\n  },\n})"
    },
    {
      "path": "server/api/reminder.post.ts",
      "code": "import { defineEventHandler, readValidatedBody } from 'vite-hub/server'\nimport * as v from 'valibot'\nimport { useQueue } from 'vite-hub/queue'\n\nexport default defineEventHandler(async (event) => {\n  const { email } = await readValidatedBody(event, v.parser(v.object({ email: v.string() })))\n  const [error, result] = await useQueue('welcome-email').send({ email }, { delay: '10m' })\n  if (error) throw error\n  return result\n})"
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
        "  run: async ({ payload, attempts }) => {",
        "    const response = await fetch('https://mail.example.com/send', { method: 'POST', body: JSON.stringify(payload) })",
        "    if (!response.ok) throw new Error(`Email failed on attempt ${attempts}`)",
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
  "rows": [
    {
      "id": "signup",
      "who": "ada, ben",
      "req": "POST /api/signup",
      "status": "accepted",
      "tone": "ok",
      "note": "Each request returns when the queue accepts its job."
    },
    {
      "id": "reminder",
      "who": "cy",
      "req": "POST /api/reminder",
      "status": "accepted",
      "tone": "ok",
      "note": "The job waits 10 minutes before it runs."
    },
    {
      "id": "ada",
      "who": "ada",
      "req": "welcome-email",
      "status": "done",
      "tone": "ok",
      "body": "attempts 1"
    },
    {
      "id": "ben-1",
      "who": "ben",
      "req": "welcome-email",
      "status": "failed",
      "tone": "err",
      "body": "attempts 1",
      "note": "The queue retries the job."
    },
    {
      "id": "ben-2",
      "who": "ben",
      "req": "welcome-email",
      "status": "done",
      "tone": "ok",
      "body": "attempts 2"
    },
    {
      "id": "cy",
      "who": "10 minutes later",
      "req": "welcome-email · cy",
      "status": "done",
      "tone": "ok",
      "body": "attempts 1"
    }
  ],
  "steps": [
    { "line": [0, 2], "show": "signup", "hot": "signup" },
    { "line": [8, 9], "show": "reminder", "hot": "reminder" },
    { "line": [4, 5], "show": "ada", "hot": "ada" },
    { "line": 6, "show": "ben-1", "hot": "ben-1" },
    { "line": 5, "show": "ben-2", "hot": "ben-2" },
    { "line": [4, 5], "show": "cy", "hot": "cy" }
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
    ],
    [
      "Netlify",
      "Async Workloads",
      "needs configuration"
    ]
  ],
  "off": [
    "Deno"
  ]
};

export default spec;
