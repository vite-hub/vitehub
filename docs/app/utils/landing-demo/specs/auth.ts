// The auth landing demo. Ported from the landing preview (preview/demos/auth.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// GET /api/profile without a session gets 401.
import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "auth",
  "type": "rule",
  "label": "Node · Better Auth",
  "summary": "A signed-out request to /api/profile gets 401. Ada signs in with email and password. The same request returns her id and email.",
  "files": [
    {
      "path": "server/auth.ts",
      "code": "import { defineAuth } from 'vite-hub/auth'\n\n// Sign-up, sign-in, and session routes\n// appear under /api/auth.\nexport default defineAuth({\n  appName: 'Lumen',\n  emailAndPassword: { enabled: true },\n  access: {\n    // Requests to these APIs need a session\n    routes: ['/api/admin/**'],\n  },\n})"
    },
    {
      "path": "server/api/profile.get.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { withAuth } from 'vite-hub/auth/server'\n\n// Runs only when the user is signed in\nexport default defineEventHandler(\n  withAuth((_event, { user }) => ({\n    id: user.id,\n    email: user.email,\n  })),\n)"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { auth: true },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ auth: true }), nitro()],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ auth: true })],\n})"
  },
  "code": [
    {
      "path": "server/auth.ts",
      "lines": [
        "emailAndPassword: { enabled: true },",
        "routes: ['/api/admin/**'],"
      ]
    },
    {
      "path": "server/api/profile.get.ts",
      "lines": [
        "withAuth((_event, { user }) => ({",
        "  id: user.id,",
        "  email: user.email,",
        "})),"
      ]
    }
  ],
  "rows": [
    {
      "id": "out",
      "who": "signed out",
      "req": "GET /api/profile",
      "status": "401",
      "verdict": "deny",
      "note": "withAuth() runs the handler only with a session."
    },
    {
      "id": "in",
      "who": "ada",
      "req": "POST /api/auth/sign-in/email",
      "status": "200",
      "verdict": "allow",
      "body": "ada@example.com · session cookie set"
    },
    {
      "id": "me",
      "who": "ada",
      "req": "GET /api/profile",
      "status": "200",
      "verdict": "allow",
      "body": "{ \"id\": \"u_1\", \"email\": \"ada@example.com\" }"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 2,
      "show": "out",
      "hot": "out"
    },
    {
      "at": 1700,
      "line": 0,
      "show": "in",
      "hot": "in"
    },
    {
      "at": 3100,
      "line": [
        2,
        3,
        4
      ],
      "show": "me",
      "hot": "me"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Better Auth"
    ],
    [
      "Cloudflare",
      "Better Auth"
    ],
    [
      "Vercel",
      "Better Auth"
    ],
    [
      "Netlify",
      "Better Auth"
    ],
    [
      "Deno",
      "Better Auth"
    ]
  ],
  "off": []
};

export default spec;
