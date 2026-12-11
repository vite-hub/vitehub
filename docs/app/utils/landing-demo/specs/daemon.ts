import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "daemon",
  "type": "code-result",
  "label": "Node · Database lease",
  "summary": "Server web-1 starts stream-reader from cursor 0 and saves cursor 5. On deploy, signal aborts and onStop runs. After web-1 misses heartbeats, web-2 takes the lease and resumes from cursor 5.",
  "files": [
    {
      "path": "server/daemons/stream-reader.ts",
      "code": "import { setInterval } from 'node:timers/promises'\nimport { defineDaemon } from 'vite-hub/daemon'\n\nexport default defineDaemon<{ cursor: number }>({\n  async run({ name, signal, state, onStop }) {\n    let cursor = (await state.get())?.cursor ?? 0\n    onStop(() => console.log(`${name} stopped at ${cursor}`))\n    for await (const _ of setInterval(2000, undefined, { signal })) {\n      cursor += 1\n      await state.set({ cursor })\n    }\n  },\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    database: true,\n  },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      database: true,\n    }),\n  ],\n})"
  },
  "code": [
    {
      "path": "server/daemons/stream-reader.ts",
      "lines": [
        "let cursor = (await state.get())?.cursor ?? 0",
        "onStop(() => console.log(`${name} stopped at ${cursor}`))",
        "for await (const _ of setInterval(2000, undefined, { signal })) {",
        "await state.set({ cursor })"
      ]
    }
  ],
  "rows": [
    {
      "id": "start",
      "who": "web-1 · holder",
      "req": "stream-reader",
      "status": "running",
      "tone": "ok",
      "body": "{ \"cursor\": 5 }",
      "note": "web-1 holds the lease and saves the cursor."
    },
    {
      "id": "stop",
      "who": "web-1 · deploy",
      "req": "signal aborted",
      "status": "stopped",
      "tone": "ok",
      "body": "stream-reader stopped at 5",
      "note": "onStop() runs within the 25s shutdownTimeout."
    },
    {
      "id": "crash",
      "who": "web-1 · crashed",
      "req": "heartbeat missed",
      "status": "stopped",
      "tone": "err",
      "note": "No heartbeat for 30 seconds releases the lease."
    },
    {
      "id": "takeover",
      "who": "web-2 · new holder",
      "req": "stream-reader",
      "status": "running",
      "tone": "ok",
      "body": "{ \"cursor\": 6 }",
      "note": "web-2 reads cursor 5 from state and continues."
    }
  ],
  "steps": [
    { "line": [0, 3], "show": "start", "hot": "start" },
    { "line": [1, 2], "show": "stop", "hot": "stop" },
    { "line": 2, "show": "crash", "hot": "crash" },
    { "line": [0, 3], "show": "takeover", "hot": "takeover" }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Nitro plugin"
    ],
    [
      "Cloudflare",
      "Durable Object"
    ],
    [
      "Vercel",
      "Vercel Daemon"
    ]
  ],
  "off": [
    "Netlify",
    "Deno"
  ]
};

export default spec;
