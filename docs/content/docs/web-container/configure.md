---
title: Configure a WebContainer
description: Send the isolation headers, choose the preview port, pass secrets to one process, describe connectable accounts, and detect a WebContainer.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Isolation headers

`vitehub({ webContainer: { routes } })` sends the cross-origin isolation headers ([Make the page cross-origin isolated](/docs/web-container/get-started#make-the-page-cross-origin-isolated)) through a Vite middleware in `vite dev` and `vite preview`, Nitro route rules in the built server (preserving existing rule keys and headers), and a Nuxt client route middleware that loads a new document across `routes`. With `credentialless`, the page can still load cross-origin images and scripts without credentials.

If the page sends `Cross-Origin-Embedder-Policy: require-corp` instead, pass `coep: "require-corp"` to `bootWebContainer()`.

## Choose the preview port

`run()` passes `PORT=3000` to every process. `vite dev` with `vitehub()` and `node .output/server/index.mjs` listen on it. Only the server on that port becomes the preview, not the workers that Nitro starts on random ports first.

- Pass `bootWebContainer({ port })` to use another port for every run.
- Pass `env: { PORT }` to one run to preview that port for that run.
- `container.on("server-ready", ({ url, port }) => …)` reports every server that becomes ready, also for custom commands and restarts. It returns an unsubscribe function.

`run()` also passes `NODE_OPTIONS=--disable-warning=ExperimentalWarning`, because Vite loads the WASI build of Rolldown in a WebContainer and Node warns on each load. Pass your own `NODE_OPTIONS` to replace it.

## Run commands

`run()` takes `"install"`, `"pnpm-install"`, `"dev"`, `"build"`, or an array:

```ts [src/playground.ts] fragment
await (await container.run("build")).exit
const seed = await container.run(["node", "scripts/seed.js"], { cwd: "." })
console.log(await seed.text())
```

`output` buffers up to 65,536 characters and drops more output until its reader catches up. See [`container.run()`](/docs/web-container/reference#containerruncommand-options) for all command names, options, and return members, and [Limits](/docs/web-container/limits-and-errors#limits) for single-container and single-`dev` rules. Call `container.teardown()` before you boot another container.

## Run a built server from an archive

`unpackArchive()` turns a tar or tar.gz of a built Node server into `files`, and `preview: true` makes any command the preview, as `"dev"` is.

```ts [src/playground.ts] fragment
import { bootWebContainer, unpackArchive } from "@vite-hub/web-container"

const files = await unpackArchive(await fetch("/app.tar.gz"))
const container = await bootWebContainer({ files })
const server = await container.run(["node", "server/index.mjs"], { preview: true })
const { url } = await server.previewReady
```

`previewReady` rejects if the process exits before a server listens on `PORT`.

## Describe connectable accounts

`run()` takes `env` for that process only, so secrets are not stored in the container or sent to a ViteHub server. `vite-hub/web-container/connect` describes the accounts that a page offers to the reader. It does not run an OAuth flow: for a provider with `auth: "oauth"`, `ConnectPanel` emits `oauth`, and the page signs the reader in through its own server, which holds the client secret. `connectEnv()` maps the credentials that the reader gives to the `env` variables of each provider:

```ts [src/playground.ts] fragment
import { connectEnv, defineConnect } from "vite-hub/web-container/connect"

const connect = defineConnect({
  vercel: { clientId: "oac_..." }, // without clientId, the reader pastes a token
  github: true, // without { app }, the reader pastes a fine-grained token
  netlify: true,
  openai: true,
  anthropic: true,
  cloudflare: { relay: "reader" }, // the Cloudflare API has no CORS, so calls go through a relay that the reader deploys
})

await container.run("dev", { env: connectEnv(connect, { openai: key }) })
```

Each provider has a `kind` (`deploy`, `source`, or `model`), a `reach` (`browser` or `relay`), an `auth` (`oauth` or `token`), and the `env` variable that receives the credential.

| Provider | Kind | Reach | Env |
| --- | --- | --- | --- |
| `anthropic` | model | browser | `ANTHROPIC_API_KEY` |
| `cloudflare` | deploy | relay | `CLOUDFLARE_API_TOKEN` |
| `github` | source | browser | `GITHUB_TOKEN` |
| `netlify` | deploy | browser | `NETLIFY_AUTH_TOKEN` |
| `openai` | model | browser | `OPENAI_API_KEY` |
| `vercel` | deploy | browser | `VERCEL_TOKEN` |

## Detect a WebContainer

`isWebContainer()` returns `true` when the code runs inside a WebContainer:

```ts [server/utils/driver.ts]
import { isWebContainer } from "vite-hub/web-container/env"

export const driver = isWebContainer() ? "libsql" : "sqlite"
```

ViteHub packages use it to choose a driver that works in a WebContainer. It reads `process.versions.webcontainer`, so server code that imports it still bundles for a Worker.
