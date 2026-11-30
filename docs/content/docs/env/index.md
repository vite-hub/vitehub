---
title: Env
layout: landing
navigation.title: Overview
description: Declare your settings and secrets once, then read them as typed values in browser and server code.
navigation.order: 1
icon: i-lucide-key-round
---

::product-hero{headline="Declare typed settings and secrets for your app." tagline="Parse host strings into typed values with `usePublicEnv()` and `useServerEnv()`." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="env"}
::

::code-tree
:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      // Safe to show in the browser
      public: {
        appName: env({ default: 'Acme' }),
      },
      // Only server code can read these
      server: {
        github: {
          token: env({
            secret: true,
            source: env.source('GITHUB_TOKEN'),
          }),
        },
        dryRun: env.boolean({ default: true }),
      },
    },
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      // Safe to show in the browser
      public: {
        appName: env({ default: 'Acme' }),
      },
      // Only server code can read these
      server: {
        github: {
          token: env({
            secret: true,
            source: env.source('GITHUB_TOKEN'),
          }),
        },
        dryRun: env.boolean({ default: true }),
      },
    },
  }), nitro()],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      // Safe to show in the browser
      public: {
        appName: env({ default: 'Acme' }),
      },
      // Only server code can read these
      server: {
        github: {
          token: env({
            secret: true,
            source: env.source('GITHUB_TOKEN'),
          }),
        },
        dryRun: env.boolean({ default: true }),
      },
    },
  })],
})
```
:::

```ts [src/app.ts]
import { usePublicEnv } from '#vitehub/env/public'

// Public values work in browser code
const { appName } = usePublicEnv()
document.title = appName
```

```ts [server/api/issues.get.ts]
import { defineEventHandler } from 'h3'
import { useServerEnv } from 'vite-hub/env'

export default defineEventHandler(async () => {
  const { github } = useServerEnv()

  // A secret stays hidden until you unseal it
  const token = github.token.unseal()
  const response = await fetch(
    'https://api.github.com/issues',
    { headers: { authorization: `Bearer ${token}` } },
  )
  return response.json()
})
```

```ts [server/api/publish.post.ts]
import { defineEventHandler } from 'h3'
import { useServerEnv } from 'vite-hub/env'

export default defineEventHandler(() => {
  // dryRun is a boolean, not the text "true"
  const { dryRun } = useServerEnv()
  if (dryRun) return { published: false }

  return { published: true }
})
```
::

## Pick it when

Pick Env for deploy settings and secrets. Pick Connections for user OAuth tokens, or KV for mutable settings.

::product-features
  :::product-feature-item{title="Split browser and server values" icon="i-lucide-split" to="/docs/env/configure#env-config-sections"}
  Public values bake into client bundles at build. Server values stay on the server. Needs the Vite plugin.
  :::

  :::product-feature-item{title="Parse strings into typed values" icon="i-lucide-code-2" to="/docs/env/configure#typed-values"}
  Declare booleans, numbers, enums, or schemas. One missing server value fails every `useServerEnv()` call, unless `optional: true`.
  :::

  :::product-feature-item{title="Hide secrets until you unseal" icon="i-lucide-lock" to="/docs/env/server-api#use-it-at-runtime"}
  Secrets print redacted until `.unseal()`. Unseal late, because Env cannot stop manual leaks.
  :::

  :::product-feature-item{title="Load external stores and rotate" icon="i-lucide-refresh-cw" to="/docs/env/bridge#replace-a-credential"}
  Read outside stores with `loadServerEnv()`, or add Env Bridge with a database store to replace keys at runtime.
  :::
::

## Next

- [Set up Env](/docs/env/get-started)
- [Configure Env](/docs/env/configure)
- [Read Env limits](/docs/env/limits-and-errors)

::agent-only{skill="env"}
Use Env to declare public, build-time, server runtime, and secret values with typed accessors. Keep secret values out of source and client bundles.

Import `useServerEnv()` and `usePublicEnv()` from `vite-hub/env` in server code, and `usePublicEnv()` from `#vitehub/env/public` in browser code. Provider-backed Env values are read through the declared provider and do not become public automatically.

For a token that the client carries but must not read or change, such as an upload ticket, a signed link, or OAuth state, use `seal()` and `unseal()` from `vite-hub/env`. Do not write your own AES-GCM or HMAC code.

Prove missing, valid, and invalid values in the same host mode you will deploy. Inspect declaration metadata, never secret contents.
::
