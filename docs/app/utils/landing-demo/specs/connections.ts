// The connections landing demo. Ported from the landing preview (preview/demos/connections.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A write as server is denied: access allows server reads only (CONNECTIONS_DENIED)
import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "connections",
  "type": "rule",
  "label": "Node · Database",
  "summary": "The google account connects once from the CLI. A label list read is allowed and returns the labels. A write as server is denied by the access rules.",
  "files": [
    {
      "path": "server/connections/google.ts",
      "code": "import { defineConnection } from 'vite-hub/connections'\nimport { google } from 'vite-hub/connections/google'\n\nexport default defineConnection({\n  provider: google(),\n  scopes: ['https://www.googleapis.com/auth/gmail.readonly'],\n  api: { gmail: ['users.labels.list'] },\n  access: {\n    server: { read: true },\n  },\n})"
    },
    {
      "path": "server/api/labels.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { useConnection } from 'vite-hub/connections'\n\nexport default defineEventHandler(async () => {\n  const connection = useConnection('google')\n  const [error, data] = await connection.gmail.users.labels.list({ userId: 'me' })\n  if (error) throw error\n  return data\n})"
    }
  ],
  "code": [
    {
      "path": "server/connections/google.ts",
      "lines": [
        "scopes: ['https://www.googleapis.com/auth/gmail.readonly'],",
        "api: { gmail: ['users.labels.list'] },",
        "access: {",
        "  server: { read: true },",
        "},"
      ]
    },
    {
      "path": "server/api/labels.get.ts",
      "lines": [
        "const connection = useConnection('google')",
        "const [error, data] = await connection.gmail.users.labels.list({ userId: 'me' })"
      ]
    }
  ],
  "rows": [
    {
      "id": "connect",
      "who": "terminal",
      "req": "vitehub connections connect google",
      "status": "connected",
      "verdict": "allow",
      "body": "gmail.readonly · tokens encrypted in the app Database"
    },
    {
      "id": "read",
      "who": "server",
      "req": "gmail.users.labels.list",
      "status": "allowed",
      "verdict": "allow",
      "body": "{ \"labels\": [] }"
    },
    {
      "id": "write",
      "who": "server",
      "req": "write to gmail",
      "status": "denied",
      "verdict": "deny",
      "body": "CONNECTIONS_DENIED",
      "note": "access lets server read only. No token is sent."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "connect",
      "hot": "connect"
    },
    {
      "at": 1700,
      "line": [
        5,
        6
      ],
      "show": "read",
      "hot": "read"
    },
    {
      "at": 2700,
      "line": [
        1,
        3
      ],
      "hot": "read"
    },
    {
      "at": 3900,
      "line": [
        2,
        3,
        4
      ],
      "show": "write",
      "hot": "write"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Database"
    ],
    [
      "Cloudflare",
      "Database"
    ],
    [
      "Vercel",
      "Database + libSQL, D1, or Postgres"
    ],
    [
      "Netlify",
      "Database + libSQL, D1, or Postgres"
    ],
    [
      "Deno",
      "Database + libSQL, D1, or Postgres"
    ]
  ],
  "off": []
};

export default spec;
