// The blob landing demo. Ported from the landing preview (preview/demos/blob.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// notes.pdf is not an image: ensure rejects it before anything is saved
import type { CodeResultSpec } from "../types";

const spec: CodeResultSpec = {
  "key": "blob",
  "type": "code-result",
  "label": "Node · fs",
  "summary": "ada.png uploads and saves under avatars with a random suffix. notes.pdf fails the image check and nothing is saved.",
  "files": [
    {
      "path": "server/api/avatars.post.ts",
      "code": "import { defineEventHandler } from 'h3'\nimport { blob } from 'vite-hub/blob'\n\n// Check who may upload before this call\nexport default defineEventHandler(async (event) => {\n  const [error, files] = await blob.handleUpload(\n    event,\n    {\n      formKey: 'files',\n      ensure: { maxSize: '8MB', types: ['image'] },\n      put: { prefix: 'avatars', addRandomSuffix: true },\n    },\n  )\n  if (error) throw error\n  return files\n})"
    }
  ],
  "config": {
    "nuxt": "export default defineNuxtConfig({\n  modules: ['vite-hub/nuxt'],\n  vitehub: {\n    host: 'node',\n    // On Node, files are saved in .vitehub/data/blob\n    blob: true,\n  },\n})",
    "nitro": "import { nitro } from 'nitro/vite'\nimport { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // On Node, files are saved in .vitehub/data/blob\n      blob: true,\n    }),\n    nitro(),\n  ],\n})",
    "vite": "import { defineConfig } from 'vite'\nimport { vitehub } from 'vite-hub'\n\nexport default defineConfig({\n  plugins: [\n    vitehub({\n      host: 'node',\n      // On Node, files are saved in .vitehub/data/blob\n      blob: true,\n    }),\n  ],\n})"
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
      "body": "[{ \"pathname\": \"avatars/ada-x7k2.png\" }]"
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
      "at": 300,
      "line": [
        0,
        3
      ],
      "show": "png",
      "hot": "png"
    },
    {
      "at": 1500,
      "line": [
        4,
        5
      ],
      "hot": "png"
    },
    {
      "at": 2700,
      "line": 9,
      "hot": "png"
    },
    {
      "at": 3900,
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
