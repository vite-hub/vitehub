// The content landing demo. Ported from the landing preview (preview/demos/content.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// An edit while someone else holds the edit lease fails with CONTENT_LEASE_HELD
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "content",
  "type": "code-result",
  "label": "Node · SQLite search",
  "summary": "GET /api/intro returns the /intro page and a menu. A search for hello finds /intro. An edit while Ada holds the lease fails with CONTENT_LEASE_HELD.",
  "files": [
    {
      "path": "server/api/intro.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport content from '../content'\n\n// One page, and a menu of every page\nexport default defineEventHandler(async () => {\n  return {\n    page: await content.get('/intro'),\n    menu: await content.navigation(['docs']),\n  }\n})"
    },
    {
      "path": "server/api/search.get.ts",
      "code": "import { defineEventHandler, getQuery } from 'h3'\nimport content from '../content'\n\n// Search every page: /api/search?q=hello\nexport default defineEventHandler(async (event) => {\n  const { q } = getQuery(event)\n  return content.search(['docs'], String(q ?? ''))\n})"
    }
  ],
  "code": [
    {
      "path": "server/api/intro.get.ts",
      "lines": [
        "page: await content.get('/intro'),",
        "menu: await content.navigation(['docs']),"
      ]
    },
    {
      "path": "server/api/search.get.ts",
      "lines": [
        "return content.search(['docs'], String(q ?? ''))"
      ]
    }
  ],
  "rows": [
    {
      "id": "get",
      "req": "GET /api/intro",
      "status": "200",
      "tone": "ok",
      "body": "page: \"Hello from Content\" · menu: /intro"
    },
    {
      "id": "search",
      "req": "GET /api/search?q=hello",
      "status": "200",
      "tone": "ok",
      "body": "1 hit · /intro"
    },
    {
      "id": "lease",
      "req": "vitehub content edit posts hello",
      "status": "error",
      "tone": "err",
      "body": "CONTENT_LEASE_HELD",
      "note": "Ada holds the edit lease. Writes from others fail until she leaves."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 0,
      "show": "get",
      "hot": "get"
    },
    {
      "at": 1400,
      "line": 1,
      "hot": "get"
    },
    {
      "at": 2500,
      "line": 2,
      "show": "search",
      "hot": "search"
    },
    {
      "at": 3900,
      "line": [],
      "show": "lease",
      "hot": "lease"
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
