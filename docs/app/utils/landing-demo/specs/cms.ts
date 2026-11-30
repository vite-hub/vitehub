// The cms landing demo. Ported from the landing preview (preview/demos/cms.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A save with a bad field fails: date is not a date
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "cms",
  "type": "code-result",
  "label": "Node · dev server",
  "summary": "posts/hello-world is saved as a draft, then published. The status reads published. A save with a date that is not a date fails the field check.",
  "files": [
    {
      "path": "server/content.ts",
      "code": "import { defineContent } from 'vite-hub/content'\nimport { documents } from 'vite-hub/content/collections'\nimport { cms } from 'vite-hub/cms'\nimport { z } from 'zod'\n\nexport default defineContent({\n  extends: cms,\n  collections: {\n    posts: documents({ path: 'posts/**/*.md', fields: { title: z.string(), date: z.coerce.date() } }),\n  },\n})"
    },
    {
      "path": "terminal",
      "code": "pnpm vitehub content edit posts hello-world --file ./hello-world.md\npnpm vitehub content publish --collection posts --id hello-world"
    }
  ],
  "code": [
    {
      "path": "server/content.ts",
      "lines": [
        "export default defineContent({",
        "  extends: cms,",
        "  collections: {",
        "    posts: documents({ path: 'posts/**/*.md', fields: { title: z.string(), date: z.coerce.date() } }),",
        "  },"
      ]
    },
    {
      "path": "terminal",
      "lines": [
        "pnpm vitehub content edit posts hello-world --file ./hello-world.md",
        "pnpm vitehub content publish --collection posts --id hello-world"
      ]
    }
  ],
  "rows": [
    {
      "id": "edit",
      "req": "content edit posts hello-world",
      "status": "draft",
      "body": "title: Hello world · date: 2026-01-31"
    },
    {
      "id": "pub",
      "req": "content publish posts/hello-world",
      "status": "published",
      "tone": "ok",
      "body": "published  posts/hello-world"
    },
    {
      "id": "bad",
      "req": "content edit posts hello-world · date: soon",
      "status": "error",
      "tone": "err",
      "body": "date: not a date · nothing saved"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 5,
      "show": "edit",
      "hot": "edit"
    },
    {
      "at": 1500,
      "line": 3,
      "hot": "edit"
    },
    {
      "at": 2700,
      "line": [
        1,
        6
      ],
      "show": "pub",
      "hot": "pub"
    },
    {
      "at": 4100,
      "line": 3,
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
    ]
  ],
  "off": []
};

export default spec;
