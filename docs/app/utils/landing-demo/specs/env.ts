// The env landing demo. Ported from the landing preview (preview/demos/env.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// dryRun set to "yes" is not a boolean and fails with a clear error
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "env",
  "type": "code-result",
  "label": "Node · server env",
  "summary": "github.token prints as hidden text until unseal(). dryRun reads as the boolean true, so publish returns published: false. A value that is not a boolean fails.",
  "files": [
    {
      "path": "server/api/issues.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { useServerEnv } from 'vite-hub/env'\n\nexport default defineEventHandler(async () => {\n  const { github } = useServerEnv()\n\n  // A secret stays hidden until you unseal it\n  const token = github.token.unseal()\n  const response = await fetch(\n    'https://api.github.com/issues',\n    { headers: { authorization: `Bearer ${token}` } },\n  )\n  return response.json()\n})"
    },
    {
      "path": "server/api/publish.post.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { useServerEnv } from 'vite-hub/env'\n\nexport default defineEventHandler(() => {\n  // dryRun is a boolean, not the text \"true\"\n  const { dryRun } = useServerEnv()\n  if (dryRun) return { published: false }\n\n  return { published: true }\n})"
    }
  ],
  "config": {
    "nuxt": "import { env } from 'vite-hub/env'\n\nexport default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    env: {\n      // Safe to show in the browser\n      public: {\n        appName: env({ default: 'Acme' }),\n      },\n      // Only server code can read these\n      server: {\n        github: {\n          token: env({\n            secret: true,\n            source: env.source('GITHUB_TOKEN'),\n          }),\n        },\n        dryRun: env.boolean({ default: true }),\n      },\n    },\n  },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\nimport { env } from 'vite-hub/env'\n\nexport default defineConfig({\n  plugins: [vitehub({\n    env: {\n      // Safe to show in the browser\n      public: {\n        appName: env({ default: 'Acme' }),\n      },\n      // Only server code can read these\n      server: {\n        github: {\n          token: env({\n            secret: true,\n            source: env.source('GITHUB_TOKEN'),\n          }),\n        },\n        dryRun: env.boolean({ default: true }),\n      },\n    },\n  }), nitro()],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\nimport { env } from 'vite-hub/env'\n\nexport default defineConfig({\n  plugins: [vitehub({\n    env: {\n      // Safe to show in the browser\n      public: {\n        appName: env({ default: 'Acme' }),\n      },\n      // Only server code can read these\n      server: {\n        github: {\n          token: env({\n            secret: true,\n            source: env.source('GITHUB_TOKEN'),\n          }),\n        },\n        dryRun: env.boolean({ default: true }),\n      },\n    },\n  })],\n})"
  },
  "code": [
    {
      "path": "server/api/issues.get.ts",
      "lines": [
        "const { github } = useServerEnv()",
        "const token = github.token.unseal()"
      ]
    },
    {
      "path": "server/api/publish.post.ts",
      "lines": [
        "const { dryRun } = useServerEnv()",
        "if (dryRun) return { published: false }"
      ]
    }
  ],
  "rows": [
    {
      "id": "hidden",
      "req": "console.log(github.token)",
      "status": "hidden",
      "body": "<redacted>",
      "note": "Read from VITEHUB_GITHUB_TOKEN."
    },
    {
      "id": "unseal",
      "req": "github.token.unseal()",
      "status": "ok",
      "tone": "ok",
      "body": "\"ghp_…\"",
      "note": "The string, only where you call unseal()."
    },
    {
      "id": "bool",
      "req": "POST /api/publish · dryRun = true",
      "status": "200",
      "tone": "ok",
      "body": "{ \"published\": false }"
    },
    {
      "id": "bad",
      "req": "dryRun = \"yes\"",
      "status": "error",
      "tone": "err",
      "body": "ENV_RUNTIME_VALUE_INVALID · dryRun",
      "note": "Expected a boolean: true, false, 1, or 0."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "hidden",
      "hot": "hidden"
    },
    {
      "at": 1400,
      "line": 1,
      "show": "unseal",
      "hot": "unseal"
    },
    {
      "at": 2600,
      "line": [
        2,
        3
      ],
      "show": "bool",
      "hot": "bool"
    },
    {
      "at": 3900,
      "line": 2,
      "show": "bad",
      "hot": "bad"
    }
  ],
  "hosts": [
    [
      "Node, Docker"
    ],
    [
      "Cloudflare"
    ],
    [
      "Vercel"
    ],
    [
      "Netlify"
    ],
    [
      "Deno"
    ]
  ],
  "off": []
};

export default spec;
