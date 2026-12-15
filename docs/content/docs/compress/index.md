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

::support-matrix{rows="compress"}
::

On Node, ViteHub compresses in your server. On Cloudflare, Vercel, Netlify, and Deno, the host compresses by default. Read [Compress hosts](/docs/compress/hosts) for each mode.

## What you get

- [Configure Compress](/docs/compress/configure) with `compress: true` or an options object.
- [Weak ETags](/docs/compress/server-api#etag-and-304) let matching requests skip the body on responses up to 1 MiB.
- [Inspect a decision](/docs/compress/server-api#inspect-a-decision) with `respondWithDecision()` to see the encoding or why ViteHub skipped compression.
- [Diagnostics](/docs/compress/diagnostics) explain how to fix invalid options.

## Limits

- ViteHub compresses Nitro 3 Fetch responses. A native Node `res` handler is outside the wrapper.
- On Web hosts, ViteHub sends live streams uncompressed when allowed. Clients that refuse uncompressed data can get [HTTP 406](/docs/compress/limits-and-errors#http-406).
- A route with `Cache-Control: no-transform` skips compression.

See [Limits and errors](/docs/compress/limits-and-errors).

## Next

- [Turn on Compress](/docs/compress/get-started)
- [Read the server API](/docs/compress/server-api)

::agent-only
Use Compress for response compression on Nitro 3. Install it with `vitehub add compress`, then set `compress: true` in the ViteHub options, in `vitehub({ compress: true })` or in `vitehub: { compress: true }` for Nuxt.

The defaults are `mode: "auto"`, `etag: true`, `encodings: ["zstd", "br", "gzip"]`, `threshold: 1024`, `exclude: []`, `static: false`. In `auto` mode, Node compresses in the server, and the other hosts leave compression to the host. In `always` mode, ViteHub compresses on every host. Only Node runs zstd. Cloudflare and Deno run only gzip, and Vercel and Netlify run brotli and gzip. In `off` mode, ViteHub does not compress. In dev, `auto` does not compress. In every mode, the weak ETag and 304 wrapper stays on while `etag` is `true`. In dev, check the `vitehub-compress` metric in `Server-Timing` on responses the wrapper handles.

To skip one route, send `Cache-Control: no-transform`. The response keeps its weak ETag and 304 handling. Do not set `Content-Encoding` yourself on a route that ViteHub compresses.

Prove it with `curl -sD - -o /dev/null -H "Accept-Encoding: br" <url>` and check `Content-Encoding`, `Vary: Accept-Encoding`, and `ETag`. Send the ETag back in `If-None-Match` to get a 304 reply.
::
