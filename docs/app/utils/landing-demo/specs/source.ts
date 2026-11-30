// The source landing demo. Ported from the landing preview (preview/demos/source.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// read('../.env') leaves the Source and is rejected on every host.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "source",
  "type": "code-result",
  "label": "Node · glob",
  "summary": "The docs Source reads intro.md from the docs folder. /api/articles filters the collection to one guide. A path with .. is rejected.",
  "files": [
    {
      "path": "server/sources/docs.ts",
      "code": "import { glob } from 'vite-hub/source'\n\n// Markdown files from your docs folder\nexport default glob({\n  cwd: 'docs',\n  include: '**/*.md',\n})"
    },
    {
      "path": "server/api/intro.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { useSource } from 'vite-hub/source'\n\n// Read one file: docs/intro.md\nexport default defineEventHandler(async () => {\n  const reader = useSource('docs')\n  return reader.read('intro.md')\n})"
    },
    {
      "path": "server/collections/articles.ts",
      "code": "import {\n  array,\n  defineCollection,\n} from 'vite-hub/source'\n\n// ViteHub serves this list to anyone at /api/articles\nexport const articles = defineCollection({\n  access: 'public',\n  source: array([\n    { slug: 'hello', title: 'Hello', tag: 'news' },\n    { slug: 'vite', title: 'Why Vite', tag: 'guide' },\n  ], {\n    filters: ['tag'],\n    search: ['title'],\n  }),\n})"
    }
  ],
  "code": [
    {
      "path": "server/sources/docs.ts",
      "lines": [
        "export default glob({",
        "cwd: 'docs',",
        "include: '**/*.md',",
        "})"
      ]
    },
    {
      "path": "server/api/intro.get.ts",
      "lines": [
        "const reader = useSource('docs')",
        "return reader.read('intro.md')"
      ]
    },
    {
      "path": "server/collections/articles.ts",
      "lines": [
        "access: 'public',",
        "{ slug: 'vite', title: 'Why Vite', tag: 'guide' },",
        "filters: ['tag'],"
      ]
    }
  ],
  "rows": [
    {
      "id": "intro",
      "req": "GET /api/intro",
      "status": "200",
      "tone": "ok",
      "body": "docs/intro.md"
    },
    {
      "id": "articles",
      "req": "GET /api/articles?tag=guide",
      "status": "200",
      "tone": "ok",
      "body": "1 item · Why Vite"
    },
    {
      "id": "out",
      "req": "reader.read('../.env')",
      "status": "error",
      "tone": "err",
      "body": "path leaves the Source · rejected"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        1,
        2,
        4,
        5
      ],
      "show": "intro",
      "hot": "intro"
    },
    {
      "at": 1700,
      "line": [
        6,
        7,
        8
      ],
      "show": "articles",
      "hot": "articles"
    },
    {
      "at": 3100,
      "line": 5,
      "show": "out",
      "hot": "out"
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
