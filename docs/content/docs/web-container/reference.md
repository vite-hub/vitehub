---
title: WebContainer API reference
description: Every export of @vite-hub/web-container, with its options and return values.
navigation.title: API reference
navigation.order: 6
icon: i-lucide-book-open
---

Each `vite-hub/web-container/*` path re-exports the same path of `@vite-hub/web-container`. The Vite plugin, the Vue composable, and the Vivari runtime have only the `@vite-hub/web-container/vite`, `@vite-hub/web-container/vue`, `@vite-hub/web-container/vivari`, and `@vite-hub/web-container/vivari-assets` paths.

## `vite-hub/web-container`

Runs in the browser.

### `bootWebContainer(options?)`

Boots a WebContainer, mounts the snapshot and the files, and resolves with a container. Throws `WEB_CONTAINER_UNSUPPORTED` when the page cannot run one.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `files` | `Record<string, string \| Uint8Array \| { symlink: string }>` | | Files to write into the working directory, keyed by a relative path such as `server/index.js`. `{ symlink }` makes a symbolic link to a path relative to the folder of the link. |
| `snapshot` | `Uint8Array \| ArrayBuffer`, or a promise of one | | A binary snapshot from `container.export()`, `fetchSnapshot()`, or `createNodeModulesSnapshot()`. Mounted before `files`. A promise loads while the container boots. |
| `coep` | `"credentialless" \| "require-corp"` | `"credentialless"` | The Cross-Origin-Embedder-Policy of the page. |
| `workdirName` | `string` | | Folder name of the working directory. |
| `port` | `number` | `3000` | The port of the server to preview. `run()` passes it to every process as `PORT`. |
| `previewScript` | `string` | | JavaScript that runs first in every HTML page of the preview. |
| `runtime` | `WebContainerRuntime` | StackBlitz | The runtime that runs the container. Left out, it is StackBlitz's `@webcontainer/api`, which loads when the container boots. Pass `vivari()` from `@vite-hub/web-container/vivari` to run it with [Vivari](/docs/web-container/vivari). A runtime has one method, `boot({ coep, workdirName })`, that resolves with the container operations that `bootWebContainer()` calls. |
| `onStatus` | `(status) => void` | | Called on every status change, from the first check on. |

### The container

| Member | Description |
| --- | --- |
| `status` | The latest `stage`, every `steps` entry with `startedAt` and `ms`, and `error` when the stage is `unsupported` or `error`. |
| `preview.ready` | Resolves with `{ url, port }` when the server on `port`, or on the `env.PORT` of a run, is ready. Rejects on startup failure or teardown before readiness. |
| `preview.url`, `preview.port` | The latest server that became ready. |
| `fs` | The WebContainer file system API. |
| `run(command, options?)` | Starts a process. See below. |
| `export(options?)` | Resolves with a binary snapshot of the working directory. Options: `path`, `excludes`, `includes`. |
| `on("status", listener)` | Calls `listener` on every status change. Returns an unsubscribe function. |
| `on("server-ready", listener)` | Calls `listener` with `{ url, port }` for every server that becomes ready. Returns an unsubscribe function. |
| `teardown()` | Stops every process and frees the container. |

### `container.run(command, options?)`

`command` is `"install"` (`npm install`), `"pnpm-install"` (pnpm with a flat `node_modules`), `"dev"`, `"build"` (the npm scripts of the app), or an array such as `["node", "scripts/seed.js"]`.

| Option | Type | Description |
| --- | --- | --- |
| `env` | `Record<string, string>` | Environment variables for this process only. `PORT` defaults to the `port` of `bootWebContainer()`. |
| `cwd` | `string` | Working directory, relative to the container root. |
| `signal` | `AbortSignal` | Kills the process when aborted. |
| `preview` | `boolean` | Treat the process as the server to preview, as `"dev"` does. The status goes to `starting`, then to `ready` when the server on `PORT` listens. Only one `dev` or `preview` run may be active. |

The run has `output` (a `ReadableStream<string>` that you read once), `exit` (resolves with the exit code), `text()` (the last 65,536 characters of output after exit), `write(input)` (writes to stdin), and `kill()`.

For `"dev"` runs and runs with `preview: true`, `run.previewReady` resolves with `{ url, port }` when that run's preview port is ready. It rejects if the process exits, the container reports an error, or you tear down the container before the preview is ready. Use the new run's `previewReady` after a restart: `container.preview.ready` settles only once per container. For other commands, `run.previewReady` is `undefined`.

### `checkWebContainerSupport()`

Returns `{ supported: true }`, or `{ supported: false, reason }` when the page is not cross-origin isolated, has no `SharedArrayBuffer`, or is not a browser page.

### `fetchSnapshot(urls, options?)`

Downloads the parts that `packSnapshot()` wrote, joins them in order, and inflates them. Pass the result, or the promise, to `bootWebContainer({ snapshot })`.

| Option | Type | Description |
| --- | --- | --- |
| `cache` | `string` | A Cache Storage name. Parts found there are not downloaded again. Parts of other URLs in this cache are deleted. |
| `sha256` | `string` | The SHA-256 of the joined parts, in hex. A snapshot that differs is rejected, and none of its parts is cached. |

### `unpackArchive(data)`

Reads a tar or tar.gz archive into `files` for `bootWebContainer({ files })`. `data` is a `Response`, an `ArrayBuffer`, or a `Uint8Array`. Works in the browser. Symlinks stay symlinks, and empty directories are left out. Throws `WEB_CONTAINER_FILE_PATH_INVALID` for an entry with an absolute path or `..`, and for a link that points outside the archive, and `WEB_CONTAINER_ARCHIVE_FAILED` for a response that isn't OK.

### `toFileSystemTree(files)`

Turns `{ "server/index.js": "..." }` into the nested tree that a WebContainer mounts.

### `matchesWebContainerRoute(pathname, routes)`

Returns `true` when `pathname` matches one of the route patterns. Also exported from `@vite-hub/web-container/vite`.

## `@vite-hub/web-container/vite`

| Export | Description |
| --- | --- |
| `webContainerVitePlugin({ routes })` | The Vite plugin that `vitehub({ webContainer })` adds. It sets the isolation headers on `routes` in `vite dev` and `vite preview`, and adds Nitro route rules for them. Each route starts with `/`. `/playground` matches that path only, and `/playground/**` matches it and every path below it. Throws without a route. |
| `resolveWebContainerRoutes(options)` | Checks `routes` and returns a copy. Throws `WEB_CONTAINER_ROUTES_MISSING` or `WEB_CONTAINER_ROUTE_INVALID` for a missing or relative route. |
| `webContainerRouteRules(routes, existing?)` | Returns only the generated Nitro route rules. Copies other properties and headers from matching `existing` rules, then sets the isolation headers. Does not modify `existing`. |
| `webContainerHeaders` | `{ "Cross-Origin-Embedder-Policy": "credentialless", "Cross-Origin-Opener-Policy": "same-origin" }`. |
| `matchesWebContainerRoute(pathname, routes)` | Returns `true` when `pathname` matches one of the route patterns. |

To keep rules for other paths, spread `existing` first and the returned rules second, as the plugin does: `{ ...existing, ...webContainerRouteRules(routes, existing) }`.

## `vite-hub/web-container/snapshot`

Runs in Node at build time, on Linux, macOS, or WSL.

### `createNodeModulesSnapshot(options)`

Installs the dependencies of an app as npm in a WebContainer does, and resolves with `{ snapshot, lockfile }`. `snapshot` holds only `node_modules`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `dir` | `string` | | A folder with the `package.json` (and `.npmrc`) of the app. |
| `dev` | `boolean` | `false` | Keep `devDependencies`. |
| `lockfile` | `string` | | The `lockfile` of an earlier snapshot. The install then runs `npm ci`. |
| `frozenLockfile` | `boolean` | `true` | With `false`, a `lockfile` that no longer matches the app is updated with `npm install` instead of an error. |

### `packSnapshot(data, options?)`

Compresses a snapshot with gzip and splits it into parts of at most `partBytes` (default 20 MiB).

## `vite-hub/web-container/env`

`isWebContainer()` returns `true` when the code runs inside a WebContainer.

## `vite-hub/web-container/connect`

| Export | Description |
| --- | --- |
| `defineConnect(config)` | Describes the accounts that a page offers. Returns `{ providers }`, one entry for each provider with `name`, `kind`, `reach`, `auth`, and `env`. |
| `connectEnv(connect, credentials)` | Maps credentials keyed by provider name to the `env` variable of each provider. |

`config` takes `vercel` (`true` or `{ clientId }`), `github` (`true` or `{ app }`), `netlify`, `openai`, and `anthropic` (`true`), and `cloudflare` (`{ relay: "reader" }`). The [provider table](/docs/web-container/configure#describe-connectable-accounts) lists each `env` variable.

## `@vite-hub/web-container/vivari`

Runs in the browser. Needs the `@vivari/core` peer dependency. See [Vivari runtime](/docs/web-container/vivari).

### `vivari(options?)`

Returns a runtime for `bootWebContainer({ runtime })`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `base` | `string` | `"/__vitehub/vivari/"` | The URL folder of the files of `prepareVivariAssets()`. |
| `documentIsolationPolicy` | `"isolate-and-require-corp" \| "isolate-and-credentialless" \| "none"` | | The `Document-Isolation-Policy` of the page, if it uses one in place of COOP and COEP. |
| `localhostSubdomains` | `"vm" \| "host"` | `"vm"` | Where requests to `*.localhost` names go: to the servers in the container, or to the browser's network. Use `"host"` when the page itself is on a `*.localhost` name that those servers must reach. |

## `@vite-hub/web-container/vivari-assets`

Runs in Node.

| Export | Description |
| --- | --- |
| `prepareVivariAssets({ base?, networkPaths? })` | Reads `@vivari/core`, patches it, and resolves with `{ version, files }`. Each file has a `path` below `base`, its `contents`, and the `headers` to serve it with. A preview page's request for a path that starts with one of `networkPaths` goes to your server instead of the container. Throws `WEB_CONTAINER_VIVARI_PATCH_FAILED` when a patch does not match the installed Vivari. |
| `vivariVitePlugin({ base?, networkPaths? })` | Serves the files in `vite dev` and `vite preview`, and writes them into the client build. |

## `vite-hub/web-container/gateway`

`createWebContainerGateway(options)` returns `{ fetch(request) }`, the server route that gives the container named connections. See [Give an app a backend](/docs/web-container/backend).

| Option | Description |
| --- | --- |
| `connections` | Connections keyed by a lowercase name. Each one is `{ type: "http", url, headers?, forwardAuthorization? }`. A header value is a string or a function that returns one. `forwardAuthorization: true` sends the caller's `Authorization` header to the upstream. |
| `authorize(request)` | Returns the request's grant, `{ id, origin, connections, expiresAt }`, or `undefined` to refuse it. |
| `base` | The path where the gateway answers. Default `/`. |
| `limits` | `{ sockets, messageBytes }`. Defaults `16` and 1 MiB. |

Options that are not valid throw `WEB_CONTAINER_GATEWAY_OPTIONS_INVALID` when the gateway is created.

## `@vite-hub/web-container/vue`

Runs in the browser in a Vue app.

### `useWebContainer(options)`

Boots a WebContainer, installs and starts the app, and keeps its state in Vue refs. Only one WebContainer runs per page.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `files` | `Record<string, string>` | | Text files to mount, keyed by relative path. `reset()` restores them. |
| `assets` | `Readonly<Record<string, Uint8Array>>` | | Binary files mounted next to `files` on each boot. Edits and `reset()` never touch them. |
| `snapshot` | `Uint8Array \| ArrayBuffer \| (() => Promise<Uint8Array \| ArrayBuffer>)` | | Snapshot mounted before `files`. A function runs on each boot. |
| `install` | `WebContainerCommand \| false` | `"install"` | Command that installs dependencies, or `false` to skip install. |
| `start` | `WebContainerCommand \| false` | `"dev"` | Command that starts the dev server, or `false` to boot and install only. |
| `port` | `number` | `3000` | Default `PORT` for the dev server. `env.PORT` overrides it. Only the server on the resulting port becomes the preview. |
| `previewScript` | `string` | | JavaScript that runs first in every HTML page of the preview. |
| `env` | `MaybeRefOrGetter<Record<string, string> \| undefined>` | | Environment variables read again on each install and start run. |
| `immediate` | `boolean` | `true` | Boot when the component mounts. Set `false` to call `boot()` yourself. |

Returns reactive state (`status`, `steps`, `support`, `failure`, `error`, `files`, `modified`, `fs`, `container`, `previewUrl`, `logs`, `online`) and control methods (`boot()`, `install()`, `restart()`, `setFiles(files, { mode? })`, `reset()`, `teardown()`).
