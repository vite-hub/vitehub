// The schedule landing demo. Ported from the landing preview (preview/demos/schedule.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// the cron uses UTC unless you set timeZone.
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "schedule",
  "type": "code-result",
  "label": "Cloudflare · Cron Triggers",
  "summary": "The build writes a Cloudflare cron trigger for daily-report. vitehub schedule run starts it by hand. On Dec 1 it runs at 08:00 UTC, because the cron uses UTC unless timeZone is set.",
  "files": [
    {
      "path": "server/schedules/daily-report.ts",
      "code": "import { defineSchedule } from 'vite-hub/schedule'\n\n// Runs every day at 08:00 UTC.\nexport default defineSchedule({\n  cron: '0 8 * * *',\n  handler({ scheduledAt }) {\n    console.log('Report for', scheduledAt.toISOString())\n  },\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    // Keeps Schedule Run history across restarts\n    kv: true,\n    // Checks for due schedules every minute\n    schedule: true,\n  },\n})",
    "nitro": "import { defineConfig } from 'vite'\nimport { nitro } from 'nitro/vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // Keeps Schedule Run history across restarts\n      kv: true,\n      // Checks for due schedules every minute\n      schedule: true,\n    }),\n    nitro(),\n  ],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // Keeps Schedule Run history across restarts\n      kv: true,\n      // Checks for due schedules every minute\n      schedule: true,\n    }),\n  ],\n})"
  },
  "code": [
    {
      "path": "server/schedules/daily-report.ts",
      "lines": [
        "export default defineSchedule({",
        "cron: '0 8 * * *',",
        "handler({ scheduledAt }) {",
        "console.log('Report for', scheduledAt.toISOString())",
        "},",
        "})"
      ]
    }
  ],
  "rows": [
    {
      "id": "sched",
      "who": "schedule",
      "req": "daily-report · 0 8 * * * · UTC",
      "status": "ok",
      "tone": "ok",
      "note": "The cron uses UTC unless you set timeZone."
    },
    {
      "id": "next",
      "who": "next run",
      "req": "Dec 1, 08:00 UTC",
      "status": "running"
    },
    {
      "id": "last",
      "who": "last run",
      "req": "Report for 2026-12-01T08:00:00.000Z",
      "status": "ok",
      "tone": "ok",
      "body": "Dec 1, 08:00 UTC"
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        0,
        1
      ],
      "show": "sched",
      "hot": "sched"
    },
    {
      "at": 1400,
      "line": 1,
      "show": "next",
      "hot": "next"
    },
    {
      "at": 2900,
      "line": [
        2,
        3
      ],
      "show": "last",
      "hot": "last",
      "set": {
        "next": {
          "req": "Dec 2, 08:00 UTC",
          "status": "waiting"
        }
      }
    }
  ],
  "hosts": [
    [
      "Cloudflare",
      "Cron Triggers"
    ],
    [
      "Vercel",
      "Vercel Cron"
    ],
    [
      "Netlify",
      "Scheduled functions"
    ],
    [
      "Node, Docker",
      "process"
    ],
    [
      "Deno",
      "Deno.cron"
    ]
  ],
  "off": []
};

export default spec;
