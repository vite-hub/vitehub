# @vite-hub/web-container

[![npm version](https://img.shields.io/npm/v/@vite-hub/web-container)](https://npmx.dev/package/@vite-hub/web-container)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/web-container)](https://npmx.dev/package/@vite-hub/web-container)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/web-container` runs a ViteHub app in the reader's browser tab, inside a [StackBlitz WebContainer](https://webcontainers.io). Docs tutorials and playgrounds use it to install, start, and preview an app without a server of ours.

Read the [WebContainer docs](https://vitehub.dev/docs/web-container) for a tutorial, snapshots, and the API reference.

Install `@vite-hub/web-container` even if your app already uses `vite-hub`:

```sh
pnpm add @vite-hub/web-container
```

You can import the main entry and the `/snapshot`, `/env`, and `/connect` subpaths from either `@vite-hub/web-container` or `vite-hub/web-container`. The Vite plugin, the Vue composable, and the Vivari runtime are only available from `@vite-hub/web-container/vite`, `@vite-hub/web-container/vue`, `@vite-hub/web-container/vivari`, and `@vite-hub/web-container/vivari-assets`.

| Entry | Runs in | Use it to |
| --- | --- | --- |
| `@vite-hub/web-container` | Browser | Boot a container, mount files, run commands, read the preview |
| `@vite-hub/web-container/vite` | Vite config | Make the playground pages cross-origin isolated |
| `@vite-hub/web-container/snapshot` | Node, at build time | Prebuild `node_modules` locally or in CI so the container skips `npm install` |
| `@vite-hub/web-container/env` | Any | Detect code that runs inside a WebContainer |
| `@vite-hub/web-container/connect` | Any | Describe which accounts a reader can connect, and map them to `env` |
| `@vite-hub/web-container/vue` | Browser, Vue | Run an app with `useWebContainer()` and keep its state in refs |
| `@vite-hub/web-container/vivari` | Browser | Run the container with Vivari in place of StackBlitz: `bootWebContainer({ runtime: vivari() })` |
| `@vite-hub/web-container/vivari-assets` | Node, Vite config | Serve the patched Vivari files that `vivari()` loads |

## Boot an app and open its preview

```ts
import { bootWebContainer } from "@vite-hub/web-container"

const container = await bootWebContainer({
  files: {
    "package.json": JSON.stringify({ type: "module", scripts: { dev: "node server.js" } }),
    "server.js": `import { createServer } from "node:http"
createServer((req, res) => res.end("Hello from " + process.version)).listen(process.env.PORT)`,
  },
})

await (await container.run("install")).exit
const dev = await container.run("dev")
dev.output.pipeTo(new WritableStream({ write: chunk => console.log(chunk) }))

const { url } = await container.preview.ready
document.querySelector("iframe")!.src = url
```

## User reference

- [Get started](https://vitehub.dev/docs/web-container/get-started#make-the-page-cross-origin-isolated) and [Configure](https://vitehub.dev/docs/web-container/configure#isolation-headers) for `webContainer.routes`, COOP/COEP headers, preview ports, `run()` commands, `env` secrets, connectable accounts, and `isWebContainer()`.
- [Snapshots](https://vitehub.dev/docs/web-container/snapshots#build-the-snapshot) for `createNodeModulesSnapshot()`, `packSnapshot()`, `fetchSnapshot()`, Cache Storage, and `container.export()`.
- [API reference](https://vitehub.dev/docs/web-container/reference) for every export, `bootWebContainer()`, `checkWebContainerSupport()`, `useWebContainer()`, `vivari()`, and `createWebContainerGateway()`.
- [Limits and errors](https://vitehub.dev/docs/web-container/limits-and-errors) for Node version, SQLite, CORS, `RangeError`, and `WEB_CONTAINER_*` codes.

## Contributor contracts and package notes

- **Single active dev server**: Only one `run("dev")` may be active, including while it is spawning.
- **Preview in a new tab**: To open a preview in a new tab, keep the playground tab open. ViteHub serves `/webcontainer/connect/:id` at the origin root, even if the app has a base path. If you use a reverse proxy, forward this path to Vite or Nitro without changing the path or its response headers.
- **Preview script and workspace UI**: `WorkspacePreview` of [`@vite-hub/ui/workspace`](../ui/README.md#run-an-app-in-the-browser) renders `useWebContainer()` state and exports `workspacePreviewScript` for `bootWebContainer({ previewScript })`. The page cannot reach into the cross-origin preview frame, so `previewScript` is how it learns the address of the preview page, or sends it Back and Forward. Pass a getter or computed for `env`, such as `useConnectStore().env(connect)` from `@vite-hub/ui/workspace`.
- **Vue file updates and log rollover**: `setFiles(files, { mode: "merge" | "replace" })` writes to the container and rejects when a write fails; edits made before the mount ends are written when it ends. `logs` retains up to 65,536 characters and 1,000 chunks, dropping older output. Its array carries an `offset` counting dropped characters; pass it directly to `WorkspaceTerminal` to keep writes incremental across rollover (ordinary arrays still append by prefix and clear the terminal when replaced).
- **Snapshot lockfile mismatch**: A lockfile that installs a `file:` tarball the app no longer has throws `WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH`. With `frozenLockfile: false`, the update reads every `file:` tarball again and keeps the registry versions it can. Other install and snapshot errors propagate unchanged.
- **Inspect**: Everything runs in the reader's tab, so there is no server state to list yet; read `container.status` for stages and timings. The docs build writes tutorial snapshots with `createNodeModulesSnapshot()` (`packages/docs/src/runnable/snapshots.ts`).

## Test

```sh
pnpm --filter @vite-hub/web-container test           # unit tests in Node
pnpm --filter @vite-hub/web-container test:browser   # boots a real WebContainer in headless Chromium
```

The browser test needs a Playwright Chromium (`pnpm exec playwright-core install chromium`) and network access to StackBlitz. Set `WEB_CONTAINER_TEST_PORT` to change its port (default `4793`).
