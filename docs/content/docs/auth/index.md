---
title: Auth
layout: landing
navigation.title: Overview
description: Add sign-up, sign-in, and protected routes to your app with Better Auth, from one server file.
navigation.order: 1
icon: i-lucide-shield-check
---

::product-hero{headline="Add user sign-in and sessions from one file." tagline="Create `server/auth.ts` with Better Auth for `/api/auth` routes and `withAuth()` handlers." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="auth"}
::

::code-tree
```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'

// Sign-up, sign-in, and session routes
// appear under /api/auth.
export default defineAuth({
  appName: 'Acme',
  emailAndPassword: { enabled: true },
  access: {
    // Requests to these APIs need a session
    routes: ['/api/admin/**'],
  },
})
```

```ts [server/api/profile.get.ts]
import { defineEventHandler } from 'h3'
import { withAuth } from 'vite-hub/auth/server'

// Runs only when the user is signed in
export default defineEventHandler(
  withAuth((_event, { user }) => ({
    id: user.id,
    email: user.email,
  })),
)
```

```vue [src/components/SignOutButton.vue]
<script setup lang="ts">
import { useUserSession } from 'vite-hub/auth/vue'

// Session state in the browser
const { loggedIn, user, signOut } = useUserSession()
</script>

<template>
  <button v-if="loggedIn" @click="signOut()">
    Sign out {{ user?.name }}
  </button>
</template>
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { auth: true },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({ auth: true }),
    nitro(),
  ],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({ auth: true }),
  ],
})
```
:::
::

## Pick it when

Pick Auth for user sign-in and sessions. Pick Connections to store OAuth tokens and call third-party APIs.

::product-features
  :::product-feature-item{title="Guard routes and pages" icon="i-lucide-lock" to="/docs/auth/protect-pages"}
  Wrap handlers in `withAuth()`, or set `definePageMeta({ auth: 'user' })` on Nuxt pages.
  :::

  :::product-feature-item{title="Check roles per route" icon="i-lucide-shield-check" to="/docs/auth/server-api#authorize-access-routes"}
  Set `role` for Better Auth `admin()` roles, or `authorize` for other rules. Refused requests get `403`.
  :::

  :::product-feature-item{title="Read sessions in Vue" icon="i-lucide-user-check" to="/docs/auth/server-api#use-it-at-runtime"}
  Call `useUserSession()` for `user`, `loggedIn`, and sign-in or sign-out helpers.
  :::

  :::product-feature-item{title="Store users for production" icon="i-lucide-database" to="/docs/auth/configure#keep-users-in-the-app-database"}
  Install Database and Drizzle Kit, run migrations, and pass `authDatabase()`. Use `stateless()` for social-only apps without a database.
  :::
::

## Next

- [Create your first session](/docs/auth/get-started)
- [Configure where users live](/docs/auth/configure)
- [Read the server API](/docs/auth/server-api)

::agent-only{skill="auth"}
Use Auth when the application needs sign-in, sessions, route protection, or Better Auth server plugins. Auth owns identity and session state. It does not automatically protect Agent, Console, or primitive routes.

Keep route access explicit. Configure the Auth Definition and its `access` policy, then mount the route through the Vite or Nuxt integration. Keep application authorization in the route or Capability that uses the session.

Treat local session storage as development state unless the selected provider
gives it durable storage. A signed-in user is not automatically an Agent Invoker.

Prove the flow with a real sign-in or session lookup, then request a protected route and inspect the generated route or provider output for the selected host.
::
