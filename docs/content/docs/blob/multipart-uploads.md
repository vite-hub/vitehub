---
title: Blob multipart uploads
description: Upload large files in parts with one server route and a client that sends each part, then joins them.
navigation.title: multipart uploads
navigation.order: 9
icon: i-lucide-upload
---

Use multipart uploads for files too large for one request. The client splits
the file into parts. The server stores each part until `complete()` joins them.
The `fs`, `cloudflare` (R2 binding and R2 over HTTP), `vercel`, `s3`, `minio`,
and `azure` drivers support it. The `gcs` driver takes chunks in order only, so
it returns `BLOB_OPERATION_UNSUPPORTED`, like `netlify-blobs`.

Create one route with `action` and `pathname` params:

```ts [server/api/files/multipart/[action]/[...pathname].ts]
import { defineEventHandler } from 'vite-hub/server'
import { blob } from 'vite-hub/blob'

export default defineEventHandler(async (event) => {
  // Authorize the request here. The client chooses the pathname.
  const [error, result] = await blob.handleMultipartUpload(event)
  if (error) throw error
  return result
})
```

The route answers four requests:

| Action | Method | Request | Result |
| --- | --- | --- | --- |
| `create` | `POST` | JSON `{ contentType?, size? }` | `{ action, pathname, uploadId }` |
| `upload` | `PUT` | `?uploadId=…&partNumber=…`, part bytes | `{ action, part }` |
| `complete` | `POST` | `?uploadId=…`, JSON `{ parts }` | `{ action, object }` |
| `abort` | `DELETE` | `?uploadId=…` | `{ action }` |

Pass `{ create: { contentType, prefix, addRandomSuffix } }` to set create
options on the server. This `contentType` replaces the one the client sends.

Pass `ensure` to limit the upload, with the same options as
[`ensureBlob()`](/docs/blob/server-api#ensureblobblob-options). The client chooses the pathname and
the content type, so set it when users who are not fully trusted can upload:

```ts [server/api/files/multipart/[action]/[...pathname].ts]
import { defineEventHandler } from 'vite-hub/server'
import { blob } from 'vite-hub/blob'

export default defineEventHandler(async (event) => {
  // Authorize the request here. The client chooses the pathname.
  const [error, result] = await blob.handleMultipartUpload(event, {
    ensure: { maxSize: '1GB', types: ['video'] },
  })
  if (error) throw error
  return result
})
```

- `create` checks `types` against the content type. It also checks `maxSize`
  against the `size` that the client declares.
- `upload` rejects a part that is larger than `maxSize`. A `Content-Length`
  above `maxSize` gets a 413 error before the part is read.
- `complete` deletes the joined object and throws a 400 error when it is larger
  than `maxSize` or its stored content type fails `types`.

In Vue, `useMultipartUpload()` sends the parts and tracks progress:

```vue [app/components/VideoUpload.vue]
<script setup lang="ts">
const uploadVideo = useMultipartUpload('/api/files/multipart', { concurrency: 2 })
const task = shallowRef<ReturnType<typeof uploadVideo>>()

async function onChange(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  task.value = uploadVideo(file)
  const object = await task.value.completed
  console.log(object?.pathname)
}
</script>

<template>
  <input type="file" accept="video/*" @change="onChange">
  <progress v-if="task" :value="task.progress.value" max="100" />
</template>
```

`partSize` defaults to 10 MiB. Vercel Blob and R2 need at least 5 MiB for every
part except the last. `task.abort()` stops the upload and sends `abort`. Then
`completed` resolves with `undefined`.

Server code can also run an upload directly:

```ts [server/utils/copy-large-file.ts] fragment
import { blob } from 'vite-hub/blob'

const [createError, upload] = await blob.createMultipartUpload('exports/report.csv')
if (createError) throw createError
const [partError, part] = await upload.uploadPart(1, firstChunk)
if (partError) throw partError
const [completeError, object] = await upload.complete([part])
if (completeError) throw completeError
```

| Driver | Upload state | Notes |
| --- | --- | --- |
| `fs` | Parts under `<base>/.vitehub/multipart/<uploadId>/` | `complete()` checks each part's etag while it copies the parts into the final file one after another, so it does not hold the whole file in memory. `abort()` deletes the parts. |
| `cloudflare` | R2 multipart upload | Uses the R2 binding when available. R2 over HTTP also supports multipart uploads. |
| `vercel` | Vercel multipart upload | The upload ID encodes the Vercel key. Access always comes from the store config. `abort()` does nothing. Vercel discards unfinished uploads. |
| `s3`, `minio` | S3-compatible multipart upload | The provider keeps the parts until the upload completes or is aborted. |
| `azure` | Azure block upload | The provider stages blocks and commits them when the upload completes. |

The client for any framework is `vite-hub/blob/client`, with `uploadFiles()`
and `createMultipartUploader()`. The Vue composables use it. Pass `onProgress`
to `uploadFiles()` to get progress from 0 to 100. The files then go through
XMLHttpRequest, because `fetch` cannot report progress. With progress, the
browser sends a CORS preflight (`OPTIONS`) even for a simple multipart POST, so a
cross-origin upload route must answer it.
