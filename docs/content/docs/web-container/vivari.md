---
title: Run the container with Vivari
description: Run a built Node server in the browser with Vivari, from files that your own site serves.
navigation.title: Vivari runtime
navigation.order: 5
icon: i-lucide-box
---

`bootWebContainer()` runs StackBlitz's WebContainer by default. `runtime: vivari()` runs the same container with [Vivari](https://www.npmjs.com/package/@vivari/core) instead. Each runtime loads only when you pick it, so a page that uses one never downloads the other.

## When to choose Vivari

- Vivari loads from files that your site serves. No third-party origin is in the page.
- Use it to run a built Node server, such as the `.output/server` of a Nuxt or Nitro app, or any server that listens on `PORT`.
- Keep StackBlitz for `install`, `dev`, and `build` in the container. ViteHub tests Vivari with built servers only.

`bootWebContainer()` does not choose a runtime for you. Pass `runtime: vivari()` where you want it.

## Set it up

Install `@vivari/core` at the version range that `@vite-hub/web-container` lists as its peer dependency:

```bash
pnpm add @vivari/core@~1.14.0
```

Serve the Vivari files from the origin of the page that boots the container. In a Vite app, add the plugin:

```ts [vite.config.ts]
import { vivariVitePlugin } from "@vite-hub/web-container/vivari-assets"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vivariVitePlugin()],
})
```

The plugin serves the files in `vite dev` and `vite preview`, and writes them into the client build. On another server, call `prepareVivariAssets()` and serve each file at its `path` with its `headers`:

```ts [server.ts] fragment
import { prepareVivariAssets } from "@vite-hub/web-container/vivari-assets"

const { files } = await prepareVivariAssets()
const byPath = new Map(files.map(file => [file.path, file]))
// In the request handler:
const file = byPath.get(pathname)
if (file) return new Response(file.contents, { headers: file.headers })
```

Then boot the container with the runtime:

```ts [src/playground.ts] fragment
import { bootWebContainer, unpackArchive } from "@vite-hub/web-container"
import { vivari } from "@vite-hub/web-container/vivari"

const files = await unpackArchive(await fetch("/app.tar.gz"))
const container = await bootWebContainer({ files, runtime: vivari() })
const server = await container.run(["node", "server/index.mjs"], { preview: true })
iframe.src = (await server.previewReady).url
```

Use the same `base` in `vivari({ base })` and `prepareVivariAssets({ base })` if you move the files from `/__vitehub/vivari/`.

A preview page shares its origin with the page that boots the container, and its requests go to the server in the container. To let it reach a path of your own server, such as a gateway, name the path: `prepareVivariAssets({ networkPaths: ["/_gateway/"] })`. `vivariVitePlugin()` takes the same option.

`prepareVivariAssets()` patches three defects of Vivari as it reads the files. Each patch must match its text exactly once. With another Vivari version, it throws [`WEB_CONTAINER_VIVARI_PATCH_FAILED`](/docs/web-container/diagnostics/web_container_vivari_patch_failed) with that version, instead of serving a runtime that fails later.

## Headers

The page that boots the container must be cross-origin isolated. Vivari's service worker controls the whole origin of that page, so give the container its own origin and show it at the top level or in a frame of another origin.

| Layout | Page that boots the container | Parent page |
| --- | --- | --- |
| Top level | `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` | |
| Framed | `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Resource-Policy: cross-origin` | `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. The `<iframe>` has `allow="cross-origin-isolated"`. |
| Framed, Chromium only | `Document-Isolation-Policy: isolate-and-require-corp` and `Cross-Origin-Resource-Policy: cross-origin`. Pass `vivari({ documentIsolationPolicy: "isolate-and-require-corp" })`. | No isolation headers. |

The Vivari files need these headers. `prepareVivariAssets()` returns them in `headers`, and the Vite plugin sends them. A static host must send them from its own configuration:

- `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Resource-Policy: same-origin` on every file.
- `Service-Worker-Allowed: /` on the `sw.js` beside `index.js`, because the service worker controls the whole origin.
- `Cache-Control: no-cache` on `vivari.js`. The other files are in a folder named for the Vivari version and a hash of the files, so they can be cached forever.

## How the preview behaves

- The preview URL is `/preview/<port>/` on the page origin. A frame of that origin that loads a path outside `/preview/<port>/`, such as after a reload or a link to `/about`, goes back to the same path in the preview.
- The server sees requests at its own address: `Host` is `127.0.0.1:<port>`, and `Origin` is `http://127.0.0.1:<port>` for a request from its own pages. An app that compares the origin with a configured site URL, as sign-in libraries do, needs `http://127.0.0.1:<port>` in that setting, not the address of the page.
- `previewScript` runs first in every HTML page of the preview.
- `document.cookie` writes in a preview page reach the server on the next request, with their path, expiry, and deletion. `Set-Cookie` from the server also reaches the next request.
- WebSocket and server-sent event frames go to every same-origin frame of the page.

## Limits

- A module that changes an `export let` after another module imports it keeps its first value in the importer. Vivari copies the value when the importer loads. `prepareVivariAssets()` fixes the common case, a binding that is still `undefined` when it is imported, but not a binding that changes again.
- `document.cookie` does not show the cookies that the server sets. The server receives them.
- Native addons (`.node` files) cannot load.
- In Safari, the output of a server that crashes has the stack of the error but not its message. Vivari prints only the stack.
- Outbound `fetch()` from the app is a browser request from your origin, and CORS applies to it.
- `container.export()` has no `includes`, takes folder names only in `excludes`, and always skips `node_modules` and `.git`. Other calls throw [`WEB_CONTAINER_VIVARI_UNSUPPORTED`](/docs/web-container/diagnostics/web_container_vivari_unsupported).
- `isWebContainer()` is `false` in a Vivari container. It detects StackBlitz only.
- `bootWebContainer({ coep })` has no effect. Vivari reads the isolation of the page itself.
- One origin has one preview script. Two pages of the same origin that boot containers share it.
