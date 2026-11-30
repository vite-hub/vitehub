// The comments landing demo. Ported from the landing preview (preview/demos/comments.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A guest without GitHub write access tries to comment: authorize() denies it.
import type { PinsSpec } from "../types";

const spec: PinsSpec = {
  "key": "comments",
  "type": "pins",
  "label": "Node · Database",
  "summary": "Ben pins thread #1 on the /pricing heading. Ada replies. A guest without write access is denied.",
  "files": [
    {
      "path": "server/comments.ts",
      "code": "import { defineComments } from 'vite-hub/comments'\n\n// This file turns Comments on. Threads go to the app's Database.\n// Change who may comment, and post threads to pull requests.\nexport const comments = defineComments({\n  authorize: ({ user, action }) => action === 'read' || user?.github?.write === true,\n  forge: { provider: 'github' },\n})"
    },
    {
      "path": "server/api/open-threads.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { comments } from '../comments'\n\n// The same threads, from server code\nexport default defineEventHandler(async () => {\n  const [error, threads] = await comments.list({ subjectKind: 'page', status: 'open' })\n  if (error) throw error\n  // A page thread's subject id is the app path\n  return threads.map(thread => ({ n: thread.n, page: thread.subject.id }))\n})"
    }
  ],
  "code": [
    {
      "path": "server/comments.ts",
      "lines": [
        "authorize: ({ user, action }) => action === 'read' || user?.github?.write === true,",
        "forge: { provider: 'github' },"
      ]
    },
    {
      "path": "server/api/open-threads.get.ts",
      "lines": [
        "const [error, threads] = await comments.list({ subjectKind: 'page', status: 'open' })"
      ]
    }
  ],
  "surfaces": [
    {
      "id": "page",
      "title": "lumen.dev/pricing",
      "meta": "preview",
      "lines": [
        {
          "id": "h",
          "text": "Plans and pricing"
        },
        {
          "id": "p1",
          "text": "Hobby · Team · Enterprise",
          "cls": "dim"
        },
        {
          "id": "p2",
          "text": "Every plan includes preview links and comments."
        }
      ]
    },
    {
      "id": "threads",
      "title": "Threads",
      "meta": "Node · Database",
      "lines": [
        {
          "id": "t1",
          "text": "#1 “Shorter heading?” · 1 comment",
          "tag": "open",
          "hidden": true
        },
        {
          "id": "g",
          "text": "guest: comment on /pricing",
          "tag": "denied",
          "hidden": true
        }
      ]
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "t1",
      "hot": [
        "h",
        "t1"
      ]
    },
    {
      "at": 1700,
      "line": 2,
      "set": {
        "t1": {
          "text": "#1 “Shorter heading?” · 2 comments"
        }
      },
      "hot": "t1"
    },
    {
      "at": 3300,
      "line": 0,
      "show": "g",
      "hot": "g"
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
    ]
  ],
  "off": []
};

export default spec;
