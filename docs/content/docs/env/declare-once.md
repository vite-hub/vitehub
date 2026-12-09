---
title: Declare Env once
description: Keep the Env declarations in one file that the build, the CLI, server code, and plain Node tests read.
navigation.title: Declare once
navigation.order: 7.25
icon: i-lucide-list-checks
---

Keep the Env declarations of an app in one file. Put them in their own file with `defineEnv()`, then pass the result to `vitehub.env`. The build, the generated types, `vitehub env push`, `vitehub env example`, and Cloudflare `vars` read that one object, so the app keeps one list of variables.

```ts [server/env.ts]
import { defineEnv, env } from 'vite-hub/env'

export default defineEnv({
  prefix: false,
  server: {
    accessToken: env({ secret: true, source: env.source('ACCESS_TOKEN') }),
    maxPerHour: env.number({ default: 60, source: env.source('MAX_PER_HOUR') }),
    handle: env({ optional: true, source: env.source('BLUESKY_HANDLE') }),
  },
})
```

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import appEnv from './server/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { env: appEnv },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import appEnv from './server/env'

export default defineConfig({
  plugins: [vitehub({ env: appEnv })],
})
```
:::
::

Server code imports the same file and calls `useServerEnv()` on it. The types come from the declarations, so the call needs no generated module and no Vite build. It works in the built app on every host and in plain Node, such as `node --test`:

```ts [server/lib/limits.ts]
import appEnv from '../env'

export function hourlyLimit(): number {
  return appEnv.useServerEnv().maxPerHour
}
```

- `appEnv.useServerEnv()` reads the host variables at each call, so a test can set a variable before the call. Pass the request event on Cloudflare when the code runs outside the request that ViteHub tracks.
- A missing required value throws `ENV_REQUIRED_MISSING`, with the variable names.
- It reads env-backed and literal values. If an env-backed declaration uses `env.schemaFrom()`, use the generated `useServerEnv()` for the whole definition. Use `loadServerEnv()` to read provider values.
- `prefix: false` makes Server Env read only the names that `env.source()` gives. Without it, Server Env reads the `VITEHUB_` name first.

## Keep `.env.example` in sync

`vitehub env example` writes `.env.example` from the same declarations, and `vitehub env example --check` fails when the file lacks a declared variable. Run the check in CI so the file cannot drift. See [Inspect Server Env](/docs/cli/primitives#inspect-server-env).

```bash [Terminal]
pnpm vitehub env example
pnpm vitehub env example --check
```
