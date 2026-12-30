---
title: Compress server API
description: Compress one Response, inspect the decision and timing, or answer a conditional request with 304.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `createCompressor` from `vite-hub/compress` | Build a compressor that wraps one `Response`. |
| `notModified` from `vite-hub/compress` | Answer a conditional request with 304 before a route builds its body. |

When you enable `compress`, ViteHub wraps Nitro 3 Fetch responses for you. To inspect that wrapper in development, read the [Server-Timing header](/docs/compress/hosts#local-and-offline-dev). Use `createCompressor()` when you handle compression yourself.

## Create a compressor

`createCompressor(options)` returns a `Compressor`. Choose one method per response. Both can consume the input body.

- Use `await compressor.respond(request, upstream)` to get the final `Response`.
- Use `await compressor.respondWithDecision(request, upstream)` to get a `CompressResult` with that response, the decision and the elapsed time.

For example, this route handles its own compression. Leave the automatic wrapper off for this route.

```ts [server/api/report.get.ts]
import { createCompressor } from 'vite-hub/compress'
import { defineHandler } from 'vite-hub/server'

const compressor = createCompressor()

export default defineHandler((event) => {
  const rows = Array.from({ length: 200 }, (_, id) => ({ id }))
  return compressor.respond(event.req, Response.json({ rows }))
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `encodings` | `["zstd", "br", "gzip"]` | The available encodings, in order of preference for ties. |
| `threshold` | `1024` bytes | Skip smaller buffered bodies when the client accepts uncompressed data. |
| `etag` | `true` | Add a weak ETag and answer a matching request with 304. |

## Inspect a decision

This request accepts gzip. The body is smaller than the default threshold, so the compressor sends it uncompressed.

```ts [scripts/compress.ts]
import { createCompressor } from 'vite-hub/compress'

const compressor = createCompressor()
const request = new Request('https://example.com/report', {
  headers: { 'Accept-Encoding': 'gzip' },
})
const upstream = Response.json({ rows: 3 })
const { response, decision } = await compressor.respondWithDecision(request, upstream)

console.log(response.status, decision)
```

The script prints `200 identity:threshold`. Change the header to `gzip, identity;q=0` and it prints `200 gzip`.

- `response` is ready to return to the client.
- `durationMs` measures the time to prepare the response in milliseconds. It excludes stream delivery. A direct call adds no `Server-Timing` header.
- `decision` is a `CompressDecision`. An `identity:` prefix means the body stays uncompressed.

| Decision | Meaning |
| --- | --- |
| `gzip`, `br`, `zstd` | The compressor used this encoding. |
| `identity:threshold` | The buffered body was below the threshold. |
| `identity:incompressible` | Compression did not reduce the size. |
| `identity:negotiated` | The request selected no encoding or preferred uncompressed data. |
| `identity:type` | The media type does not qualify for compression. |
| `identity:no-transform` | The response forbids transformation. |
| `identity:live` | The encoder cannot flush when a live stream pauses. |
| `identity:error` | The encoder failed to compress the body or start the stream. The original body was sent. |
| `identity:host` | ViteHub left compression to the host, or you passed `encodings: []`. |
| `identity:dev`, `identity:off` | The managed wrapper skipped compression in development or by configuration. |
| `not-modified` | The client has a matching version. The response is 304. |
| `not-acceptable` | No allowed encoding could be sent. The response is [406](/docs/compress/limits-and-errors#http-406). |
| `passthrough` | The compressor skipped the body, for example on a HEAD request or an already encoded response. |

A custom `Compressor` must provide both methods. If a function only calls `respond`, accept `Pick<Compressor, 'respond'>` so tests can supply just that method.

## What gets compressed

ViteHub compresses these media types:

- `text/*`, except `text/event-stream`
- JSON, JavaScript, and XML
- SVG
- Types that end in `+json` or `+xml`
- `application/wasm`

ViteHub skips responses that already have a `Content-Encoding` or `Content-Range` header. When it checks `Accept-Encoding`, it adds that name to `Vary` even if it sends uncompressed data. An existing `Vary: *` stays unchanged.

When the client refuses uncompressed data, ViteHub can compress a buffered body even below `threshold` or when compression makes it larger.

## ETag and 304

For a 200 GET response, ViteHub generates a weak ETag from the uncompressed body if it can buffer the body immediately within 1 MiB. It skips generation for `Cache-Control: no-store` or an existing ETag. The generated ETag stays the same for every encoding.

When `If-None-Match` matches, ViteHub returns 304 with no body. The 304 reply keeps `Set-Cookie`, CORS headers, and security headers of the original response.

A route with `Cache-Control: no-transform` skips the coding and keeps the weak ETag and the 304 reply.

## Answer 304 before the work

The automatic ETag is a hash of the body, so the route still builds the whole body on every request. When a route knows its version up front, such as a cache key, a build id, or the date its data last changed, call `notModified(request, etag)` first. It returns a 304 `Response` when the client already has that version, and `undefined` when the route should build the body.

```ts [server/routes/api/downloads/[name].get.ts]
import { defineHandler, getRouterParam } from 'vite-hub/server'
import { notModified } from 'vite-hub/compress'

declare function lastSaturday(): string
declare function loadDownloads(name: string, until: string): Promise<{ downloads: number[] }>

export default defineHandler(async (event) => {
  const name = getRouterParam(event, 'name')!
  const until = lastSaturday()
  const etag = `W/"${encodeURIComponent(name)}-${until}"`
  const headers = { 'Cache-Control': 'max-age=3600', 'Vary': 'Accept-Encoding' }
  return notModified(event.req, etag, { headers })
    ?? Response.json(await loadDownloads(name, until), {
      headers: { ...headers, 'ETag': etag },
    })
})
```

The `etag` must be a quoted entity-tag such as `W/"v1"` or `"v1"`. A bare value throws `COMPRESS_OPTION_INVALID`. When one tag covers several encodings, use the same weak tag on both paths. Pass the full response's cache headers to `notModified`, including `Vary: Accept-Encoding` when compression can vary the response. The compressor passes an existing 304 through without adding those headers. `notModified` compares tags using weak comparison and returns `undefined` for methods other than GET and HEAD.

## Streams

ViteHub streams large and live bodies without generating an ETag.

- **Large** bodies have a `Content-Length` over 1 MiB or exceed 1 MiB while ViteHub buffers them. They can use the selected encoder even on Web hosts.
- **Live** bodies pause for a chunk while the buffer still holds 1 MiB or less. The encoder must be able to flush when the source pauses.

On Node, `node:zlib` can combine chunks written in the same event loop turn. It flushes when the source pauses, even for large bodies.

On Web hosts, `CompressionStream` cannot flush on demand. It can hold compressed data from large bodies until the stream ends. ViteHub sends live streams uncompressed when allowed. If the client refuses that fallback, see [HTTP 406](/docs/compress/limits-and-errors#http-406).

## Native Node handlers

A handler that writes to the native Node `res` sits outside the Fetch wrapper. ViteHub does not compress it. Return a `Response` instead, or call `createCompressor()` yourself.
