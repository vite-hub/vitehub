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

Use `respond(request, upstream)` if you only need the `Response`. To inspect it, call `respondWithDecision(request, upstream)` once. The result also includes the [decision](https://vitehub.dev/docs/compress/server-api#inspect-a-decision) and `durationMs`, the time to prepare the response in milliseconds, excluding stream delivery. Both methods can consume the input body.

For example, `identity:threshold` means the body was too small to compress. If the client refuses uncompressed data, the compressor can encode even small bodies. If no acceptable encoding works for an eligible 2xx response, the result is [406](https://vitehub.dev/docs/compress/limits-and-errors#http-406) with the decision `not-acceptable`.

## Let Vite manage compression

Turn it on in `vitehub()`. Nitro is the only host output:

```ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ compress: true })],
});
```

Pass an options object to change the defaults:

```ts
import { vitehub } from "vite-hub";

vitehub({
  compress: {
    mode: "always",
    encodings: ["br", "gzip"],
    exclude: ["/api/stream"],
  },
});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `mode` | `"auto"` | `"auto"` lets the host compress where it can. `"always"` compresses in your server on every host. `"off"` never compresses. |
| `etag` | `true` | Add a weak ETag to settled bodies up to 1 MiB, and answer a matching request with `304`. |
| `encodings` | `["zstd", "br", "gzip"]` | The codings that ViteHub may pick, in order of preference. |
| `threshold` | `1024` bytes | Skip smaller buffered bodies when the client accepts uncompressed data. |
| `exclude` | `[]` | Path prefixes that start with `/`. A request under one of them is not compressed. |
| `static` | `false` | On Node, opt in to precompress static files at build time. |

An unknown key or a value of the wrong type fails the build with `COMPRESS_OPTION_INVALID`.

## Know who compresses on each host

| Host | `auto` | `always` | `off` |
| --- | --- | --- | --- |
| `node` | Server: zstd, brotli, gzip | Server: zstd, brotli, gzip | None |
| `cloudflare` | Host | Server: gzip | None |
| `vercel` | Host | Server: brotli, gzip | None |
| `netlify` | Host | Server: brotli, gzip | None |
| `deno` | Host | Server: gzip | None |

In `auto` mode on a host other than Node, the platform compresses at its edge. ViteHub still adds the weak ETag and `304` wrapper while `etag` is `true`. In `always` mode, ViteHub removes the codings that the host cannot run. If none is left, the build fails with `COMPRESS_ENCODINGS_UNSUPPORTED`. In dev, `auto` does not compress. The Nitro wrapper adds the `vitehub-compress` metric to `Server-Timing` in dev. Direct calls add no timing header. See [Compress hosts](https://vitehub.dev/docs/compress/hosts).

## Store state in a URL

`useUrlState()` binds a Vue `ref` to a compressed query or hash parameter:

```ts
import { useUrlState } from "@vite-hub/compress/vue";

const filters = useUrlState("f", { page: 1, query: "" }, { debounce: 300 });
```

`encodeUrlState()` and `decodeUrlState()` do the same outside Vue, and import no Vue runtime and no Node module:

```ts
import { decodeUrlState, encodeUrlState } from "@vite-hub/compress/url";

const token = encodeUrlState({ page: 2 });
const value = decodeUrlState(token);
```

Encoded state is compressed, not encrypted. Do not store secrets in a URL.

## Public imports

| Import | Purpose |
| --- | --- |
| `@vite-hub/compress` | `createCompressor()`, `notModified()` and the types `Compressor`, `CompressorOptions`, `CompressResult`, `CompressDecision`, `CompressPolicy`, `CompressOption`, `CompressOptions`, `CompressMode`, and `Encoding` |
| `@vite-hub/compress/vite` | `hubCompress()`, the plugin that `vitehub({ compress })` adds, with `resolveCompressPlan()`, `normalizeCompressOptions()`, and `compressErrors`. It is for `vitehub()` and library authors. |
| `@vite-hub/compress/url` | `encodeUrlState()` and `decodeUrlState()` |
| `@vite-hub/compress/vue` | `useUrlState()`, `UseUrlStateOptions`, and the URL state helpers |

An app that uses `vite-hub` imports `vite-hub/compress`, `vite-hub/compress/url`, and `vite-hub/compress/vue` instead.

## Go deeper

- [Compress guide](https://vitehub.dev/docs/compress)
- [Compress hosts](https://vitehub.dev/docs/compress/hosts)
- [Compress server API](https://vitehub.dev/docs/compress/server-api)
- [Compressed URL state](https://vitehub.dev/docs/compress/url-state)
- [Public import paths](https://vitehub.dev/docs/reference/import-paths)
