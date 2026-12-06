---
title: Codemods
description: Move an app to ViteHub with npx @vite-hub/codemods. Each codemod edits what it can change safely and reports the rest.
navigation.title: Overview
navigation.order: 1
icon: i-lucide-wand-sparkles
---

A codemod is a program that edits your source files for you. `@vite-hub/codemods` moves an app from a community module to ViteHub. Each codemod edits the files that it can change safely. It ends with a report: the files that it changed, and a numbered list of manual follow-ups with `file:line` where it applies.

```bash [Terminal]
npx @vite-hub/codemods --dry-run
```

The command finds every module in the app that a codemod supports and runs those codemods, one after another. `--dry-run` prints the edits as diffs and writes nothing. The package requires Node.js 22.12 or newer. The migrated app needs Node.js 24.15 or newer for `vite-hub`.

## Move from a Nuxt module

| Codemod | Moves |
| --- | --- |
| [`nuxt-safe-runtime-config`](/docs/codemods/nuxt-modules#nuxt-safe-runtime-config) | A Nuxt app from the `nuxt-safe-runtime-config` module to ViteHub [Env](/docs/env) |
| [`t3-env`](/docs/codemods/nuxt-modules#t3-env) | A Nuxt app from `@t3-oss/env-nuxt` `createEnv()` to ViteHub Env |
| [`resend`](/docs/codemods/nuxt-modules#resend) | `nuxt-resend` and Resend SDK `emails.send()` calls to ViteHub [Email](/docs/email) |
| [`nuxt-cron`](/docs/codemods/nuxt-modules#nuxt-cron) | `nuxt-cron` jobs to ViteHub [Schedule](/docs/schedule) Definitions |
| [`nuxt-better-auth`](/docs/codemods/nuxt-modules#nuxt-better-auth) | A Nuxt app from `@nuxtjs/better-auth` to ViteHub [Auth](/docs/auth) |
| [`docus`](/docs/codemods/nuxt-modules#docus) | A Docus site to [`@vite-hub/docs`](/docs/docs-site) |
| [`nuxt-content`](/docs/codemods/nuxt-modules#nuxt-content) | Nuxt Content collections to ViteHub [Content](/docs/content) Sources |
| [`nuxt-server-imports`](/docs/codemods/nuxt-modules#nuxt-server-imports) | Server files that use ViteHub helpers without an import, to explicit imports |
| [`vite-hub-server`](/docs/codemods/nuxt-modules#vite-hub-server) | Imports from `h3` or `nitro/h3`, to `vite-hub/server` |

## Move owner plugins into `vitehub()`

| Codemod | Moves |
| --- | --- |
| `owner-plugins` | Owner Vite plugins, such as `hubKV()` from `@vite-hub/kv/vite`, in `vite.config.ts` into the matching `vitehub()` option |

`vitehub()` is the one place where an app turns on a feature. Doctor rule [VHUB0040](/docs/reference/doctor-rules#vhub0040) reports an owner plugin in an app config, and this codemod moves it:

```diff [vite.config.ts]
-import { hubKV } from '@vite-hub/kv/vite'
-import { hubQueue } from '@vite-hub/queue/vite'
 import { defineConfig } from 'vite'
+import { vitehub } from 'vite-hub'

 export default defineConfig({
-  plugins: [hubKV({ driver: 'redis' }), hubQueue()],
+  plugins: [vitehub({ kv: { driver: 'redis' }, queue: true })],
 })
```

It adds the options to a `vitehub()` call that is already in `plugins`, and adds `vite-hub` to `package.json`. The report lists each plugin that it cannot move, such as a plugin with a second argument, a plugin inside another call, or a key that `vitehub()` already sets. It reports owner plugins in `vite.plugins` of `nuxt.config.ts`, and you move them into the `vitehub` key.

```bash [Terminal]
npx @vite-hub/codemods owner-plugins --dry-run
```

ViteHub needs Nitro 3: Nuxt 4.7 with the `nitro` package, or Nuxt 5. A codemod that adds `vite-hub/nuxt` adds `nitro` to `package.json` on Nuxt 4.7. On a Nuxt version before 4.7, it stops and writes nothing. Upgrade with `pnpm add nuxt@^4.7.0 nitro`, or add `--nuxt-nightly` to move the app to `npm:nuxt-nightly@5x` in the same run. The codemods do not install packages.

::card-group
  :::card{title="Get started" icon="i-lucide-rocket" to="/docs/codemods/get-started"}
  Preview a migration, run it, and work through the report.
  :::

  :::card{title="Reference" icon="i-lucide-book-open" to="/docs/codemods/reference"}
  CLI options, exit codes, the Node API, and how to add a codemod.
  :::
::
