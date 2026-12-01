import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "cms",
  "type": "code-result",
  "label": "Node · dev server",
  "summary": "posts/hello-world is saved as a draft, then published. Editing it with date: soon saves a new draft and reports a field issue. Publishing that draft fails with CONTENT_INVALID and leaves the published post unchanged.",
  "files": [
    {
      "path": "server/content.ts",
      "code": "import { defineContent } from 'vite-hub/content'\nimport { documents } from 'vite-hub/content/collections'\nimport { cms } from 'vite-hub/cms'\nimport { z } from 'zod'\n\nexport default defineContent({\n  extends: cms,\n  collections: {\n    posts: documents({ path: 'posts/**/*.md', fields: { title: z.string(), date: z.coerce.date() } }),\n  },\n})"
    },
    {
      "path": "terminal",
      "code": "pnpm vitehub content edit posts hello-world --file ./hello-world.md\npnpm vitehub content publish --collection posts --id hello-world\npnpm vitehub content edit posts hello-world --file ./invalid-date.md\npnpm vitehub content publish --collection posts --id hello-world --json"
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
        "pnpm vitehub content publish --collection posts --id hello-world",
        "pnpm vitehub content edit posts hello-world --file ./invalid-date.md",
        "pnpm vitehub content publish --collection posts --id hello-world --json"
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
      "id": "invalid-draft",
      "req": "content edit posts hello-world · date: soon",
      "status": "draft",
      "body": "draft saved · 1 field issue: date"
    },
    {
      "id": "blocked",
      "req": "content publish posts/hello-world --json",
      "status": "error",
      "tone": "err",
      "body": "CONTENT_INVALID · nothing published"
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
        6,
        1
      ],
      "show": "pub",
      "hot": "pub"
    },
    {
      "at": 4100,
      "line": 7,
      "show": "invalid-draft",
      "hot": "invalid-draft"
    },
    {
      "at": 5300,
      "line": 8,
      "show": "blocked",
      "hot": "blocked"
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
