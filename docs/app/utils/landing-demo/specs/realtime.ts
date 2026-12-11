import type { PinsSpec } from "../types";

const spec: PinsSpec = {
  "key": "realtime",
  "type": "pins",
  "label": "Node · Postgres",
  "summary": "Ada and Ben open welcome.md. Ben types a line and it shows in Ada's editor too. The document saves to the docs Workspace 2 s after typing stops. A guest who is not signed in cannot join.",
  "files": [
    {
      "path": "server/realtime/docs.ts",
      "code": "import { defineRealtime } from 'vite-hub/realtime'\n\n// This file defines the docs room.\nexport default defineRealtime({\n  // Only signed-in users can read and edit\n  authorize: true,\n  // Save each document to the docs Workspace\n  document: { workspace: 'docs' },\n  // Let the editor save a version on request\n  history: {\n    checkpoint: { message: 'Save document' },\n  },\n})"
    },
    {
      "path": "src/App.vue",
      "code": "<script setup lang=\"ts\">\nimport { EditorContent, useEditor } from '@tiptap/vue-3'\nimport { useRealtimeTiptap } from 'vite-hub/realtime/vue'\n\nconst realtime = useRealtimeTiptap('docs', 'welcome.md')\nconst { people, history } = realtime\nconst editor = useEditor({\n  extensions: realtime.extensions.value,\n})\n</script>\n\n<template>\n  <ul>\n    <li v-for=\"person in people\" :key=\"person.clientId\" :style=\"{ color: person.color }\">\n      {{ person.name }}\n    </li>\n  </ul>\n  <EditorContent :editor=\"editor\" />\n  <button @click=\"history.checkpoint()\">\n    Save version\n  </button>\n</template>"
    },
    {
      "path": "server/workspaces/docs.ts",
      "code": "import { defineWorkspace } from 'vite-hub/workspace'\n\n// Memory is for development only.\nexport default defineWorkspace({\n  store: { driver: 'memory' },\n  rules: {\n    '/**': { write: true, mediaType: 'text/markdown' },\n  },\n})"
    }
  ],
  "code": [
    {
      "path": "server/realtime/docs.ts",
      "lines": [
        "authorize: true,",
        "document: { workspace: 'docs' },"
      ]
    },
    {
      "path": "src/App.vue",
      "lines": [
        "const realtime = useRealtimeTiptap('docs', 'welcome.md')"
      ]
    }
  ],
  "surfaces": [
    {
      "id": "ada",
      "title": "welcome.md",
      "meta": "Ada",
      "lines": [
        {
          "id": "a-h",
          "text": "Welcome"
        },
        {
          "id": "a-1",
          "text": "Install it first."
        },
        {
          "id": "a-2",
          "text": "Ask in #help.",
          "hidden": true
        },
        {
          "id": "a-save",
          "text": "docs · welcome.md · 3 lines",
          "tag": "saved",
          "hidden": true
        },
        {
          "id": "a-guest",
          "text": "guest: join welcome.md, not signed in",
          "tag": "denied",
          "hidden": true
        }
      ]
    },
    {
      "id": "ben",
      "title": "welcome.md",
      "meta": "Ben",
      "lines": [
        {
          "id": "b-h",
          "text": "Welcome"
        },
        {
          "id": "b-1",
          "text": "Install it first."
        },
        {
          "id": "b-2",
          "text": "Ask in #help.",
          "hidden": true
        }
      ]
    }
  ],
  "steps": [
    {
      "line": 2
    },
    {
      "line": 2,
      "show": [
        "b-2",
        "a-2"
      ],
      "hot": [
        "b-2",
        "a-2"
      ]
    },
    {
      "line": 1,
      "show": [
        "a-save"
      ],
      "hot": [
        "a-save"
      ]
    },
    {
      "line": 0,
      "show": [
        "a-guest"
      ],
      "hot": [
        "a-guest"
      ]
    }
  ],
  "hosts": [
    [
      "Cloudflare",
      "Durable Objects"
    ],
    [
      "Node, Docker",
      "Postgres or Redis",
      "needs configuration"
    ],
    [
      "Vercel",
      "Redis or Postgres",
      "needs configuration"
    ]
  ],
  "off": [
    "Netlify",
    "Deno"
  ]
};

export default spec;
