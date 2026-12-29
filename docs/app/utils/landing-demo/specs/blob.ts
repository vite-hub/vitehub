import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "blob",
  "type": "code-result",
  "label": "Node · fs",
  "summary": "ada.png uploads and saves under avatars with a random suffix. notes.pdf fails the image check and nothing is saved.",
  "files": [
    {
      "path": "server/api/avatars.post.ts",
      "code": "import { defineEventHandler } from 'vite-hub/server'\nimport { blob } from 'vite-hub/blob'\n\n// Check who may upload before this call\nexport default defineEventHandler(async (event) => {\n  const [error, files] = await blob.handleUpload(\n    event,\n    {\n      formKey: 'files',\n      ensure: { maxSize: '8MB', types: ['image'] },\n      put: { prefix: 'avatars', addRandomSuffix: true },\n    },\n  )\n  if (error) throw error\n  return files\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: { host: 'node', blob: true },\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [vitehub({ host: 'node', blob: true })],\n})"
  },
  "code": [
    {
      "path": "server/api/avatars.post.ts",
      "lines": [
        "const [error, files] = await blob.handleUpload(",
        "  event,",
        "  {",
        "    formKey: 'files',",
        "    ensure: { maxSize: '8MB', types: ['image'] },",
        "    put: { prefix: 'avatars', addRandomSuffix: true },",
        "  },",
        ")",
        "if (error) throw error",
        "return files"
      ]
    }
  ],
  "rows": [
    {
      "id": "png",
      "req": "POST /api/avatars · ada.png, 84 KB",
      "status": "200",
      "tone": "ok",
      "body": "[{ \"pathname\": \"avatars/ada-3f9c1a7e.png\" }]"
    },
    {
      "id": "pdf",
      "req": "POST /api/avatars · notes.pdf",
      "status": "400",
      "tone": "err",
      "body": "File type is invalid, must be: image",
      "note": "Nothing is stored."
    }
  ],
  "steps": [
    {
      "line": [
        0,
        3
      ],
      "show": "png",
      "hot": "png"
    },
    {
      "line": [
        4,
        5
      ],
      "hot": "png"
    },
    {
      "line": 9,
      "hot": "png"
    },
    {
      "line": [
        4,
        8
      ],
      "show": "pdf",
      "hot": "pdf"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "fs or S3"
    ],
    [
      "Cloudflare",
      "R2"
    ],
    [
      "Vercel",
      "Vercel Blob"
    ],
    [
      "Netlify",
      "Netlify Blobs"
    ],
    [
      "Deno",
      "S3"
    ]
  ],
  "off": []
};

export default spec;
