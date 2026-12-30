---
title: Compress hosts
description: See which side compresses on Node, Cloudflare, Vercel, Netlify, Deno, and AWS Lambda in each mode, and how static files and dev behave.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Compare the modes

This table shows who compresses, for each host and `mode`, in a built app. "Server" means the code that ViteHub adds to your Nitro output. "Host" means the platform edge. "None" means that nobody compresses. "Unsupported" means the build rejects the mode.

| Host | `auto` | `always` | `off` |
| --- | --- | --- | --- |
| `node` | Server: zstd, brotli, gzip | Server: zstd, brotli, gzip | None |
| `cloudflare` | Host | Server: gzip | None |
| `vercel` | Host | Server: brotli, gzip | None |
| `netlify` | Host | Server: brotli, gzip | None |
| `deno` | Host | Server: gzip | None |
| `aws-lambda` | None | Unsupported | None |

In `always` mode, ViteHub drops codings that the host cannot run from `encodings`. If no coding is left, the build fails with [`COMPRESS_ENCODINGS_UNSUPPORTED`](/docs/compress/diagnostics/compress_encodings_unsupported) (for example, `encodings: ["zstd"]` outside Node, or any `encodings` on AWS Lambda).

In every mode, on every host, and in dev, ViteHub adds the weak ETag and 304 wrapper while `etag` is `true`. ViteHub adds no code when `compress` is `false` or omitted, or when `etag` is `false` and ViteHub does not compress (`off`, `auto` outside Node, or `auto` in dev).

## Local and offline dev

| Host | `auto` | `always` | `off` |
| --- | --- | --- | --- |
| `node` | None | Server: zstd, brotli, gzip | None |
| `cloudflare` | None | Server: gzip | None |
| `vercel` | None | Server: brotli, gzip | None |
| `netlify` | None | Server: brotli, gzip | None |
| `deno` | None | Server: gzip | None |
| `aws-lambda` | None | Unsupported | None |

In dev, `auto` does not compress on any host, because the host edge does not exist. The ETag and 304 wrapper still runs when `etag` is `true`. Static precompression is off in dev.

In dev, `always` leaves responses with a status of 400 or more as they are, so the Nitro error overlay keeps working.

In dev, the Nitro wrapper adds `vitehub-compress` to `Server-Timing` for responses it handles with a status of 200 or more. Check `desc` for the decision, such as `identity:dev`, and `dur` for the time in milliseconds. If you call the compressor yourself, [read the decision in code](/docs/compress/server-api#inspect-a-decision).

On Web hosts in `always` mode, `CompressionStream` cannot flush live streams; see [Streams](/docs/compress/server-api#streams) and [HTTP 406](/docs/compress/limits-and-errors#http-406).

## Deploy to Node

On Node, `auto` compresses in your server with `node:zlib`, which can combine chunks from the same event loop turn and flushes when the source pauses.

Static precompression is off by default. Nitro can omit `Vary: Accept-Encoding` on the uncompressed variant and `ETag` on a 304 for an encoded variant. Check your cache behavior before you turn this on.

With `static: true`, ViteHub sets `nitro.compressPublicAssets` to `{ gzip: true, brotli: true, zstd: true }`. Nitro writes `.gz`, `.br`, and `.zst` files next to each static file at build time, and serves them without compressing again.

## Deploy to AWS Lambda

Nitro's AWS Lambda adapter (`srvx`) returns text responses as UTF-8 strings instead of base64, which corrupts compressed text responses.

Because of this, `auto` and `off` return uncompressed responses while keeping weak ETag and 304 validation when `etag` is `true`. `mode: "always"` fails the build with [`COMPRESS_ENCODINGS_UNSUPPORTED`](/docs/compress/diagnostics/compress_encodings_unsupported) in both dev and production.

Static precompression is not enabled on AWS Lambda. `static: true` does not set `nitro.compressPublicAssets`.

## Deploy to Cloudflare

In `auto` mode, Cloudflare compresses at the edge; check your zone's compression settings in the Cloudflare dashboard. Cloudflare can recompress a response at the edge and drop its strong ETag, so ViteHub's weak ETag keeps 304 replies working.

In `always` mode, ViteHub compresses in the Worker with `gzip` (Cloudflare Workers `CompressionStream` does not support `br` or `zstd`) and sets `encodeBody: "manual"` so the runtime does not change the body again.
