---
title: Compress limits and errors
description: Know which responses Compress skips, which limits apply on each host, and which errors it raises.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limitations

- Compress wraps Nitro 3 Fetch responses only (native Node `res` handlers are outside the wrapper), skips images, video, and archives, and compresses only the [eligible media types](/docs/compress/server-api#what-gets-compressed).
- When the client accepts uncompressed data, ViteHub skips compression below `threshold` (1,024 bytes by default) or when compression saves no bytes.
- ViteHub generates [ETags](/docs/compress/server-api#etag-and-304) only for bodies it can buffer immediately within 1 MiB. `Cache-Control: no-transform` skips compression while keeping ETag and 304 handling.
- Supported encodings depend on the [host](/docs/compress/hosts), and static precompression (`static: true`) runs on Node only.

## HTTP 406

The client can refuse uncompressed data with `Accept-Encoding: gzip, identity;q=0`. It can also use `*;q=0` without listing `identity`.

When ViteHub checks `Accept-Encoding` for a 2xx response and cannot send an acceptable body, it cancels any remaining stream and returns an empty 406 with `Vary`. This can happen when no encoding matches, the route forbids transformation, or compression fails before the response starts.

For example, a text stream with no `Content-Length` pauses after the first few bytes. Web `CompressionStream` cannot flush each chunk. A request with `Accept-Encoding: gzip` gets the stream uncompressed. With `gzip, identity;q=0`, it gets 406. A [body already known to exceed 1 MiB](/docs/compress/server-api#streams) can still use gzip.

This rule excludes HEAD requests and preserves non-2xx responses such as 500. It does not apply when the host handles compression or ViteHub skips negotiation, as it does for event streams and already encoded bodies.

To diagnose a 406, check the client's `Accept-Encoding` header and the [encodings your host supports](/docs/compress/hosts). If the client can read uncompressed data, remove `identity;q=0`. In code, look for the [`not-acceptable` decision](/docs/compress/server-api#inspect-a-decision).

## Errors

Compress raises structured diagnostic errors with a stable `code`, a `why`, and a `fix` for invalid configuration, unsupported host encodings, unserializable URL state, and async URL state schemas. See [Compress diagnostics](/docs/compress/diagnostics) for every code and fix.

If compression fails before the response starts and the client accepts uncompressed data, ViteHub sends the original body.
