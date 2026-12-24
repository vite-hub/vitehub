---
title: Add a flag
description: Add a feature flag to a ViteHub app, read it on a page and in a server route, and turn it on for one user from the CLI with no deploy.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Add a flag, read it in server code and in Vue, and turn it on for one signed-in user with no deploy. You need a ViteHub app with [Auth](/docs/auth/get-started) using [`authDatabase()`](/docs/auth/configure#keep-users-in-the-app-database). Run all commands from the app root.

::tutorial-step{title="Add Flags"}
## Add Flags

Run `vitehub add flags`:

```bash [commands/add]
pnpm vitehub add flags
```

It installs `@vite-hub/flags` and the Database packages (`@vite-hub/database`, `drizzle-orm`, and `drizzle-kit`), edits no config file, and creates `server/flags.ts`. ViteHub finds `server/flags.ts` and turns on Flags and the default Database:

```ts [server/flags.ts]
import { defineFlags } from 'vite-hub/flags'

export default defineFlags({
  newEditor: {
    description: 'The new editor.',
    default: false,
    public: true,
    userChoice: true,
  },
})
```

Generate and apply the migration for the Flags tables (`vitehub_flags` and `vitehub_flag_users`):

```bash [commands/migrate]
pnpm vitehub database generate
pnpm vitehub database migrate
```

::

::tutorial-step{title="Read the flag"}
## Read the flag

Create a server route that reads `newEditor` for the request:

```ts [server/api/editor.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useFlags } from 'vite-hub/flags'

export default defineEventHandler(async (event) => {
  const flags = await useFlags(event)
  return { newEditor: flags.newEditor }
})
```

In Vue, `useFlags()` returns the `public` flags for the current visitor. Create `app/pages/editor.vue` (or use `useFlags()` in a component in a Vite Vue app):

```vue [app/pages/editor.vue]
<script setup lang="ts">
import { useFlags } from 'vite-hub/flags/vue'

const flags = useFlags()
</script>

<template>
  <p v-if="flags.newEditor">New editor</p>
  <p v-else>Old editor</p>
</template>
```

::

::tutorial-step{title="Sign up and check the default"}
## Sign up and check the default

Start the dev server:

```bash [commands/start]
pnpm dev
```

Leave it running. In a second terminal, sign up a user and save their session cookie to `cookies.txt`:

```bash [commands/sign-up]
curl -s -c cookies.txt -X POST http://localhost:3000/api/auth/sign-up/email \
  -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","email":"ada@example.com","password":"correct-horse-battery-staple"}'
```

The JSON response includes `user.id`. Copy that id for the next step. If you already signed up in the Auth guide, run `curl -s -b cookies.txt http://localhost:3000/api/auth/get-session` to read `user.id`.

Check the route as the signed-in user and as an anonymous visitor:

```bash [commands/check-default]
curl -s -b cookies.txt http://localhost:3000/api/editor
curl -s http://localhost:3000/api/editor
```

Both return `{"newEditor":false}`. Opening `/editor` shows `Old editor`.

::

::tutorial-step{title="Turn it on for one user"}
## Turn it on for one user

Replace `<USER_ID>` with the `user.id` from the sign-up response, then turn `newEditor` on for that user:

```bash [commands/enable]
pnpm vitehub flags set newEditor true --users <USER_ID>
pnpm vitehub flags explain newEditor <USER_ID>
```

`explain` prints the value, the stored rule, and why the user gets it:

```text [output/explain.txt]
newEditor is true from the stored rule, which names the user.
Rule: {"value":true,"users":["<USER_ID>"]}
Choice: -
```

`explain` does not look up the user's role. If a rule or default reads the role, pass it with `--role admin` for an admin user.

Check both visitors again, with no build and no restart:

```bash [commands/check-rule]
curl -s -b cookies.txt http://localhost:3000/api/editor
curl -s http://localhost:3000/api/editor
```

The signed-in user gets `{"newEditor":true}`. The anonymous visitor still gets `{"newEditor":false}` (and `Old editor`), because a rule with `--users` matches only signed-in users.

To see `New editor` on `/editor`, sign in as the same user in your browser. The browser does not share the session in `cookies.txt`.

Now turn the flag off for everyone, including users who chose it:

```bash [commands/kill-switch]
pnpm vitehub flags set newEditor false
```

Both requests return `{"newEditor":false}` again.

::

## Next

- [Configure rules and user choices](/docs/flags/configure)
- [Read the server API](/docs/flags/server-api)
