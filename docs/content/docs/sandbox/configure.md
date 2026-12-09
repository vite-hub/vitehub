---
title: Sandbox configuration
description: Set the Sandbox driver, size, network policy, and credentials, and lay out Sandbox Task packages.
navigation.title: Configure
navigation.order: 6
icon: i-lucide-sliders-horizontal
---

## Choose the driver

`vitehub({ sandbox: { driver } })` sets the driver of every `useSandbox()` call that passes no `driver`. Without it, ViteHub uses the Sandbox of the host, if one exists: Vercel when the `VERCEL` environment variable is set, and the `SANDBOX` Durable Object on Cloudflare when that binding exists. A call with no driver and no such Sandbox throws `SANDBOX_DRIVER_MISSING`. Choosing a driver does not install or provision it. Vercel needs `@vercel/sandbox` and credentials. Cloudflare needs the binding that `sandbox: { tasks: { driver: 'cloudflare' } }` generates. [Hosts](/docs/sandbox/hosts) lists each setup.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    sandbox: { driver: { kind: 'vercel', ports: [3000] } },
  },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ sandbox: { driver: { kind: 'vercel', ports: [3000] } } })],
})
```
::::
:::

The driver is a name, `'cloudflare'`, `'container'`, `'crabbox'`, `'trusted-host'`, or `'vercel'`, or an object with `kind` and the options of that driver. The config holds plain data only. A `token` or a `source.password` fails the build with `SANDBOX_CONFIG_SECRET`: read secrets from the server env. One call can override the driver:

```ts [server/utils/review-box.ts]
import { useSandbox } from 'vite-hub/sandbox'

export const reviewSandbox = (id: string) => useSandbox(id, { driver: 'container' })
```

Each driver has its own options, such as the Docker `image` or the Cloudflare `binding`. [Hosts](/docs/sandbox/hosts) lists them.

## Options that every driver takes

These four options of `useSandbox()` mean the same on every driver. A driver without the capability returns `SANDBOX_OPERATION_UNSUPPORTED` before it opens a Sandbox.

| Option | Type | Needs | Description |
| --- | --- | --- | --- |
| `cpu` | `number` | `resources` | Minimum vCPUs, such as `2` or `0.5`. |
| `memory` | `number` | `resources` | Minimum memory in MiB, such as `4096`. |
| `networkPolicy` | `'allow-all' \| 'deny-all' \| { allow }` | `networkPolicy` | The outbound network. |
| `credentials` | `Record<string, { hosts, value }>` | `credentials` | Secrets that the Sandbox never holds. |

```ts [server/utils/locked-sandbox.ts]
import { useSandbox } from 'vite-hub/sandbox'

export function lockedSandbox(id: string) {
  return useSandbox(id, {
    driver: 'container',
    cpu: 2,
    memory: 4096,
    networkPolicy: { allow: ['registry.npmjs.org', 'api.github.com'] },
    credentials: {
      GH_TOKEN: { hosts: ['api.github.com'], value: () => process.env.GITHUB_BOT_TOKEN ?? '' },
    },
  })
}
```

### Network policy

`'allow-all'` is the default and has no limit. `'deny-all'` has no network exit. `{ allow: [...] }` lets HTTP and HTTPS reach only those hostnames. `'*.example.com'` matches subdomains only. Only Vercel also takes `subnets`. [Hosts](/docs/sandbox/hosts#network-policy) shows how each driver enforces it.

### Credentials

The Sandbox env holds a placeholder under the name of each credential. The driver puts the real value in requests to `hosts`, so the secret stays out of the Sandbox. `value` is a string or a function, and ViteHub reads it each time a session opens. Vercel does this through the network policy `transform`, and the `container` driver through its broker. Cloudflare and the self-hosted drivers have no such edge, so `capabilities.credentials` is `false` there.

### Size

Both values are minimums. ViteHub picks the smallest size of the driver that fits. Only Vercel and `container` can set a size per Sandbox. On Cloudflare, the `instance_type` of the `containers` entry in the Wrangler config sets it. [Size](/docs/sandbox/hosts#size) has the sizes of each driver.

## Sandbox Task packages

### Package projects

Each folder under `server/sandbox-tasks` with a `package.json` and an `index.ts`, `index.mts`, `index.js`, or `index.mjs` entry point is one task. The folder path is its name. Other files are helpers.

```text
server/sandbox-tasks/
├── image/
│   ├── package.json
│   └── index.ts
└── metadata/
    ├── package.json
    └── index.ts
```

ViteHub uses the `packageManager` field in `package.json`, then a lockfile in the package folder, then npm. A nested package never uses an unrelated lockfile from a parent folder. A lockfile makes the install frozen. Dependencies install in the Sandbox before the entry point starts and never go back to your repository.

ViteHub also supports a standard pnpm Workspace with no extra configuration:

```text
server/sandbox-tasks/
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
└── image/
    ├── package.json
    └── index.ts
```

pnpm installs at the Workspace root, and the task runs from `server/sandbox-tasks/image`. ViteHub includes every local package reached through `workspace:*` dependencies, and pnpm links them. Other Workspace packages stay out.

Entry points are ESM. Keep `"type": "module"` and import local `.ts` and `.mts` files by explicit relative path. ViteHub compiles reachable local TypeScript but does not bundle dependencies. It rejects:

- CommonJS
- local package aliases and self-references
- imports that leave the package
- Workspace dependencies with TypeScript runtime entries

### Free-form Definitions

Outside `server/sandbox-tasks`, name a file `<path>.sandbox-task.ts` (or `.mts`, `.cts`, `.js`, `.mjs`, `.cjs`) and default-export `defineSandboxTask()`. This free-form Definition uses its nearest `package.json`, so several files can share one package.

```ts [server/tools/resize.sandbox-task.ts]
import { defineSandboxTask } from 'vite-hub/sandbox/task'

export default defineSandboxTask({
  timeout: "1m",
  run: async (payload: { width: number } = { width: 640 }) => ({ width: payload.width }),
})
```

## Definition options

| Option | Where | Type | Description |
| --- | --- | --- | --- |
| `vitehub.sandboxTask.timeout` | `package.json` | `Duration` | Timeout for one attempt, such as `"30s"`. A bare number fails with `RUNTIME_DURATION_INVALID`. |
| `vitehub.sandboxTask.transfer` | `package.json` | `object` | Limits for a package-backed Definition. See [Transfer limits](#transfer-limits). |
| `run` | `defineSandboxTask()` | `function` | Required function. Called with `(payload, context)`. |
| `timeout` | `defineSandboxTask()` | `Duration` | Timeout for one attempt, such as `"30s"`. A bare number fails with `RUNTIME_DURATION_INVALID`. |
| `env` | `defineSandboxTask()` | `Record<string, string>` | Environment variables for the run. |
| `transfer` | `defineSandboxTask()` | `object` | Limits on the payload, context, and result of a run. See [Transfer limits](#transfer-limits). |
| `project` | `defineSandboxTask()` | `boolean` | Turn package-project packaging on or off. Omit it to let ViteHub detect it. |

Each timeout must be a Duration longer than 0 and no longer than 2147483647 milliseconds. Without a timeout, a run stops after 5 minutes ("5m") on every provider. Vercel also has a plan maximum, see [Limits and errors](/docs/sandbox/limits-and-errors#timeouts). `defineSandboxTask()` options must be static JSON values, because ViteHub reads them at build time.

## Transfer limits

`transfer` limits what one run sends into the Sandbox and what the handler returns. Set it in `defineSandboxTask()` or as `vitehub.sandboxTask.transfer` in the task package's `package.json`. Each limit is a whole number from 1 to `1_073_741_824`.

| Key | Default | Limit |
| --- | --- | --- |
| `maxInputBytes` | `4_194_304` (4 MiB) | UTF-8 bytes of the payload and context JSON. |
| `maxOutputBytes` | `4_194_304` (4 MiB) | UTF-8 bytes of successful result JSON, including base64-encoded `Response` bodies. |
| `maxDepth` | `32` | Levels of nested arrays and objects in the payload, context, or result. |
| `maxSidecars` | `64` | Number of `Blob`, `Uint8Array`, and `Buffer` values in the input, and in the result. |
| `maxSidecarBytes` | `67_108_864` (64 MiB) | Total bytes of the binary values in the input, and in the result. |

```ts [server/tools/resize.sandbox-task.ts]
import { defineSandboxTask } from 'vite-hub/sandbox/task'

export default defineSandboxTask({
  transfer: { maxInputBytes: 2_097_152, maxSidecars: 8 },
  run: async (payload: { image: Blob }) => payload.image.size,
})
```

A run that exceeds a limit fails with `SANDBOX_TASK_TRANSFER_LIMIT` in `error.code`. For input, the run fails before the handler starts and before ViteHub writes a binary file to the Sandbox. For the result, the run fails before ViteHub parses it or reads its files.

## Package entry point

The package `index.ts` default-exports a normal async function. ViteHub calls it with the payload and context and returns its result. The entry point does not import `@vite-hub/sandbox/task`.

```ts [server/sandbox-tasks/image/index.ts] fragment
export default async function optimize(
  payload: { image: Blob },
  context: { requestId: string },
) {
  return await optimizeImage(payload.image, context.requestId)
}
```

The entry point can use package imports, top-level await, `process.cwd()`, environment variables, and a filesystem, with no framework import.
