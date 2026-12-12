---
title: Blob limits and errors
description: The host limits that Blob checks in production and in development, and the error codes it returns.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Handle Blob errors

Each Blob method returns `[error, value]`. On success, `error` is `undefined`. Failure codes include `BLOB_CONFLICT`, `BLOB_INVALID_CURSOR`, `BLOB_NOT_FOUND`, `BLOB_OPERATION_FAILED`, `BLOB_PATHNAME_TOO_LONG`, and [`BLOB_STORE_ACCESS_MISMATCH`](/docs/blob/diagnostics/blob_store_access_mismatch). Invalid options return a `400` code such as `BLOB_LIST_LIMIT_INVALID`; unsupported driver operations return `BLOB_OPERATION_UNSUPPORTED` (`501`; see [Capabilities](/docs/blob/server-api#capabilities)). Every error exposes `why`, `fix`, `docs` ([Blob diagnostics](/docs/blob/diagnostics)), and optional `cause`. Invalid arguments and configuration errors throw instead. See [Server API](/docs/blob/server-api).

```ts [server/api/notes.post.ts]
import { defineEventHandler } from 'vite-hub/server'
import { blob } from 'vite-hub/blob'

export default defineEventHandler(async () => {
  const [error, object] = await blob.put('notes/hello.txt', 'Hello')
  if (error) {
    console.error(error.code, error.why, error.cause)
    throw error
  }
  return { pathname: object.pathname }
})
```

`JSON.stringify(error)` includes only `name`, `code`, `why`, `fix`, and `docs`. It does not include `cause` or `stack`, because provider errors can contain credentials or private data.

## See cache failures in logs

Some Blob failures do not fail the operation: a cache read or write, the cleanup of derived files, a media record write, and the metadata and hash files of the `fs` driver. With the evlog Nitro module, added through `vitehub({ observability })` or by hand, Blob logs each one with a `blob` field:

```json
{ "level": "warn", "blob": { "op": "transform-cache-write", "store": "photos", "driver": "cloudflare", "code": "ECONNRESET" } }
```

| Field | Meaning |
| --- | --- |
| `op` | `transform-cache-read`, `transform-cache-write`, `derived-cache-cleanup`, `media-record-write`, `fs-hash-cache-write`, or `fs-metadata-rekey`. |
| `store`, `driver` | The store and its driver. The `fs` driver operations have no store. |
| `code` | The `code` of the error, such as `ENOSPC`, else its class name. |

Failures in `serve()` attach to the request's wide event. Background failures emit standalone `{ action: "blob", message, blob }` events containing only a fixed message and `code`, never error messages, pathnames, or file contents. The `fs` driver logs each `op` once per process. Without evlog (or with `enabled: false`), Blob logs to the server console.

## Limits

ViteHub checks these host limits before the provider sees the request:

| Host | Limit | Result |
| --- | --- | --- |
| [Cloudflare R2](https://developers.cloudflare.com/r2/platform/limits/) | Object key of at most 1,024 bytes in UTF-8 | `BLOB_PATHNAME_TOO_LONG` |
| [Vercel Functions](https://vercel.com/docs/functions/limitations#request-body-size) | Request body of at most 4.5 MB | HTTP `413` |

A `cloudflare` store checks the key in `put()`, `get()`, `head()`, `delete()`, `serve()`, `sign()`, and multipart uploads, in production and `vite dev`. `serve()` answers such a key with a `400` response. Other drivers keep their own limits.

On Vercel, request bodies over 4.5 MB return `413 FUNCTION_PAYLOAD_TOO_LARGE` before your function runs. When targeting Vercel (`vitehub({ host: 'vercel' })` or the Vercel Nitro preset), `vite dev` mirrors this limit: `blob.handleUpload()` and the `upload` action of `blob.handleMultipartUpload()` throw an H3 `413` above 4,500,000 bytes. For larger files, use [direct uploads](/docs/blob/server-api#direct-uploads). See the [Vercel Blob guide](/docs/guides/vercel-blob#vercel-blob-limits).

## Codes

### BLOB_CONFLICT

`blob.copy()` or a media move found a file at the target pathname, or a folder removal found files in the folder. Pass `{ overwrite: true }` to replace the file. A `put()` returns it when its `ifMatch` or `overwrite: false` condition does not hold: read the file again, and retry with its new `etag`.

### BLOB_NOT_FOUND

The file does not exist. The error has `statusCode: 404`, but H3 answers the status of a thrown error only for its own `HTTPError`, so a route that rethrows it answers `500`. Map the code in the route: `if (error?.code === 'BLOB_NOT_FOUND') throw new HTTPError({ status: 404 })`.

### BLOB_OPERATION_FAILED

The provider failed. Read `error.cause` for the provider error.

### BLOB_OPERATION_UNSUPPORTED

The driver cannot do this operation, such as multipart uploads on `gcs` or `netlify-blobs`. Read `blob.capabilities` first. Each `false` flag has a reason in the capability object. Blob methods return this code as the error value, so check `error` before you use the result.

### BLOB_PATHNAME_TOO_LONG

The pathname is too long for the store. Cloudflare R2 accepts keys of at most 1,024 bytes in UTF-8, after `prefix` and `addRandomSuffix`. A non-ASCII character takes two to four bytes. `error.why` has the size. Use a shorter pathname.
