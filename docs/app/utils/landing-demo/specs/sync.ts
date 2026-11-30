// The sync landing demo. Ported from the landing preview (preview/demos/sync.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// Two devices change the same row: the last write wins for each column.
import type { PinsSpec } from "../types";

const spec: PinsSpec = {
  "key": "sync",
  "type": "pins",
  "label": "Node · SQLite",
  "summary": "The phone is offline. It adds Buy milk and checks Book flights. Both changes wait on the phone, and the page says 2 changes wait for the network. The laptop does not have them yet.",
  "files": [
    {
      "path": "server/sync/todos.ts",
      "code": "import { defineSync } from 'vite-hub/sync'\nimport { todos } from '../databases/default'\n\n// One file is one synced table, at /_vitehub/sync/todos\nexport default defineSync({\n  table: todos,\n  where: ({ user }) => user ? { ownerId: user.id } : false,\n})"
    },
    {
      "path": "app/pages/todos.vue",
      "code": "<script setup lang=\"ts\">\nconst todos = useSync('todos')\nconst title = ref('')\n</script>\n\n<!-- Rows show at once, also offline and after a reload -->\n<template>\n  <form @submit.prevent=\"todos.insert({ title }); title = ''\">\n    <input v-model=\"title\">\n  </form>\n  <ul>\n    <li v-for=\"todo in todos.rows\" :key=\"todo.id\">\n      <input type=\"checkbox\" :checked=\"todo.done\" @change=\"todos.update(todo.id, { done: !todo.done })\">\n      {{ todo.title }}\n    </li>\n  </ul>\n  <p v-if=\"todos.queued\">{{ todos.queued }} changes wait for the network</p>\n</template>"
    }
  ],
  "code": [
    {
      "path": "server/sync/todos.ts",
      "lines": [
        "  table: todos,",
        "  where: ({ user }) => user ? { ownerId: user.id } : false,"
      ]
    },
    {
      "path": "app/pages/todos.vue",
      "lines": [
        "  <form @submit.prevent=\"todos.insert({ title }); title = ''\">",
        "      <input type=\"checkbox\" :checked=\"todo.done\" @change=\"todos.update(todo.id, { done: !todo.done })\">",
        "  <p v-if=\"todos.queued\">{{ todos.queued }} changes wait for the network</p>"
      ]
    }
  ],
  "surfaces": [
    {
      "id": "phone",
      "title": "/todos",
      "meta": "Phone · offline",
      "lines": [
        {
          "id": "p-1",
          "text": "Book flights",
          "box": false
        },
        {
          "id": "p-2",
          "text": "Buy milk",
          "box": false,
          "tag": "queued",
          "hidden": true
        },
        {
          "id": "p-q",
          "text": "2 changes wait for the network",
          "cls": "dim",
          "hidden": true
        }
      ]
    },
    {
      "id": "laptop",
      "title": "/todos",
      "meta": "Laptop",
      "lines": [
        {
          "id": "l-1",
          "text": "Book flights",
          "box": false
        }
      ]
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": 2,
      "show": "p-2",
      "hot": "p-2"
    },
    {
      "at": 1500,
      "line": 3,
      "set": {
        "p-1": {
          "box": true,
          "tag": "queued"
        }
      },
      "hot": "p-1"
    },
    {
      "at": 2700,
      "line": 4,
      "show": "p-q",
      "hot": "p-q"
    },
    {
      "at": 3900,
      "line": [
        0,
        1
      ],
      "hot": [
        "l-1"
      ]
    },
    {
      "at": 4900,
      "line": 4,
      "hot": [
        "p-2",
        "p-q"
      ]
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
    ]
  ],
  "off": [
    "Deno"
  ]
};

export default spec;
