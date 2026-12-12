---
title: Compress
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Compress server responses with zstd, brotli, or gzip, and answer repeat requests with a 304 status, on Nitro 3.
navigation.order: 1
icon: i-lucide-package-minus
---

::product-hero{install="vitehub add compress" headline="Send smaller responses with no route changes." tagline="Turn on `compress: true`. Text, JSON, and other compressible responses use zstd, brotli, or gzip."}
  :landing-demo{name="compress"}
::

## Use it when

| You need | Use |
| --- | --- |
| Smaller JSON, HTML, and text responses from Nitro 3 routes | Compress |
| A weak ETag and a 304 reply for repeat requests | Compress |
| A response that a route must send as it is | Compress with `Cache-Control: no-transform` |
| A cap on requests for each client | [Rate Limit](/docs/rate-limit) |

## Hosts

::support-matrix{features="compress"}
::

On Node, ViteHub compresses in your server. On Cloudflare, Vercel, Netlify, and Deno, the host compresses by default. Read [Compress hosts](/docs/compress/hosts) for each mode.

## What you get

- [One option](/docs/compress/configure): `compress: true` or an options object with `mode`, `etag`, `encodings`, `threshold`, `exclude`, and `static`.
- [Weak ETags](/docs/compress/server-api#etag-and-304): settled bodies up to 1 MiB get an ETag, and a matching request gets a 304 reply.
- [A function for any Response](/docs/compress/server-api#create-a-compressor): `createCompressor()` wraps one `Response`.
- [Clear errors](/docs/compress/diagnostics): a bad option fails the build with a code and a fix.

## Limits

- ViteHub compresses Nitro 3 Fetch responses. A native Node `res` handler is outside the wrapper.
- Web hosts use `CompressionStream`, which cannot flush each chunk. A live stream passes through as identity there.
- A route with `Cache-Control: no-transform` skips compression.

See [Limits and errors](/docs/compress/limits-and-errors).

## Next

- [Turn on Compress](/docs/compress/get-started)
- [Read the server API](/docs/compress/server-api)

::agent-only
Use Compress for response compression on Nitro 3. Install it with `vitehub add compress`, then set `compress: true` in the ViteHub options, in `vitehub({ compress: true })` or in `vitehub: { compress: true }` for Nuxt.

Default values: `mode: "auto"`, `etag: true`, `encodings: ["zstd", "br", "gzip"]`, `threshold: 1024`, `exclude: []`, `static: false`. In `auto` mode, Node compresses in the server, and the other hosts leave compression to the host. In `always` mode, ViteHub compresses on every host: zstd runs only on Node, Cloudflare and Deno run only gzip, and Vercel and Netlify run brotli and gzip. In `off` mode, ViteHub does not compress. In dev, `auto` does not compress. In every mode, the weak ETag and 304 wrapper stays on while `etag` is `true`. In dev, responses have a `Server-Timing: vitehub-compress` header, also when they stay as they are.

To skip one route, send `Cache-Control: no-transform`. The response keeps its weak ETag and 304 handling. Do not set `Content-Encoding` yourself on a route that ViteHub compresses.

Prove it with `curl -sD - -o /dev/null -H "Accept-Encoding: br" <url>` and check `Content-Encoding`, `Vary: Accept-Encoding`, and `ETag`. Send the ETag back in `If-None-Match` to get a 304 reply.
::
