# @vite-hub/realtime

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Yjs" src="https://img.shields.io/static/v1?label=Yjs&amp;message=collaboration&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=discovery&amp;color=blue">
</p>

`@vite-hub/realtime` synchronizes TipTap editors through Yjs while a ViteHub Workspace owns the canonical Markdown files. Apps turn it on with `vitehub({ realtime })` from [`vite-hub`](https://www.npmjs.com/package/vite-hub).

Realtime is for collaborative documents, presence, explicit Workspace checkpoints, and requests from the server to one browser in a room. It is not a general-purpose WebSocket or event-broadcasting API.

The save status has `savedAt` as a `Date`, or `null` before the first save. Over JSON it is an ISO string.

## Install

```sh
pnpm add vite-hub @vite-hub/realtime @vite-hub/workspace @tiptap/vue-3 drizzle-orm@1.0.0-rc.6 nitro vite vue
```

ViteHub Realtime requires Node.js 24.15 or newer. The published client adapter is for Vue. The package declares `vite` and `vue` as optional peers so server-only integrations do not install unused framework tooling; this walkthrough uses both. It also declares `drizzle-orm` as a peer: Realtime depends on Auth, and Auth uses the app's copy of Drizzle.

## Connect one document

This local setup keeps both the room and its Workspace in memory.

```ts
// vite.config.ts
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({ workspace: true, realtime: { driver: "memory" } })],
})
```

Declare a Realtime Definition with a writable Workspace. The relative file name `server/realtime/docs.ts` becomes the name `docs` of the Realtime Definition and of its Workspace. To share a Workspace, define it in `server/workspaces/<name>.ts` and set `document: { workspace: "<name>" }`.

```ts
// server/realtime/docs.ts
import { defineRealtime } from "@vite-hub/realtime"

export default defineRealtime({
  authorize: true,
  document: {
    workspace: {
      store: { driver: "memory" },
      rules: {
        "/**": { write: true, mediaType: "text/markdown" },
      },
    },
  },
  history: { checkpoint: true },
})
```

Connect a browser to the `docs` definition and a safe Workspace path. `useRealtimeTiptap()` exposes Vue refs for the room state and TipTap extensions bound to its Yjs document.

```vue
<!-- app/components/DocumentEditor.vue -->
<script setup lang="ts">
import { EditorContent, useEditor } from "@tiptap/vue-3"
import { useRealtimeTiptap } from "@vite-hub/realtime/vue"
import { computed } from "vue"

const realtime = useRealtimeTiptap("docs", "guides/welcome.md")
const editor = useEditor({
  extensions: realtime.extensions.value,
})
const connection = computed(() =>
  realtime.synced.value ? "Document synced" : `Realtime: ${realtime.status.value}`,
)
</script>

<template>
  <p aria-live="polite">{{ connection }}</p>
  <EditorContent :editor="editor" />
</template>
```

Open the page in two tabs. Each tab first reports `Realtime: connecting`, then `Document synced`. Edits sync between them, and `realtime.people.value` reports the connected people.

For a demo with two editors on one page, pass `{ local: true }` to both calls to `useRealtimeTiptap`. Editors with the same definition and document ID share content and presence in that page. They do not connect to a server, load an Auth session, or save to Workspace. Reloading clears the document.

By default, the editor uses the app's build-time base path and opens a second socket for Workspace changes. A client that serves several apps on one origin can set the app path when it opens the editor. Set `workspaceEvents: false` if it only needs the document room.

```ts fragment
const realtime = useRealtimeTiptap("docs", "guides/welcome.md", {
  baseURL: "/p/abc",
  workspaceEvents: false,
})
```

The room reconnects, saves, refreshes, and creates checkpoints under `/p/abc/_vitehub/realtime/docs/`. With Workspace events off, `workspace.notify()` sends nothing and `workspace.change.value` stays undefined. Carets and document edits still sync.

`realtime.extensions` also draws other people's carets and selections with TipTap's CollaborationCaret classes. Pass `carets: { render, selectionRender }` to change their markup, or `carets: false` to leave them out:

```ts
import { useRealtimeTiptap } from "@vite-hub/realtime/vue"

const realtime = useRealtimeTiptap("docs", "guides/welcome.md", {
  carets: {
    selectionRender: user => ({ class: "ProseMirror-yjs-selection", style: `background-color: ${user.color}33` }),
  },
})
```

Room updates do not write the Workspace document. Save the current Markdown and create a Workspace snapshot explicitly:

```ts fragment
const [error, checkpoint] = await realtime.history.checkpoint()
if (error) throw error

console.log(checkpoint.document.body)
console.log(checkpoint.snapshot.id)
```

Checkpoints use the Workspace Store's author by default. Set `document.checkpointAuthor` only to look up a Git identity approved for publication for the identified requester. Leave it unset for GitHub branches that require signed commits.

## Share presence without a document

Set `document: false` when a room only shows who is there and what each person shares, such as a cursor. Nothing loads or saves, `authorize()` is asked only for `read`, and the rooms work with every Realtime driver.

```ts
// server/realtime/presence.ts
import { defineRealtime } from "@vite-hub/realtime"

export default defineRealtime({
  authorize: true,
  document: false,
})
```

Join a room with `connectRealtimeRoom()` from `@vite-hub/realtime/client`:

```ts fragment
import { connectRealtimeRoom } from "@vite-hub/realtime/client"

const room = connectRealtimeRoom("presence", "boards/42")
room.setLocal("cursor", { x: 120, y: 80 })
room.onUpdate(() => console.log(room.people(), room.states()))
```

A client that sends a document update is disconnected. `save()`, `refresh()`, and `history.checkpoint()` requests get HTTP 404, and `room.refresh()` returns `{ reseeded: false }`.

## Ask one browser from the server

A presence Definition with `requests: true` lets server code ask the one browser in a room and wait for its answer. The Agent page bridge uses it.

```ts
// server/realtime/tabs.ts
import { defineRealtime } from "@vite-hub/realtime"

export default defineRealtime({ access: "public", document: false, requests: true })
```

```ts fragment
// In the browser
const room = connectRealtimeRoom("tabs", tabId)
room.onRequest(body => ({ title: document.title }))

// On the server
import { useRealtime } from "@vite-hub/realtime"

const [error, answer] = await useRealtime("tabs").room(tabId).request({ want: "title" })
```

`scope: "user"` keeps a room per person: the same room id for two signed-in people is two rooms, and `room(id, { user })` asks only that person's room (`user: null` for everyone without a session). One browser answers: a room with two browsers returns `REALTIME_ROOM_CROWDED`. A room without one waits `"5s"` (`wait`) for it to join, then returns `REALTIME_ROOM_EMPTY`. The answer must come within `"30s"` (`timeout`), from the browser that was asked, and be under 1 MiB. On Cloudflare the request goes through the Durable Object. With Redis or Postgres it reaches only browsers on the same instance (`REALTIME_ROOM_ELSEWHERE`), and `capabilities.crossInstanceRequests` is `false`.

`useRealtime(definition).room(id).notify(body)` sends `body` to every browser in a room of a presence Definition and does not wait for an answer. Browsers read it with `room.onNotice()`. Use it when the server changes data that open pages show. It needs no `requests: true`, reaches the other instances through Redis or Postgres, and never throws. It returns `[error, { delivered }]`. `room.people()` returns `[error, people]`, and `useRealtime(name).capabilities` tells what the room driver supports.

For `scope: "user"`, use `room(id, { user: "user-id" })`, or `notify(body, { users: ["first-id", "second-id"] })` to send only to those user rooms. The list uses one call to the Durable Object on Cloudflare. A list does not send to a shared room.

## Deployment and security boundaries

- The Vue adapter connects to the generated same-origin `/_vitehub/realtime/**` WebSocket route. The Vite integration registers that route and discovers `server/realtime` definitions. In a component it prepares the editor extensions during setup and connects when the component mounts, so the server render and the first browser render both have `status` `disconnected`.
- `driver: "memory"` is single-process and loses room state when the process stops. ViteHub rejects it for known distributed hosts. It retains at most 128 active rooms.
- `driver: "cloudflare"` uses a SQLite-backed Cloudflare Durable Object. `driver: "auto"` selects it when a Cloudflare host or hosting environment can be resolved.
- On a Node or Vercel build, `driver: "auto"` picks when the server starts: `redis` with `REDIS_URL` or a Redis `KV_URL`, else `postgres` with `REALTIME_POSTGRES_URL` or the postgres.js client of a Postgres Default Database (`DATABASE_URL` is not read), else `memory`. A borrowed Database client is never closed. It prints the choice at boot. With `redis` or `postgres`, each instance holds its rooms in memory and shares Yjs updates and awareness with the other instances through Redis pub/sub (Redis 6 or later) or Postgres `LISTEN`/`NOTIFY`. The instances start each room from one shared record (`vitehub_realtime_rooms` on Postgres), and saves of one room run one at a time under a lock, so `ifDigest` stays correct across instances. `NOTIFY` payloads over 8,000 bytes go through the `vitehub_realtime_messages` table. Each app has its own namespace on the bus (`realtime.namespace`, else the app name; `REALTIME_NAMESPACE` replaces it at runtime), so two apps on one Redis or Postgres never share a room. Presence of a stopped instance leaves at once, and that of a crashed instance after the 30 second Yjs awareness timeout. On Vercel, Functions serve the WebSockets through Nitro's `vercel` preset, and each connection stays on one instance. A Vercel instance has no `memory` fallback: without Redis or Postgres the first connection fails with `REALTIME_MISSING_SHARED_BUS`, and `driver: "memory"` fails the build. A connection closes at the maximum duration of the function, and the client reconnects. Netlify and Deno builds fail with `REALTIME_MISSING_DRIVER`.
- Durable rooms do not make Workspace files durable. Production checkpoints need a durable Workspace Store with conditional writes; memory Workspace Stores are rejected for durable checkpoints.
- Each Realtime Definition must set `authorize: true`, `authorize()`, or `access: "public"`. Otherwise the server rejects it with `REALTIME_MISSING_ACCESS`. `authorize()` allows only when it returns `true`; `undefined` and `false` deny. It also runs for signed-out callers, with `user: null`. Without `identify()`, its `user` has the same fields and values as the `user` of `requireAuth(event)`, such as `role` and `image: null`. With `identify()`, the callback gets its result unchanged and types it as `RealtimeUser`. Narrow extra fields before you use them. Presence, room holds, and checkpoints get only `id`, `name`, `email`, and `image`. `authorize: true` needs ViteHub Auth or `identify()`; it verifies the user and replaces client-supplied presence identity. `access: "public"` lets each person read and write each Realtime. Presence in a public definition is untrusted and must not authorize application actions.
- Requests with an `Origin` other than the app's get 403 on each definition, unless `origins()` accepts the origin.
- Other packages, such as Content live editing, can contribute definitions. Realtime adds them only when the build has a Realtime driver and leaves them out without an error otherwise. A file in `server/realtime` with the same name wins.
- Realtime routes follow the app base, including a Nuxt `app.baseURL`. With Vite `base: "/portal/"`, connections use `/portal/_vitehub/realtime/**`; Nitro's own `baseURL` is counted once.
- `useRealtime(definition).room(id).refresh()` tells an open room that its stored copy changed outside it. Document adapters may implement `hold()` and `release()` to keep a lease while writers are in a room.
- One WebSocket message is limited to 1 MiB. Document state and awareness state are each limited to 8 MiB per room, and one peer can own at most 1,024 awareness clients.
- Changing or disabling the document, or disposing its Vue scope, destroys the document provider. `save()`, `history.checkpoint()`, and `refresh()` return `[error, data]` with a `RealtimeRequestErrorCode`. A `REALTIME_REQUEST_FAILED` error has the HTTP status in `error.data.status`. A refused request returns the code that the server names, such as `REALTIME_SOURCE_CHANGED` when the stored document changed, or `REALTIME_SYNC_PENDING` after 20 retries. A checkpoint returns `REALTIME_DISCONNECTED` during a document switch until the Vue watcher creates the new document, and when its original document is disconnected or replaced during a retry. The application still owns editor disposal, checkpoint error handling, and reconnect UX.

## Refusals and failures in logs

With the evlog Nitro module registered, a refused connection, save, checkpoint, or refresh gets a `realtime` field on its request's wide event: `{ definition, room, refused, status, code? }`. A room id of a `document: false` Definition is a short hash, because it can be a token. After the WebSocket opens, close codes, connection errors, failed sync between Node instances, and failed background saves are their own evlog events, `{ action: "realtime", message, realtime: { definition, room, closed | failed } }`. Without evlog, Realtime prints the sync and save failures to the console. See [Limits and errors](https://vitehub.dev/docs/realtime/limits-and-errors#see-refusals-and-failures-in-logs).

## Public imports

| Import | Purpose |
| --- | --- |
| `@vite-hub/realtime` | `defineRealtime()`, `useRealtime()`, and portable Realtime types. |
| `@vite-hub/realtime/vite` | `hubRealtime()`, the plugin that `vitehub({ realtime })` adds. It discovers definitions and generates the server wiring. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |
| `@vite-hub/realtime/editor` | `defineRealtimeEditor()`, `realtimeMarkdownEditor`, `createRealtimeEditorExtensions()`, `readRealtimeStatus()`, and `realtimeDocumentLayout`, for a custom editor codec or a server that reads a room document. |
| `@vite-hub/realtime/vue` | `useRealtimeTiptap()` for Vue, TipTap, presence, status, and checkpoints. |
| `@vite-hub/realtime/agent` | `agentRealtime`, the handle that ViteHub passes to the Agent `page()` Capability. Apps do not import it. |
| `@vite-hub/realtime/client` | `connectRealtimeRoom()` to share presence without an editor, in any framework. |
| `@vite-hub/realtime/client/notices` | `connectRealtimeNotices()` to receive server `notify()` notices over a plain WebSocket without Yjs. The server accepts these subscriptions only for presence rooms with `document: false` and without `requests: true`. |
| `@vite-hub/realtime/client/browser.js` | The same client as one prebuilt ES module with no imports, for a script that another site loads from your app without a bundler. |
| `@vite-hub/realtime/server` | `isRealtimeAvailable()`, `inspectRealtimeBus()`, `workspaceDocument()`, and `blobDocument()`. ViteHub generates the Realtime route. |
| `@vite-hub/realtime/bus` | `useRealtimeBus()` and `closeRealtimeBuses()`, the Postgres and Redis buses that the generated Node handler uses, and the `RealtimeBus` types. |

Generated files under `.vitehub/nitro/realtime` are inspectable build output, not application imports.

`inspectRealtimeBus()` reports the recorded Node bus status without connection URLs or raw driver errors. When no Node bus is registered, such as in Vite dev or an explicit memory build, `driver` is `null`. A shared bus reports `connected` only after its first room subscription succeeds. Pass a driver or options to preview configuration instead of reading live state.

## Learn more

- [Realtime collaboration](https://vitehub.dev/docs/realtime) covers drivers, checkpoints, workspace events, quotas, and generated output.
- [Workspace](https://vitehub.dev/docs/workspace) covers stores, write rules, snapshots, and persistence.
- [Auth](https://vitehub.dev/docs/auth) covers session setup and trusted origins.
- [Configuration options](https://vitehub.dev/docs/reference/config-options) lists every Realtime module option.
