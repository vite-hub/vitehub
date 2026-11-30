// The forge landing demo. Ported from the landing preview (preview/demos/forge.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Without the App variables, the first call throws FORGE_MISSING_ENV
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "forge",
  "type": "code-result",
  "label": "Node · GitHub App",
  "summary": "Without the App variables, the first call fails with FORGE_MISSING_ENV. With them, useForge() signs the App JWT, finds the acme/web installation, and opens issue #41.",
  "files": [
    {
      "path": ".env",
      "code": "# Local development: the private PEM file must exist at runtime\nVITEHUB_GITHUB_APP_ID=123456\nVITEHUB_GITHUB_PRIVATE_KEY_PATH=./github-app.pem"
    },
    {
      "path": "server/api/issues.post.ts",
      "code": "import { defineEventHandler, HTTPError } from 'h3'\nimport { useForge } from 'vite-hub/forge'\n\n// Sends the installation token of acme/web\nexport default defineEventHandler(async () => {\n  const [error, github] = await useForge().provider({ repository: 'acme/web' })\n  if (error) throw new HTTPError({ status: 502, message: error.why })\n\n  const { data } = await github.request<{ html_url: string }>('POST', '/repos/acme/web/issues', {\n    body: { title: 'Nightly build failed' },\n  })\n  return { url: data.html_url }\n})"
    }
  ],
  "code": [
    {
      "path": ".env",
      "lines": [
        "VITEHUB_GITHUB_APP_ID=123456",
        "VITEHUB_GITHUB_PRIVATE_KEY_PATH=./github-app.pem"
      ]
    },
    {
      "path": "server/api/issues.post.ts",
      "lines": [
        "const [error, github] = await useForge().provider({ repository: 'acme/web' })",
        "if (error) throw new HTTPError({ status: 502, message: error.why })",
        "const { data } = await github.request<{ html_url: string }>('POST', '/repos/acme/web/issues', {",
        "  body: { title: 'Nightly build failed' },",
        "})",
        "return { url: data.html_url }"
      ]
    }
  ],
  "rows": [
    {
      "id": "miss",
      "req": "POST /api/issues · no .env",
      "status": "error",
      "tone": "err",
      "body": "FORGE_MISSING_ENV"
    },
    {
      "id": "token",
      "req": "useForge().provider()",
      "status": "ok",
      "tone": "ok",
      "body": "App JWT signed · installation for acme/web found"
    },
    {
      "id": "issue",
      "req": "POST /api/issues",
      "status": "200",
      "tone": "ok",
      "body": "{ \"url\": \"https://github.com/acme/web/issues/41\" }"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        2,
        3
      ],
      "show": "miss",
      "hot": "miss"
    },
    {
      "at": 1700,
      "line": [
        0,
        1,
        2
      ],
      "show": "token",
      "hot": "token"
    },
    {
      "at": 3100,
      "line": [
        4,
        5,
        6,
        7
      ],
      "show": "issue",
      "hot": "issue"
    }
  ],
  "hosts": [],
  "off": []
};

export default spec;
