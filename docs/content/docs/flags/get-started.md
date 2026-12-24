---
title: Add a flag
description: Add a feature flag to a ViteHub app, read it on a page, and turn it on for one user from the CLI with no deploy.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Add a flag, read it on a page, and turn it on for one user with no deploy. You need a ViteHub app with [Auth](/docs/auth/get-started). Run all commands from the app root.

::tutorial-step{title="Install Flags"}
## Install Flags

Install Flags and the Database packages:

```bash pm [commands/install]
pnpm add @vite-hub/flags @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

::

::tutorial-step{title="Define the flags"}
## Define the flags

Create `server/flags.ts`. This file turns on Flags and the default Database:

```ts [server/flags.ts]
import { defineFlags } from 'vite-hub/flags'

export default defineFlags({
  newEditor: {
    description: 'The new editor.',
    default: false,
    public: true,
    userChoice: true,
  },
  listLayout: {
    values: ['list', 'grid'],
    default: 'list',
    public: true,
  },
})
```

Write and apply the migration for the Flags tables:

```bash
vitehub database generate
vitehub database migrate
```

::

::tutorial-step{title="Read a flag"}
## Read a flag

In Vue, `useFlags()` returns the values of the `public` flags for the current user:

```vue [app/pages/editor.vue]
<script setup lang="ts">
import { useFlags } from 'vite-hub/flags/vue'

const flags = useFlags()
</script>

<template>
  <NewEditor v-if="flags.newEditor" />
  <OldEditor v-else />
</template>
```

In server code, pass the event:

```ts [server/api/documents.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useFlags } from 'vite-hub/flags'

export default defineEventHandler(async (event) => {
  const flags = await useFlags(event)
  return { layout: flags.listLayout }
})
```

::

::tutorial-step{title="Turn it on for one user"}
## Turn it on for one user

Run the dev server, then turn the flag on for one user. The page changes on the next request, with no build:

```bash
vitehub flags set newEditor true --users user_123
vitehub flags explain newEditor user_123
```

`explain` prints the value and why the user gets it. Turn the flag off for everyone, also for users that chose it:

```bash
vitehub flags set newEditor false
```

::

## Next

- [Configure rules and user choices](/docs/flags/configure)
- [Read the server API](/docs/flags/server-api)
