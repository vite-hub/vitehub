---
title: Compress hosts
description: See which side compresses on Node, Cloudflare, Vercel, Netlify, and Deno in each mode, and how static files and dev behave.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Compare the modes

This table shows who compresses, for each host and `mode`, in a built app. "Server" means the code that ViteHub adds to your Nitro output. "Host" means the platform edge. "None" means that nobody compresses.

| Host | `auto` | `always` | `off` |
| --- | --- | --- | --- |
| `node` | Server: zstd, brotli, gzip | Server: zstd, brotli, gzip | None |
| `cloudflare` | Host | Server: gzip | None |
| `vercel` | Host | Server: brotli, gzip | None |
| `netlify` | Host | Server: brotli, gzip | None |
| `deno` | Host | Server: gzip | None |

In `always` mode, ViteHub removes the codings that the host cannot run from `encodings`:

- Only Node runs `zstd`. Cloudflare, Vercel, Netlify, and Deno do not.
- Cloudflare Workers and Deno Deploy use `gzip` only. ViteHub removes `br` on both hosts.
- Vercel and Netlify run `br` and `gzip`.

If no coding is left, the build fails with [`COMPRESS_ENCODINGS_UNSUPPORTED`](/docs/compress/diagnostics/compress_encodings_unsupported). For example, `encodings: ["zstd"]` fails on every host except Node.

In `auto` mode on a host other than Node, the platform compresses at its edge and you keep its settings. ViteHub does not compress, but it still adds the weak ETag and 304 wrapper while `etag` is `true`, which is the default. With `etag: false`, ViteHub adds no code in `auto` mode on these hosts.

## ETag and 304 in each mode

The weak ETag and 304 wrapper does not depend on who compresses. ViteHub adds it whenever `etag` is `true`, in every mode and on every host, in dev and in a built app.

ViteHub adds no code in these cases:

- `compress: false`, or no `compress` option.
- `etag: false` in a mode where ViteHub does not compress: `off`, or `auto` on a host other than Node, or `auto` in dev.

## Local and offline dev

| Host | `auto` | `always` | `off` |
| --- | --- | --- | --- |
| `node` | None | Server: zstd, brotli, gzip | None |
| `cloudflare` | None | Server: gzip | None |
| `vercel` | None | Server: brotli, gzip | None |
| `netlify` | None | Server: brotli, gzip | None |
| `deno` | None | Server: gzip | None |

In dev, `auto` does not compress on any host, because the host edge does not exist. The ETag and 304 wrapper still runs when `etag` is `true`. Static precompression is off in dev.

In dev, `always` leaves responses with a status of 400 or more as they are, so the Nitro error overlay keeps working.

In dev, the Nitro wrapper adds `vitehub-compress` to `Server-Timing` for responses it handles with a status of 200 or more. Check `desc` for the decision, such as `identity:dev`, and `dur` for the time in milliseconds. If you call the compressor yourself, [read the decision in code](/docs/compress/server-api#inspect-a-decision).

## Live streams on Web hosts

In `always` mode on Cloudflare, Vercel, Netlify and Deno, ViteHub uses `CompressionStream`. It cannot flush each chunk. ViteHub sends live streams uncompressed when the client allows it. A client that refuses uncompressed data can get [HTTP 406](/docs/compress/limits-and-errors#http-406).

## Deploy to Node

On Node, `auto` compresses in your server with `node:zlib`. Live streams flush after each chunk.

Static precompression is off by default. Nitro can omit `Vary: Accept-Encoding` on the uncompressed variant and `ETag` on a 304 for an encoded variant. Check your cache behavior before you turn this on.

With `static: true`, ViteHub sets `nitro.compressPublicAssets` to `{ gzip: true, brotli: true, zstd: true }`. Nitro writes `.gz`, `.br`, and `.zst` files next to each static file at build time, and serves them without compressing again.

## Deploy to Cloudflare

In `auto` mode, Cloudflare compresses at the edge. Check the compression settings of your zone in the Cloudflare dashboard.

In `always` mode, ViteHub compresses in the Worker and sets `encodeBody: "manual"` so the runtime does not change the body again. Only `gzip` runs in the Worker, because Cloudflare Workers `CompressionStream` does not support `br` or `zstd`. ViteHub removes both from `encodings`. A list with only `br` or `zstd` fails with `COMPRESS_ENCODINGS_UNSUPPORTED`.

Cloudflare can recompress a response at the edge and then drop its strong ETag. A weak ETag stays valid when the coding changes, so the weak ETag of ViteHub survives and 304 replies keep working.

## Deploy to Vercel, Netlify, or Deno

In `auto` mode, the platform compresses at its edge. In `always` mode, ViteHub compresses in your function. Vercel and Netlify support brotli and gzip. Deno supports gzip only.
