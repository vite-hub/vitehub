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

## User reference

- [Choose a driver](https://vitehub.dev/docs/realtime/configure#choose-a-driver), [Share rooms across Node instances](https://vitehub.dev/docs/realtime/configure#share-rooms-across-node-instances), [Deploy to Vercel](https://vitehub.dev/docs/realtime/configure#deploy-to-vercel), and [Control saves](https://vitehub.dev/docs/realtime/configure#control-saves) for `memory`, `cloudflare`, `redis`, `postgres`, `auto`, namespaces, and save locks.
- [Realtime server API](https://vitehub.dev/docs/realtime/server-api#custom-document-adapters), [Identity and authorization](https://vitehub.dev/docs/realtime/server-api#identity-and-authorization), [Carets](https://vitehub.dev/docs/realtime/server-api#carets), [Saves, refresh, and resets](https://vitehub.dev/docs/realtime/server-api#saves-refresh-and-resets), and [Workspace documents and history](https://vitehub.dev/docs/realtime/server-api#workspace-documents-and-history) for `defineRealtime()`, `useRealtimeTiptap()`, `history.checkpoint()`, `document.checkpointAuthor`, `origins()`, and `useRealtime()`.
- [Presence without an editor](https://vitehub.dev/docs/realtime/presence#presence-without-an-editor), [Requests to a browser](https://vitehub.dev/docs/realtime/presence#requests-to-a-browser), and [Notices to every browser](https://vitehub.dev/docs/realtime/presence#notices-to-every-browser) for `document: false`, `connectRealtimeRoom()`, `requests: true`, `scope: "user"`, `room.request()`, and `room.notify()`.
- [Realtime hosts](https://vitehub.dev/docs/realtime/hosts#capabilities) and [Limits and errors](https://vitehub.dev/docs/realtime/limits-and-errors#see-refusals-and-failures-in-logs) for driver capabilities, quotas, `REALTIME_*` codes, and evlog events.

## Contributor contracts and host invariants

- **Vue SSR and client options**: `useRealtimeTiptap()` prepares editor extensions during setup and connects when the component mounts, so the server render and the first browser render both have `status` `disconnected`. Pass `{ local: true }` for two editors on one page to share content and presence without a server, Auth session, or Workspace save (reloading clears the document). Pass `{ baseURL, workspaceEvents: false }` when serving several apps on one origin or skipping the Workspace event socket: the room reconnects, saves, refreshes, and creates checkpoints under `<baseURL>/_vitehub/realtime/<definition>/`, while `workspace.notify()` sends nothing and `workspace.change.value` stays `undefined`.
- **Checkpoints and retries**: `history.checkpoint()` returns `REALTIME_DISCONNECTED` during a document switch until the Vue watcher creates the new document, and when its original document is disconnected or replaced during a retry. The application owns editor disposal, checkpoint error handling, and reconnect UX.
- **User-scoped notices**: `notify(body, { users })` uses one call to the Durable Object on Cloudflare and does not send to a shared room.
- **Contributed definitions and base paths**: Other packages, such as Content live editing, can contribute definitions. Realtime adds them only when the build has a Realtime driver and leaves them out without an error otherwise. A file in `server/realtime` with the same name wins. Realtime routes follow the app base, including Nuxt `app.baseURL` (with Vite `base: "/portal/"`, `/portal/_vitehub/realtime/**`); Nitro's own `baseURL` is counted once. Generated files under `.vitehub/nitro/realtime` are inspectable build output, not application imports.
- **Notices client and Vite/bus subpaths**: `@vite-hub/realtime/client/notices` (`connectRealtimeNotices()`) receives server `notify()` notices over a plain WebSocket without Yjs; the server accepts these subscriptions only for presence rooms with `document: false` and without `requests: true`. `@vite-hub/realtime/agent` exports `agentRealtime` for the Agent `page()` Capability (apps do not import it). `@vite-hub/realtime/bus` exports `useRealtimeBus()`, `closeRealtimeBuses()`, and `RealtimeBus` types. `@vite-hub/realtime/vite` exports `hubRealtime()`, the plugin that `vitehub({ realtime })` adds; it is for `vitehub()` and library authors, and an app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).
- **Authorization, durability, and borrowed clients**: `authorize()` allows only when it returns `true`; `undefined` and `false` deny. Presence in a public definition is untrusted and must not authorize application actions. Durable rooms do not make Workspace files durable, and a borrowed Database client is never closed.
- **Inspecting the Node bus**: `inspectRealtimeBus()` from `@vite-hub/realtime/server` reports the recorded Node bus status without connection URLs or raw driver errors. When no Node bus is registered, such as in Vite dev or an explicit memory build, `driver` is `null`. A shared bus reports `connected` only after its first room subscription succeeds. Pass a driver or options to preview configuration instead of reading live state.

## Learn more

- [Realtime collaboration](https://vitehub.dev/docs/realtime)
- [Workspace](https://vitehub.dev/docs/workspace)
- [Auth](https://vitehub.dev/docs/auth)
- [Configuration options](https://vitehub.dev/docs/reference/config-options)
