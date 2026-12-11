---
title: Compress hosts
description: See which side compresses on Node, Cloudflare, Vercel, Netlify, and Deno in each mode, and how static files and dev behave.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Compare the modes

This table shows who compresses, for each host and `mode`, in a built app. "Server" means the code that ViteHub adds to your Nitro output. "Host" means the platform edge.

| Host | `auto` | `always` | `off` |
| --- | --- | --- | --- |
| `node` | Server: zstd, brotli, gzip | Server: zstd, brotli, gzip | None |
| `cloudflare` | Host | Server: brotli, gzip | None |
| `vercel` | Host | Server: brotli, gzip | None |
| `netlify` | Host | Server: brotli, gzip | None |
| `deno` | Host | Server: brotli, gzip | None |

Only Node runs zstd in the server. On the other hosts, ViteHub removes `zstd` from `encodings` in `always` mode. If no coding is left, the build fails with [`COMPRESS_ENCODINGS_UNSUPPORTED`](/docs/compress/diagnostics#compress_encodings_unsupported).

In `auto` mode on a host other than Node, ViteHub adds no code. The platform compresses at its edge, and you keep its settings.

## Local and offline dev

| `mode` | Dev behavior |
| --- | --- |
| `auto` | Off. Dev responses stay as they are. |
| `always` | Server compression on every host. Static precompression is off. |
| `off` | Off. |

In dev, a compressed response has a `Server-Timing: vitehub-compress` header. Use it to confirm that the server step ran.

## Deploy to Node

On Node, `auto` compresses in your server with `node:zlib`. Live streams flush after each chunk.

With `static: true`, ViteHub sets `nitro.compressPublicAssets` to `{ gzip: true, brotli: true, zstd: true }`. Nitro writes `.gz`, `.br`, and `.zst` files next to each static file at build time, and serves them without compressing again.

## Deploy to Cloudflare

In `auto` mode, Cloudflare compresses at the edge. Check the compression settings of your zone in the Cloudflare dashboard.

In `always` mode, ViteHub compresses in the Worker and sets `encodeBody: "manual"` so the runtime does not change the body again. Only brotli and gzip run in the Worker.

Cloudflare can recompress a response at the edge and then drop its strong ETag. A weak ETag stays valid when the coding changes, so the weak ETag of ViteHub survives and 304 replies keep working.

## Deploy to Vercel, Netlify, or Deno

In `auto` mode, the platform compresses at its edge. In `always` mode, ViteHub compresses in your function with `CompressionStream`, with brotli and gzip. The platform then sees a body with a `Content-Encoding` header and passes it on.

A live stream passes through as identity in `always` mode on these hosts, because `CompressionStream` cannot flush each chunk. Settled bodies up to 1 MiB are compressed and get the ETag.
