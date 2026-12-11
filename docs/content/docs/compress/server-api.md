---
title: Compress server API
description: Wrap one Response with createCompressor(), and learn which responses get a coding, a weak ETag, and a 304 reply.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `createCompressor` from `vite-hub/compress` | Build a compressor that wraps one `Response`. |
| `notModified` from `vite-hub/compress` | Answer a conditional request with 304 before a route builds its body. |

With `compress` set in the ViteHub options, ViteHub wraps every Nitro 3 Fetch response. You call `createCompressor()` only for code that builds its own `Response`.

## Create a compressor

`createCompressor(options)` returns an object with one method, `respond(request, response)`. It returns a new `Response`.

```ts [server/routes/report.ts]
import { createCompressor } from 'vite-hub/compress'

const compressor = createCompressor({
  encodings: ['br', 'gzip'],
  threshold: 1024,
  etag: true,
})

export default async function handler(request: Request) {
  const report = { rows: Array.from({ length: 100 }, (_, id) => ({ id, ok: true })) }
  const upstream = new Response(JSON.stringify(report), {
    headers: { 'Content-Type': 'application/json' },
  })
  return compressor.respond(request, upstream)
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `encodings` | `["zstd", "br", "gzip"]` | The codings that the compressor may pick. |
| `threshold` | `1024` | The smallest body size in bytes to compress. |
| `etag` | `true` | Add a weak ETag and answer a matching request with 304. |

## What gets compressed

ViteHub compresses these media types:

- `text/*`, except `text/event-stream`
- JSON, JavaScript, and XML
- SVG
- Types that end in `+json` or `+xml`
- `application/wasm`

A response is left as it is when it has a `Content-Encoding` header already, has a `Cache-Control: no-transform` header, is smaller than `threshold`, or is not one of these types. The request needs an `Accept-Encoding` header that names a coding in your list.

A compressed response gets `Vary: Accept-Encoding`.

## ETag and 304

A settled body up to 1 MiB gets a weak ETag in this form: `W/"<hex length>-<SHA-1 base64url>"`. The ETag stays the same for every coding, so a client can send it back after any `Accept-Encoding`.

When `If-None-Match` matches, ViteHub returns 304 with no body. The 304 reply keeps `Set-Cookie`, CORS headers, and security headers of the original response.

A route with `Cache-Control: no-transform` skips the coding and keeps the weak ETag and the 304 reply.

## Answer 304 before the work

The automatic ETag is a hash of the body, so the route still builds the whole body on every request. When a route knows its version up front, such as a cache key, a build id, or the date its data last changed, call `notModified(request, etag)` first. It returns a 304 `Response` when the client already has that version, and `undefined` when the route should build the body.

```ts [server/routes/api/downloads/[name].get.ts]
import { defineHandler, getRouterParam } from 'vite-hub/server'
import { notModified } from 'vite-hub/compress'

export default defineHandler(async (event) => {
  const name = getRouterParam(event, 'name')!
  const until = lastSaturday()
  const etag = `W/"${encodeURIComponent(name)}-${until}"`
  return notModified(event.req, etag, { headers: { 'Cache-Control': 'max-age=3600' } })
    ?? Response.json(await loadDownloads(name, until), {
      headers: { 'ETag': etag, 'Cache-Control': 'max-age=3600' },
    })
})
```

The `etag` must be a quoted entity-tag such as `W/"v1"` or `"v1"`. A bare value throws `COMPRESS_OPTION_INVALID`. Set the same tag on the full response: the compressor keeps a route's `ETag` and marks it weak when it encodes the body, and `notModified` compares tags the weak way, so both forms match. Requests other than GET and HEAD always get `undefined`.

## Streams

A live or larger body is streamed and has no ETag.

- On Node, ViteHub uses `node:zlib` and flushes after each chunk.
- On Web hosts, ViteHub uses `CompressionStream`. It cannot flush each chunk, so a live stream passes through as identity.

## Native Node handlers

A handler that writes to the native Node `res` sits outside the Fetch wrapper. ViteHub does not compress it. Return a `Response` instead, or call `createCompressor()` yourself.
