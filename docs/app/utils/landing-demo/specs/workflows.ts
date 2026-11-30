// The workflows landing demo. Ported from the landing preview (preview/demos/workflows.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Step 02.send-welcome fails once; the durable host retries it and the run completes.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "workflows",
  "type": "code-result",
  "label": "Cloudflare · Workflows",
  "summary": "POST /api/onboard returns the run id at once. Step 01 creates user:ada@example.com. Step 02 fails once and the host retries it. The run reads completed with welcomeSent: true.",
  "files": [
    {
      "path": "server/api/onboard.post.ts",
      "code": "import { defineEventHandler, readBody } from 'h3'\nimport { startWorkflow } from 'vite-hub/workflow'\n\n// Start a run and return its id at once\nexport default defineEventHandler(async (event) => {\n  const body = await readBody<{ email: string }>(event)\n  if (!body) return new Response('Missing body', { status: 400 })\n  const [error, run] = await startWorkflow('onboard-user', body)\n  if (error) throw error\n  return run\n})"
    },
    {
      "path": "server/workflows/onboard-user/01.create-user.ts",
      "code": "// Each numbered file in this folder is a step. The steps run\n// in order, and each step gets the result of the step before.\n// Step 1: create the user\nexport default async function createUser(input: {\n  email: string\n}) {\n  // Save the user in your database here\n  const id = `user:${input.email}`\n  return { id, email: input.email }\n}"
    },
    {
      "path": "server/workflows/onboard-user/02.send-welcome.ts",
      "code": "// Step 2: send the welcome message\nexport default async function sendWelcome(user: {\n  id: string\n  email: string\n}) {\n  return { userId: user.id, welcomeSent: true }\n}"
    }
  ],
  "code": [
    {
      "path": "server/api/onboard.post.ts",
      "lines": [
        "const [error, run] = await startWorkflow('onboard-user', body)",
        "return run"
      ]
    },
    {
      "path": "server/workflows/onboard-user/01.create-user.ts",
      "lines": [
        "return { id, email: input.email }"
      ]
    },
    {
      "path": "server/workflows/onboard-user/02.send-welcome.ts",
      "lines": [
        "return { userId: user.id, welcomeSent: true }"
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
      "req": "01.create-user",
      "status": "ok",
      "tone": "ok",
      "body": "{ id: \"user:ada@example.com\" }"
    },
    {
      "id": "s2",
      "who": "step 2",
      "req": "02.send-welcome",
      "status": "failed",
      "tone": "err",
      "body": "attempt 1"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        0,
        1
      ],
      "show": "run",
      "hot": "run"
    },
    {
      "at": 1300,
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
      "at": 2300,
      "line": 3,
      "show": "s2",
      "hot": "s2"
    },
    {
      "at": 3300,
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
      "at": 4400,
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
