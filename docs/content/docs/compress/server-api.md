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

## Streams

A live or larger body is streamed and has no ETag.

- On Node, ViteHub uses `node:zlib` and flushes after each chunk.
- On Web hosts, ViteHub uses `CompressionStream`. It cannot flush each chunk, so a live stream passes through as identity.

## Native Node handlers

A handler that writes to the native Node `res` sits outside the Fetch wrapper. ViteHub does not compress it. Return a `Response` instead, or call `createCompressor()` yourself.
