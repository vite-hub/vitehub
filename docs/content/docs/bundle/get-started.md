---
title: Measure your first build
description: Turn on bundle reports, build the app, read the size of the client and the server, find why a package is in the output, and compare two builds.
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

In this tutorial, you measure the production build of a ViteHub app, find why one package is in the server output, and prove that a change makes the output smaller.

> [!NOTE] Before you start
> You need a Vite or Nitro app with `vitehub()`, or a Nuxt 4.7 (with the `nitro` package) or Nuxt 5 app with `vite-hub/nuxt`. The `vitehub` CLI comes with the `vite-hub` package.

## Turn on the report

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    bundle: true,
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ bundle: true })],
})
```
:::
::

With `bundle: true`, every production build writes a report for each build environment to `.vitehub/bundle/`. A new build removes the reports of older builds.

## Build and read the size

Run a production build and print the report:

```bash [Terminal]
pnpm build
pnpm vitehub bundle
```

The command prints client and server totals (JavaScript bytes, file count, gzip bytes), startup size, the ten largest groups, the five largest Nuxt page routes, and check findings (or `Checks: no findings.`). Pass `--json` for the full report as JSON. See [Read the report](/docs/bundle/report) for what each number counts.

## Find why a package is in the output

Pass a package, file, or group name to `why` for the shortest import chain from an entry point (read from the end: the last step before the package imports it), or pass a Nuxt URL path to list its startup files, page files, CSS, and largest added modules:

```bash [Terminal]
pnpm vitehub bundle why @libsql/client
pnpm vitehub bundle why /docs/kv
```

## Compare two builds

Save a report before you change the code, rebuild, and compare:

```bash [Terminal]
pnpm vitehub bundle --json > .vitehub/bundle-before.json
pnpm build
pnpm vitehub bundle --against .vitehub/bundle-before.json
```

The command prints byte, gzip, and startup deltas for each side and the groups that changed. `--against` also takes a copy of `.vitehub/bundle/` or the root of another checkout with a build.

Next, see [Checks](/docs/bundle/checks) to fail CI on error findings, [Read the report](/docs/bundle/report), and [Reference](/docs/bundle/reference).
