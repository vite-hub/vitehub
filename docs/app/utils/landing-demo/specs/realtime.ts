// The realtime landing demo. Ported from the landing preview (preview/demos/realtime.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A guest who is not signed in cannot join: authorize: true lets signed-in people only.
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
      "code": "<script setup lang=\"ts\">\nimport { EditorContent, useEditor } from '@tiptap/vue-3'\nimport {\n  useRealtimeTiptap,\n} from 'vite-hub/realtime/vue'\nimport PeopleList from './components/PeopleList.vue'\n\n// Everyone on this page edits the same file\nconst realtime = useRealtimeTiptap('docs', 'welcome.md')\nconst { people, history } = realtime\nconst editor = useEditor({\n  extensions: realtime.extensions.value,\n})\n</script>\n\n<template>\n  <PeopleList :people=\"people\" />\n  <EditorContent :editor=\"editor\" />\n  <button @click=\"history.checkpoint()\">\n    Save version\n  </button>\n</template>"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    // Share rooms through Redis (REDIS_URL) or a Postgres Default Database\n    realtime: true,\n    workspace: true,\n  },\n})",
    "nitro": "import vue from '@vitejs/plugin-vue'\nimport { nitro } from 'nitro/vite'\nimport { vitehub } from 'vite-hub'\nimport { defineConfig } from 'vite'\n\nexport default defineConfig({\n  plugins: [\n    vue(),\n    nitro(),\n    vitehub({\n      host: 'node',\n      // Share rooms through Redis (REDIS_URL) or a Postgres Default Database\n      realtime: true,\n      workspace: true,\n    }),\n  ],\n})",
    "vite": "import vue from '@vitejs/plugin-vue'\nimport { vitehub } from 'vite-hub'\nimport { defineConfig } from 'vite'\n\nexport default defineConfig({\n  plugins: [\n    vue(),\n    vitehub({\n      host: 'node',\n      // Share rooms through Redis (REDIS_URL) or a Postgres Default Database\n      realtime: true,\n      workspace: true,\n    }),\n  ],\n})"
  },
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
      "at": 300,
      "line": 2
    },
    {
      "at": 1000
    },
    {
      "at": 1700,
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
      "at": 3200,
      "line": 1,
      "show": [
        "a-save"
      ],
      "hot": [
        "a-save"
      ]
    },
    {
      "at": 4500,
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
      "Postgres or Redis"
    ],
    [
      "Vercel",
      "Redis or Postgres"
    ]
  ],
  "off": [
    "Netlify",
    "Deno"
  ]
};

export default spec;
