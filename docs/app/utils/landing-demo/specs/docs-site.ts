// The docs-site landing demo. Ported from the landing preview (preview/demos/docs-site.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A page that has no Markdown file returns 404
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "docs-site",
  "type": "code-result",
  "label": "Node · Nuxt",
  "summary": "install.md becomes the Install Lumen page in the Guide section. Each page has a Markdown copy at /raw, and llms.txt uses the site name Lumen. A page with no file returns 404.",
  "files": [
    {
      "path": "nuxt.config.ts",
      "code": "export default defineNuxtConfig({\n  modules: ['vite-hub/docs/nuxt'],\n  docs: {\n    // Name in titles, the rail, and llms.txt\n    site: { name: 'Lumen', url: 'https://lumen.example.com' },\n  },\n})"
    },
    {
      "path": "content/docs/guide/install.md",
      "code": "---\ntitle: Install Lumen\ndescription: Install the lumen binary with pnpm.\n---\n\nInstall the binary globally:\n\n```sh\npnpm add -g lumen-cli\n```"
    },
    {
      "path": "content/docs/guide/.navigation.yml",
      "code": "title: Guide\nicon: i-lucide-book-open"
    }
  ],
  "code": [
    {
      "path": "nuxt.config.ts",
      "lines": [
        "modules: ['vite-hub/docs/nuxt'],",
        "site: { name: 'Lumen', url: 'https://lumen.example.com' },"
      ]
    },
    {
      "path": "content/docs/guide/install.md",
      "lines": [
        "title: Install Lumen"
      ]
    },
    {
      "path": "content/docs/guide/.navigation.yml",
      "lines": [
        "title: Guide",
        "icon: i-lucide-book-open"
      ]
    }
  ],
  "rows": [
    {
      "id": "page",
      "req": "GET /docs/guide/install",
      "status": "200",
      "tone": "ok",
      "body": "Install Lumen · in the Guide section"
    },
    {
      "id": "raw",
      "req": "GET /raw/docs/guide/install.md",
      "status": "200",
      "tone": "ok",
      "body": "title: Install Lumen\nInstall the binary globally:"
    },
    {
      "id": "llms",
      "req": "GET /llms.txt",
      "status": "200",
      "tone": "ok",
      "body": "# Lumen"
    },
    {
      "id": "miss",
      "req": "GET /docs/guide/missing",
      "status": "404",
      "tone": "err",
      "body": "no file at content/docs/guide/missing.md"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        2,
        3,
        4
      ],
      "show": "page",
      "hot": "page"
    },
    {
      "at": 1500,
      "line": 2,
      "show": "raw",
      "hot": "raw"
    },
    {
      "at": 2700,
      "line": 1,
      "show": "llms",
      "hot": "llms"
    },
    {
      "at": 3900,
      "line": [],
      "show": "miss",
      "hot": "miss"
    }
  ],
  "hosts": [
    [
      "Node"
    ],
    [
      "Cloudflare"
    ]
  ],
  "off": []
};

export default spec;
