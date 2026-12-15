---
title: Compress configuration
description: Set the mode, encodings, threshold, excluded paths, ETags, and static precompression for Compress.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configuration options

Set `compress: true` for the defaults, or pass an options object.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    compress: {
      mode: 'auto',
      etag: true,
      encodings: ['zstd', 'br', 'gzip'],
      threshold: 1024,
      exclude: ['/api/stream'],
      static: false,
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      compress: {
        mode: 'auto',
        etag: true,
        encodings: ['zstd', 'br', 'gzip'],
        threshold: 1024,
        exclude: ['/api/stream'],
        static: false,
      },
    }),
  ],
})
```
:::
::

| Option | Default | Meaning |
| --- | --- | --- |
| `mode` | `"auto"` | `"auto"` lets the host compress where it can. `"always"` compresses in your server on every host. `"off"` never compresses. |
| `etag` | `true` | Add a weak ETag to settled bodies up to 1 MiB, and answer a matching request with 304. |
| `encodings` | `["zstd", "br", "gzip"]` | The codings that ViteHub may pick, in order of preference. |
| `threshold` | `1024` bytes | Minimum buffered body size to try compression. Set `0` to try every size. The threshold does not apply when the client refuses uncompressed data. |
| `exclude` | `[]` | Path prefixes that start with `/`. A request under one of them is not compressed. |
| `static` | `false` | On Node, opt in to precompress static files at build time through `nitro.compressPublicAssets`. |

`compress: false` and a missing `compress` option turn Compress off. An unknown key, or a value of the wrong type, fails with [`COMPRESS_OPTION_INVALID`](/docs/compress/diagnostics/compress_option_invalid).

## Modes

- `auto`: Node compresses in the server. Cloudflare, Vercel, Netlify, and Deno leave compression to the host. In dev, ViteHub does not compress.
- `always`: ViteHub compresses in the server on every host, also in dev. Only Node runs zstd. Cloudflare and Deno run only gzip. Vercel and Netlify run brotli and gzip.
- `off`: ViteHub does not compress, even when other options are set.

In every mode, ViteHub still adds the weak ETag and 304 wrapper while `etag` is `true`. Set `etag: false` to remove it, or set `compress: false` to turn Compress off completely.

Read [Compress hosts](/docs/compress/hosts) for the full table.

## Skip one route

Send `Cache-Control: no-transform` from a route to prevent compression. ETag and 304 handling still apply. A client that refuses uncompressed data can get [HTTP 406](/docs/compress/limits-and-errors#http-406).

```ts [server/api/raw.get.ts]
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler((event) => {
  event.res.headers.set('Cache-Control', 'no-transform')
  return { raw: true }
})
```
