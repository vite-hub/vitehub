# @vite-hub/compress

[![npm version](https://img.shields.io/npm/v/@vite-hub/compress)](https://npmx.dev/package/@vite-hub/compress)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/compress)](https://npmx.dev/package/@vite-hub/compress)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/compress` compresses server responses with zstd, brotli, or gzip, adds a weak ETag, and answers a matching request with a `304` status. It also stores JSON state in a compressed URL parameter.

Install this owner package when you need `createCompressor()` for your own `Response`, or `useUrlState()` in a Vue app. An app that uses `vite-hub` turns Compress on with `vitehub({ compress: true })` and imports from `vite-hub/compress`. See the [Compress guide](https://vitehub.dev/docs/compress) for that setup.

## Install the owner package

```sh
pnpm add @vite-hub/compress
```

The package requires Node.js 24.15 or newer. Nitro 3 is a peer dependency for the managed middleware. Vite and Vue are optional peer dependencies. Vite is needed for the plugin, and Vue is needed for `useUrlState()`.

## Compress one Response

Create `compress.mjs`. This example uses only public package imports and needs no provider account.

```js
import { createCompressor } from "@vite-hub/compress";

const compressor = createCompressor({ encodings: ["br", "gzip"], threshold: 0 });

const request = new Request("http://localhost/report", {
  headers: { "accept-encoding": "br, gzip" },
});
const upstream = Response.json({ items: Array.from({ length: 200 }, (_, id) => ({ id })) });

const { response, decision } = await compressor.respondWithDecision(request, upstream);
console.log(response.status, decision);
```

Run it:

```sh
node compress.mjs
```

```text
200 br
```

The response has `Content-Encoding: br`, `Vary: Accept-Encoding`, and a weak `ETag`. Send that ETag back in `If-None-Match` to get a 304 with no body.

## User reference

- [Compress configuration](https://vitehub.dev/docs/compress/configure) for `mode`, `etag`, `encodings`, `threshold`, `exclude`, `static`, and `COMPRESS_OPTION_INVALID`.
- [Compress server API](https://vitehub.dev/docs/compress/server-api) for `createCompressor()`, `respond()`, `respondWithDecision()`, `notModified()`, media types, streams, and ETag/304 rules.
- [Compress hosts](https://vitehub.dev/docs/compress/hosts) for per-host `auto`/`always`/`off` behavior, `COMPRESS_ENCODINGS_UNSUPPORTED`, and `Server-Timing` in dev.
- [Compressed URL state](https://vitehub.dev/docs/compress/url-state) for `useUrlState()`, `encodeUrlState()`, and `decodeUrlState()`.
- [Compress limits and errors](https://vitehub.dev/docs/compress/limits-and-errors) for HTTP 406 and `COMPRESS_*` diagnostics.

## Contributor exports

- `@vite-hub/compress`: `createCompressor()`, `notModified()`, and types `Compressor`, `CompressorOptions`, `CompressResult`, `CompressDecision`, `CompressPolicy`, `CompressOption`, `CompressOptions`, `CompressMode`, and `Encoding`.
- `@vite-hub/compress/vite`: `hubCompress()`, `resolveCompressPlan()`, `normalizeCompressOptions()`, and `compressErrors` (for `vitehub()` and library authors).
- `@vite-hub/compress/url` and `@vite-hub/compress/vue`: `encodeUrlState()`, `decodeUrlState()`, `useUrlState()`, and `UseUrlStateOptions`. Apps using `vite-hub` import `vite-hub/compress`, `vite-hub/compress/url`, and `vite-hub/compress/vue`.

Read [Public import paths](https://vitehub.dev/docs/reference/import-paths).
