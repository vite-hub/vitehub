import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "sandbox",
  "type": "code-result",
  "label": "Vercel · Vercel Sandbox",
  "summary": "The pixels task runs in its own isolated machine and returns 2073600 for a 1920 × 1080 image. A run that passes the 30 s timeout answers 504.",
  "files": [
    {
      "path": "server/sandbox-tasks/pixels/index.ts",
      "code": "type ImageSize = { width: number, height: number }\n\n// This runs in its own isolated machine.\n// It is a normal function, with no special imports.\nexport default async function count(\n  { width, height }: ImageSize,\n) {\n  return { pixels: width * height }\n}"
    },
    {
      "path": "server/sandbox-tasks/pixels/package.json",
      "code": "{\n  \"name\": \"pixels\",\n  \"private\": true,\n  \"type\": \"module\",\n  \"exports\": \"./index.ts\",\n  \"vitehub\": {\n    \"sandboxTask\": { \"timeout\": \"30s\" }\n  }\n}"
    },
    {
      "path": "server/api/pixels.post.ts",
      "code": "import { defineEventHandler, readBody } from 'vite-hub/server'\nimport { toResponse } from 'vite-hub/runtime'\nimport { useSandboxTask } from 'vite-hub/sandbox/task'\n\ntype ImageSize = { width: number, height: number }\n\n// Run the pixels package and return its result\nexport default defineEventHandler(async (event) => {\n  const input = await readBody<ImageSize>(event)\n  const [error, pixels] = await useSandboxTask('pixels').run(input)\n\n  // A failed or timed-out run answers with an error status\n  if (error)\n    return toResponse(error)\n  return pixels\n})"
    }
  ],
  "code": [
    {
      "path": "server/sandbox-tasks/pixels/index.ts",
      "lines": [
        "export default async function count(",
        "{ width, height }: ImageSize,",
        ") {",
        "return { pixels: width * height }",
        "}"
      ]
    },
    {
      "path": "server/sandbox-tasks/pixels/package.json",
      "lines": [
        "\"sandboxTask\": { \"timeout\": \"30s\" }"
      ]
    },
    {
      "path": "server/api/pixels.post.ts",
      "lines": [
        "const [error, pixels] = await useSandboxTask('pixels').run(input)",
        "if (error)",
        "return toResponse(error)",
        "return pixels"
      ]
    }
  ],
  "rows": [
    {
      "id": "ok",
      "req": "POST /api/pixels · { width: 1920, height: 1080 }",
      "status": "200",
      "tone": "ok",
      "body": "{ \"pixels\": 2073600 }",
      "note": "Ran in its own isolated machine."
    },
    {
      "id": "slow",
      "req": "POST /api/pixels · run passes 30 s",
      "status": "504",
      "tone": "err",
      "body": "SANDBOX_TASK_TIMEOUT"
    }
  ],
  "primaryFiles": {
    "slow": "server/api/pixels.post.ts"
  },
  "steps": [
    {
      "line": 6
    },
    {
      "line": [
        0,
        1,
        2,
        3,
        4
      ]
    },
    {
      "line": 9,
      "show": "ok",
      "hot": "ok"
    },
    {
      "line": [
        5,
        7,
        8
      ],
      "show": "slow",
      "hot": "slow"
    }
  ],
  "hosts": [
    [
      "Cloudflare",
      "Cloudflare Sandbox"
    ],
    [
      "Vercel",
      "Vercel Sandbox"
    ],
    [
      "Node",
      "Docker"
    ],
    [
      "Netlify",
      "Vercel Sandbox"
    ]
  ],
  "off": [
    "Deno"
  ]
};

export default spec;
