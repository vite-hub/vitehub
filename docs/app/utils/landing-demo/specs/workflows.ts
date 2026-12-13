import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "workflows",
  "type": "code-result",
  "label": "Cloudflare · Workflows",
  "summary": "POST /api/onboard returns the run id at once. Step create-user saves user:ada@example.com. Step send-welcome fails once and the host retries it. The run reads completed with welcomeSent: true.",
  "files": [
    {
      "path": "server/api/onboard.post.ts",
      "code": "import { defineEventHandler, readBody } from 'vite-hub/server'\nimport { useWorkflow } from 'vite-hub/workflow'\n\nexport default defineEventHandler(async (event) => {\n  const body = await readBody<{ email: string }>(event)\n  if (!body) return new Response('Missing body', { status: 400 })\n  const [error, run] = await useWorkflow('onboard-user').start(body)\n  if (error) throw error\n  return run\n})"
    },
    {
      "path": "server/workflows/onboard-user.ts",
      "code": "import { defineWorkflow } from 'vite-hub/workflow'\n\nexport default defineWorkflow<{ email: string }>({\n  async run(event, step) {\n    const user = await step.do('create-user', async () => {\n      return { id: `user:${event.payload.email}`, email: event.payload.email }\n    })\n    return await step.do('send-welcome', async () => {\n      return { userId: user.id, welcomeSent: true }\n    })\n  },\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { host: 'cloudflare', workflow: true },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ host: 'cloudflare', workflow: true })],\n})"
  },
  "code": [
    {
      "path": "server/api/onboard.post.ts",
      "lines": [
        "const [error, run] = await useWorkflow('onboard-user').start(body)",
        "return run"
      ]
    },
    {
      "path": "server/workflows/onboard-user.ts",
      "lines": [
        "const user = await step.do('create-user', async () => {",
        "return await step.do('send-welcome', async () => {"
      ]
    }
  ],
  "rows": [
    {
      "id": "run",
      "who": "run_8f2c",
      "req": "onboard-user · ada@example.com",
      "status": "queued"
    },
    {
      "id": "s1",
      "who": "step 1",
      "req": "create-user",
      "status": "ok",
      "tone": "ok",
      "body": "{ id: \"user:ada@example.com\" }"
    },
    {
      "id": "s2",
      "who": "step 2",
      "req": "send-welcome",
      "status": "failed",
      "tone": "err",
      "body": "attempt 1"
    }
  ],
  "primaryFiles": {
    "run": "server/api/onboard.post.ts"
  },
  "steps": [
    {
      "line": [
        0,
        1
      ],
      "show": "run",
      "hot": "run"
    },
    {
      "line": 2,
      "show": "s1",
      "set": {
        "run": {
          "status": "running"
        }
      },
      "hot": "s1"
    },
    {
      "line": 3,
      "show": "s2",
      "hot": "s2"
    },
    {
      "line": 3,
      "set": {
        "s2": {
          "status": "ok",
          "tone": "ok",
          "body": "attempt 2 · { welcomeSent: true }",
          "note": "Attempt 1 failed. The durable host ran the step again."
        }
      },
      "hot": "s2"
    },
    {
      "line": 3,
      "set": {
        "run": {
          "status": "completed",
          "tone": "ok"
        }
      },
      "hot": "run"
    }
  ],
  "hosts": [
    [
      "Cloudflare",
      "Workflows"
    ],
    [
      "Vercel",
      "Vercel Workflow"
    ],
    [
      "Node, Docker",
      "OpenWorkflow"
    ]
  ],
  "off": []
};

export default spec;
