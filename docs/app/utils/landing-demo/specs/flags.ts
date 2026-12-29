import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "flags",
  "type": "rule",
  "label": "Node · Database",
  "summary": "Ada chose the new editor and gets true. Grace did not and gets false. vitehub flags set newEditor false turns it off for both, with no deploy.",
  "files": [
    {
      "path": "server/flags.ts",
      "code": "import { defineFlags } from 'vite-hub/flags'\n\nexport default defineFlags({\n  newEditor: {\n    description: 'The new editor.',\n    default: false,\n    public: true,\n    userChoice: true,\n  },\n})"
    },
    {
      "path": "app/pages/editor.vue",
      "code": "<script setup lang=\"ts\">\nimport { useFlags } from 'vite-hub/flags/vue'\n\nconst flags = useFlags()\n</script>\n\n<template>\n  <NewEditor v-if=\"flags.newEditor\" />\n  <OldEditor v-else />\n</template>"
    }
  ],
  "code": [
    {
      "path": "server/flags.ts",
      "lines": [
        "default: false,",
        "userChoice: true,"
      ]
    },
    {
      "path": "app/pages/editor.vue",
      "lines": [
        "<NewEditor v-if=\"flags.newEditor\" />"
      ]
    }
  ],
  "rows": [
    {
      "id": "ada",
      "req": "GET /_vitehub/flags · Ada, chose true",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "{ \"flags\": { \"newEditor\": true }, \"signedIn\": true }"
    },
    {
      "id": "grace",
      "req": "GET /_vitehub/flags · Grace, no choice",
      "status": "200",
      "verdict": "deny",
      "body": "{ \"flags\": { \"newEditor\": false }, \"signedIn\": true }"
    },
    {
      "id": "kill",
      "req": "vitehub flags set newEditor false",
      "status": "set",
      "tone": "err",
      "verdict": "deny",
      "body": "Ada and Grace get false on the next request"
    }
  ],
  "primaryFiles": {
    "ada": "server/flags.ts"
  },
  "steps": [
    {
      "line": [
        0,
        1,
        2
      ],
      "show": "ada",
      "hot": "ada"
    },
    {
      "line": 0,
      "show": "grace",
      "hot": "grace"
    },
    {
      "show": "kill",
      "hot": "kill"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Database"
    ],
    [
      "Cloudflare",
      "Database"
    ],
    [
      "Vercel",
      "Database"
    ],
    [
      "Netlify",
      "Database"
    ]
  ],
  "off": []
};

export default spec;
