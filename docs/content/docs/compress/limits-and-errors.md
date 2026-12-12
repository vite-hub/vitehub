---
title: Compress limits and errors
description: Know which responses Compress skips, which limits apply on each host, and which errors it raises.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limitations

- Compress wraps Nitro 3 Fetch responses. A native Node `res` handler is outside the wrapper.
- ViteHub compresses `text/*` except `text/event-stream`, JSON, JavaScript, XML, SVG, `+json`, `+xml`, and `application/wasm`. Images, video, and archives stay as they are.
- A body under `threshold` (1,024 bytes by default) stays as it is.
- ETags apply to settled bodies up to 1 MiB. A larger body streams with no ETag.
- On Web hosts, `CompressionStream` cannot flush each chunk. A live stream passes through as identity.
- Only Node runs zstd in the server. Cloudflare and Deno run only gzip in `always` mode. Vercel and Netlify run brotli and gzip.
- A response with `Cache-Control: no-transform` skips the coding. It keeps its weak ETag and 304 handling.
- Static precompression with `static: true` runs on the `node` host only.

## Errors

Compress raises structured diagnostic errors with a stable `code`, a `why`, and a `fix` for invalid configuration, unsupported host encodings, unserializable URL state, and async URL state schemas. See [Compress diagnostics](/docs/compress/diagnostics) for every code and fix.

Compress adds no runtime error to an HTTP response. When a coding fails to apply, the client receives the response as it is.
