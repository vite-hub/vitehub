---
title: Blob
layout: landing
navigation.title: Overview
description: Save uploads and other files from your server, then read or serve them with the same code on every host.
navigation.order: 1
icon: i-lucide-files
---

::product-hero{headline="Store and serve user uploads from your server." tagline="Save files with `blob.put()` and `blob.handleUpload()` across local disk, R2, Vercel Blob, Netlify, or S3." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="blob"}
::

::code-tree{feature="blob"}
:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // On Node, files are saved in .vitehub/data/blob
    blob: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // On Node, files are saved in .vitehub/data/blob
      blob: true,
    }),
    nitro(),
  ],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // On Node, files are saved in .vitehub/data/blob
      blob: true,
    }),
  ],
})
```
:::

```ts [server/api/avatars.post.ts]
import { defineEventHandler } from 'h3'
import { blob } from 'vite-hub/blob'

// Check who may upload before this call
export default defineEventHandler(async (event) => {
  const [error, files] = await blob.handleUpload(
    event,
    {
      formKey: 'files',
      ensure: { maxSize: '8MB', types: ['image'] },
      put: { prefix: 'avatars', addRandomSuffix: true },
    },
  )
  if (error) throw error
  return files
})
```

```vue [app/pages/upload.vue]
<script setup lang="ts">
import { useUpload } from 'vite-hub/blob/vue'

// Send one file to the upload route
const upload = useUpload('/api/avatars', {
  multiple: false,
})

async function onChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = await upload(input)
  console.log(file?.pathname)
}
</script>

<template>
  <input
    type="file"
    accept="image/*"
    @change="onChange"
  >
</template>
```

```ts [server/api/notes.post.ts]
import { defineEventHandler } from 'h3'
import { blob } from 'vite-hub/blob'

// Save text as a file and return its details
export default defineEventHandler(async () => {
  const [error, file] = await blob.put(
    'notes/hello.txt',
    'Hello from ViteHub',
    { contentType: 'text/plain' },
  )
  if (error) throw error
  return file
})
```
::

## Pick it when

Pick Blob for uploads and binary files. Pick KV for keyed settings, or Database for SQL tables.

::product-features
  :::product-feature-item{title="Check uploads first" icon="i-lucide-shield-check" to="/docs/blob/server-api#upload-files"}
  Authorize, then check sizes and types with `blob.handleUpload()`. Set `maxFiles` to refuse big bodies.
  :::

  :::product-feature-item{title="Upload big files directly" icon="i-lucide-cloud-upload" to="/docs/blob/server-api#direct-uploads"}
  `direct: true` skips host body caps. Needs `VITEHUB_SECRET`, CORS, R2 S3 keys, a Vercel token. Netlify posts through your app.
  :::

  :::product-feature-item{title="Serve private files safely" icon="i-lucide-lock" to="/docs/blob/server-api#signed-requests"}
  Sign expiring links with `blob.sign()` on `fs`, R2, S3-style stores. Vercel signs uploads only. `serve` needs `access: "public"` or `authorize: true`.
  :::

  :::product-feature-item{title="Know each host's limits" icon="i-lucide-gauge" to="/docs/blob/limits-and-errors#limits"}
  R2 caps keys at 1,024 UTF-8 bytes. Local `fs` is single-host.
  :::
::

## Next

- [Upload your first file](/docs/blob/get-started)
- [Read the server API](/docs/blob/server-api)
- [Compare hosts](/docs/blob/hosts)

::agent-only{skill="blob"}
Use Blob for binary objects such as uploads, generated files, images, and exports. Turn Blob on with `vitehub add blob`, and pass `--option blob.driver=<driver>` where the host needs an explicit driver. Use the same Blob handle in application code when moving between local and hosted storage.

Keep object keys and authorization in application code. `serve` needs `access: "public"`, which sends every object of the served store to anyone, or `authorize: true`, which requires an authenticated session. `put()` has no per-object `access`. Treat filesystem Blob storage as one-host storage.

Accept uploads with `blob.handleUpload(event, { ensure })` and authorize the request in the route first. For files larger than the host's request body limit, such as 4.5 MB on Vercel, pass `direct: true` to `handleUpload()` and to `useUpload()`, so the browser sends the file straight to storage. Direct uploads need `VITEHUB_SECRET`, and on R2, S3, GCS, or Azure a bucket CORS rule that allows `PUT` from the app origin; Netlify Blobs falls back to a form upload. Copy a file with `blob.copy(from, to)`; it returns `BLOB_CONFLICT` when `to` exists, unless you pass `{ overwrite: true }`. To move a file, delete the source after the copy.

Prove upload, read, list, and delete with the selected driver. For hosted output, inspect the generated binding and verify access rules with a real request.
::
