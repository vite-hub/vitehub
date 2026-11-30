// The device landing demo. Ported from the landing preview (preview/demos/device.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A refresh that gets a 500 goes to error as DEVICE_FETCH_FAILED. The stored list stays and the error is not stored.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "device",
  "type": "code-result",
  "label": "browser · stored copy",
  "summary": "The device opens before the first render, so Ada's project list shows at once from the stored copy. The server answer then updates it. A later 500 does not replace the list.",
  "files": [
    {
      "path": "src/main.ts",
      "code": "import { createApp } from 'vue'\nimport { openDevice } from 'vite-hub/device'\nimport App from './App.vue'\n\nawait openDevice({ version: '1' })\ncreateApp(App).mount('#app')"
    },
    {
      "path": "components/ProjectList.vue",
      "code": "<script setup lang=\"ts\">\nimport { useStoredFetch } from 'vite-hub/device/vue'\n\ninterface Project { id: string, name: string }\n\nconst { data: projects, status, storedAt } = useStoredFetch<Project[]>(\n  '/api/projects',\n  { default: () => [] },\n)\n</script>\n\n<template>\n  <p v-if=\"storedAt\">Saved {{ storedAt.toLocaleString() }}.</p>\n  <p v-if=\"status === 'pending'\">Checking for changes…</p>\n  <p v-else-if=\"status === 'error'\">Could not load the latest projects.</p>\n  <ul>\n    <li v-for=\"project in projects\" :key=\"project.id\">\n      {{ project.name }}\n    </li>\n  </ul>\n</template>"
    }
  ],
  "code": [
    {
      "path": "src/main.ts",
      "lines": [
        "await openDevice({ version: '1' })",
        "createApp(App).mount('#app')"
      ]
    },
    {
      "path": "components/ProjectList.vue",
      "lines": [
        "const { data: projects, status, storedAt } = useStoredFetch<Project[]>(",
        "'/api/projects',",
        "{ default: () => [] },"
      ]
    }
  ],
  "rows": [
    {
      "id": "list",
      "req": "Project list",
      "status": "stored",
      "body": "3 projects, shown at once"
    },
    {
      "id": "fetch",
      "req": "GET /api/projects",
      "status": "loading",
      "body": "the stored list stays on screen"
    },
    {
      "id": "err",
      "req": "GET /api/projects",
      "status": "500",
      "tone": "err",
      "body": "DEVICE_FETCH_FAILED · the stored list stays",
      "note": "An error is never stored."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        0,
        1,
        2
      ],
      "show": "list",
      "hot": "list"
    },
    {
      "at": 1300,
      "line": [
        2,
        3,
        4
      ],
      "show": "fetch",
      "hot": "fetch"
    },
    {
      "at": 2400,
      "line": [
        2,
        3,
        4
      ],
      "set": {
        "fetch": {
          "status": "200",
          "tone": "ok",
          "body": "4 projects, stored again"
        }
      },
      "hot": "fetch"
    },
    {
      "at": 3800,
      "line": [
        2,
        3,
        4
      ],
      "show": "err",
      "hot": "err"
    }
  ],
  "hosts": [],
  "off": []
};

export default spec;
