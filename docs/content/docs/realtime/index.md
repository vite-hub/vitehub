---
title: Realtime collaboration
layout: landing
navigation.title: Overview
description: Let several people edit a TipTap document together in real time and save changes to a file.
navigation.order: 1
icon: i-lucide-radio
---

::product-hero{tagline="Let several people edit one document at the same time, with live changes and automatic saves to a file." hosts="Cloudflare, Node, Docker"}
  :hero-figure{name="realtime"}
::

::code-tree{feature="realtime"}
```ts [server/realtime/docs.ts]
import { defineRealtime } from 'vite-hub/realtime'

// This file defines the docs room.
export default defineRealtime({
  // Only signed-in users can read and edit
  authorize: true,
  // Save each document to the docs Workspace
  document: { workspace: 'docs' },
  // Let the editor save a version on request
  history: {
    checkpoint: { message: 'Save document' },
  },
})
```

```vue [src/App.vue]
<script setup lang="ts">
import { EditorContent, useEditor } from '@tiptap/vue-3'
import {
  useRealtimeTiptap,
} from 'vite-hub/realtime/vue'
import PeopleList from './components/PeopleList.vue'

// Everyone on this page edits the same file
const realtime = useRealtimeTiptap('docs', 'welcome.md')
const { people, history } = realtime
const editor = useEditor({
  extensions: realtime.extensions.value,
})
</script>

<template>
  <PeopleList :people="people" />
  <EditorContent :editor="editor" />
  <button @click="history.checkpoint()">
    Save version
  </button>
</template>
```

```vue [src/components/PeopleList.vue]
<script setup lang="ts">
import type { RealtimePerson } from 'vite-hub/realtime'

// Each person has a name and a color
defineProps<{ people: RealtimePerson[] }>()
</script>

<template>
  <ul>
    <li
      v-for="person in people"
      :key="person.clientId"
      :style="{ color: person.color }"
    >
      {{ person.name }}
    </li>
  </ul>
</template>
```

```ts [server/workspaces/docs.ts]
import { defineWorkspace } from 'vite-hub/workspace'

// The files that the docs room saves to.
// Memory is for development only.
export default defineWorkspace({
  store: { driver: 'memory' },
  rules: {
    '/**': { write: true, mediaType: 'text/markdown' },
  },
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // Share rooms through Redis (REDIS_URL) or a Postgres Default Database
    realtime: true,
    workspace: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import vue from '@vitejs/plugin-vue'
import { nitro } from 'nitro/vite'
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    vue(),
    nitro(),
    vitehub({
      host: 'node',
      // Share rooms through Redis (REDIS_URL) or a Postgres Default Database
      realtime: true,
      workspace: true,
    }),
  ],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import vue from '@vitejs/plugin-vue'
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    vue(),
    vitehub({
      host: 'node',
      // Share rooms through Redis (REDIS_URL) or a Postgres Default Database
      realtime: true,
      workspace: true,
    }),
  ],
})
```
:::

```ts [Checkpoint] fragment
const [error, checkpoint] = await realtime.history.checkpoint()
if (error) throw error

checkpoint.document.body
checkpoint.snapshot
```
::

::product-features
  :::product-feature-item{title="One file defines a room" icon="i-lucide-file-code-2" to="/docs/realtime/get-started#define-realtime"}
  Create a file in `server/realtime`. Your editor connects by file name.
  :::

  :::product-feature-item{title="Works with your TipTap editor" icon="i-lucide-code-2" to="/docs/realtime/get-started#connect-a-tiptap-editor"}
  `useRealtimeTiptap()` gives your TipTap editor live sync and its connection state.
  :::

  :::product-feature-item{title="See who is editing" icon="i-lucide-users" to="/docs/realtime/server-api#carets"}
  Each person gets a name and a color. Everyone else sees their cursor.
  :::

  :::product-feature-item{title="Presence parts in @vite-hub/ui" icon="i-lucide-users" to="/docs/ui/blocks/collaborative-editor"}
  Pass `people`, `status`, and save state straight into the avatar stack and status UI parts.
  :::

  :::product-feature-item{title="Saves on its own" icon="i-lucide-save" to="/docs/realtime/configure#control-saves"}
  Edits save 2 seconds after typing stops and when the last person leaves.
  :::

  :::product-feature-item{title="Decide who can join" icon="i-lucide-lock" to="/docs/realtime/server-api#identity-and-authorization"}
  `authorize: true` allows only signed-in people. `authorize()` decides who reads or edits each document.
  :::

  :::product-feature-item{title="Runs on Node or Cloudflare" icon="i-lucide-server" to="/docs/realtime/configure#host-support"}
  Node instances share rooms over Postgres or Redis. Cloudflare runs rooms in a SQLite-backed Durable Object.
  :::

  :::product-feature-item{title="Content documents edit live" icon="i-lucide-file-pen-line" to="/docs/content/editing-together#live-editing"}
  With Realtime on, Content adds a `content` definition for your own live editor: carets, field focus, and drafts that save themselves.
  :::
::

::agent-only{skill="realtime"}
Use Realtime for collaborative state that changes while clients are connected. Realtime keeps the driver, document format, and durable checkpoints explicit.

The Configure page describes the driver of each host and persistence.

On Cloudflare, rooms use Durable Objects. On Node and Vercel, `auto` shares rooms through Redis (`REDIS_URL` or a Redis `KV_URL`) or Postgres (`REALTIME_POSTGRES_URL` or a Default Database that uses postgres.js). Without a bus, Node keeps rooms in one process and Vercel reports an error. Vercel rejects `memory` in production. Netlify and Deno do not support Realtime.

Rooms save through a document adapter: `document: { workspace }` writes Markdown files, or pass `{ load, save }` for your own storage and throw `RealtimeDocumentConflict` on a stale `ifDigest`. A presence-only definition sets `document: false` and clients join with `connectRealtimeRoom()`. The Yjs state is the source of truth while a room is open; an external write re-seeds the room and resets clients. Use `editor` for a custom schema and async Markdown codec, `fields` for structured values, `identify()` and `authorize()` for identity and access. Inspect definitions with `vitehub inspect definitions`.

Realtime is the collaboration layer for the supported document and editor
models. It does not replace Auth, Workspace persistence, or a general WebSocket
server.

Prove two clients joining, a concurrent edit, an idle save, reconnect, and a reset after an external write. Inspect the generated registry and handler for hosted output.
::
