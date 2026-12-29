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

## How it works

::how-it-works
### [Keep your route as is](/docs/compress/server-api#what-gets-compressed)

On Node, ViteHub compresses the answer when the browser accepts it.

```ts [server/api/report.get.ts] {2} fragment
export default defineEventHandler(() => {
  return Array.from({ length: 200 }, (_, id) => ({ id }))
})
```

| `Accept-Encoding` | `Content-Encoding` | Body |
| --- | --- | --- |
| None | None | 2,091 bytes |
| `br` | `br` | 205 bytes |

### [Skip an unchanged body](/docs/compress/server-api#etag-and-304)

Each answer has an ETag. The browser sends it back the next time.

```bash [terminal] {1} fragment
curl -sD - -o /dev/null -H "Accept-Encoding: br" -H 'If-None-Match: W/"<the ETag>"' http://localhost:3000/api/report
```

| Report | Answer | Body |
| --- | --- | --- |
| Same as before | `304` | None |
| Changed | `200` and a new ETag | Sent again |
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
