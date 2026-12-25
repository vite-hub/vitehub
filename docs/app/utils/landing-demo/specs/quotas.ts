import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "quotas",
  "type": "rule",
  "label": "Node · Database",
  "summary": "A free user runs a report twice today. The third run gets 429 before any work starts. A pro user has no limit and gets 200.",
  "files": [
    {
      "path": "server/quotas.ts",
      "code": "import { defineQuotas } from 'vite-hub/quotas'\n\nexport default defineQuotas({\n  meters: { runs: { per: 'day' } },\n  plans: {\n    free: { runs: 2 },\n    pro: { runs: null },\n  },\n  plan: userId => userId.startsWith('pro-') ? 'pro' : 'free',\n})"
    },
    {
      "path": "server/api/reports.post.ts",
      "code": "import { defineEventHandler } from 'vite-hub/server'\nimport { quotas } from 'vite-hub/quotas'\n\nexport default defineEventHandler(async (event) => {\n  const userId = event.context.userId\n  const [error, hold] = await quotas.reserve(userId, { runs: 1 })\n  if (error) throw error\n  await using _ = hold\n  const report = await buildReport(userId)\n  const [commitError] = await hold.commit()\n  if (commitError) throw commitError\n  return report\n})"
    }
  ],
  "code": [
    {
      "path": "server/quotas.ts",
      "lines": [
        "meters: { runs: { per: 'day' } },",
        "free: { runs: 2 },",
        "pro: { runs: null },"
      ]
    },
    {
      "path": "server/api/reports.post.ts",
      "lines": [
        "const [error, hold] = await quotas.reserve(userId, { runs: 1 })",
        "if (error) throw error",
        "const [commitError] = await hold.commit()"
      ]
    }
  ],
  "rows": [
    {
      "id": "a1",
      "req": "POST /api/reports · free user",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "1 of 2 runs today"
    },
    {
      "id": "a2",
      "req": "POST /api/reports · free user",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "2 of 2 runs today"
    },
    {
      "id": "a3",
      "req": "POST /api/reports · free user",
      "status": "429",
      "tone": "err",
      "verdict": "deny",
      "body": "QUOTAS_EXCEEDED · Retry-After until midnight UTC"
    },
    {
      "id": "b1",
      "req": "POST /api/reports · pro user",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "no limit on the pro plan"
    }
  ],
  "primaryFiles": {
    "a1": "server/api/reports.post.ts",
    "a3": "server/api/reports.post.ts"
  },
  "steps": [
    {
      "line": [
        0,
        3,
        5
      ],
      "show": "a1",
      "hot": "a1"
    },
    {
      "line": [
        3,
        5
      ],
      "show": "a2",
      "hot": "a2"
    },
    {
      "line": [
        1,
        4
      ],
      "show": "a3",
      "hot": "a3"
    },
    {
      "line": 2,
      "show": "b1",
      "hot": "b1"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Database"
    ],
    [
      "Cloudflare",
      "D1"
    ],
    [
      "Vercel",
      "Database"
    ],
    [
      "Netlify",
      "Database"
    ]
  ],
  "off": []
};

export default spec;
