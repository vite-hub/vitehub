---
title: Realtime collaboration
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Let several people edit a TipTap document together in real time and save changes to a file.
navigation.order: 1
icon: i-lucide-radio
---

::product-hero{install="vitehub add realtime" headline="Edit one document together with live cursors." tagline="Define rooms in `server/realtime/` with `vite-hub/realtime` and connect TipTap with `useRealtimeTiptap()` from `vite-hub/realtime/vue`."}
  :landing-demo{name="realtime"}
::

## How it works

::how-it-works
### [Join a document](/docs/realtime/get-started#connect-a-tiptap-editor)

Every browser that opens `welcome.md` joins the same room.

```ts [src/App.vue] {1} fragment
const realtime = useRealtimeTiptap('docs', 'welcome.md')
const { people, history } = realtime
const editor = useEditor({
  extensions: realtime.extensions.value,
})
```

| Ben | Ada sees |
| --- | --- |
| Opens the page | `Ben` in `people` |
| Types `Ask in #help.` | The line in the editor, at once |

### [Save to a Workspace](/docs/realtime/configure#control-saves)

The room saves the Markdown file. The browser sends no save request.

```ts [server/realtime/docs.ts] {3} fragment
export default defineRealtime({
  authorize: true,
  document: { workspace: 'docs' },
})
```

| When | `welcome.md` in `docs` |
| --- | --- |
| Typing stops | Saves after 2 seconds |
| Typing goes on | Saves at most every 10 seconds |
| The last tab closes | Saves at once |
| A save fails | Keeps the edits and tries again |

### [Check who joins](/docs/realtime/server-api#identity-and-authorization)

The server sets the name from the session, so nobody can fake one.

```ts [server/realtime/docs.ts] {2} fragment
export default defineRealtime({
  authorize: true,
  document: { workspace: 'docs' },
})
```

| Who connects | Result |
| --- | --- |
| Ada, signed in | Reads and edits |
| A guest, not signed in | `401` |
::

## Use it when

| You need | Use |
| --- | --- |
| Live multi-user documents, Yjs edits, and presence | Realtime |
| Offline-first local SQLite rows synced to a server | [Sync](/docs/sync) |
| Two-way chat platforms and inbound webhooks | [Channels](/docs/channels) |

## Hosts

::support-matrix{rows="realtime"}
::

[Compare Realtime host capabilities](/docs/realtime/hosts).

## Limits

- One WebSocket message is at most 1 MiB. Document state and awareness state are each at most 8 MiB per room.
- One peer owns at most 1,024 awareness clients, and one process keeps at most 128 active rooms.
- Redis save locks time out after 30 seconds. Netlify and Deno are unsupported, and Vercel rejects in-memory rooms.

See [Limits and errors](/docs/realtime/limits-and-errors).

## Next

- [Connect a TipTap room](/docs/realtime/get-started)
- [Configure saves and drivers](/docs/realtime/configure)
- [Read the server API](/docs/realtime/server-api)

::agent-only
Use Realtime for collaborative state that changes while clients are connected. Turn Realtime on with `vitehub add realtime`. Realtime keeps the driver, document format, and durable checkpoints explicit.

On Cloudflare, rooms use Durable Objects. On Node and Vercel, `auto` shares rooms through Redis (`REDIS_URL` or a Redis `KV_URL`) or Postgres (`REALTIME_POSTGRES_URL` or a Default Database that uses postgres.js). Without a bus, Node keeps rooms in one process and Vercel reports an error. Vercel rejects `memory` in production. Netlify and Deno do not support Realtime.

Rooms save through a document adapter: `document: { workspace }` writes Markdown files, or pass `{ load, save }` for your own storage and throw `RealtimeDocumentConflict` on a stale `ifDigest`. A presence-only definition sets `document: false` and clients join with `connectRealtimeRoom()`. The Yjs state is the source of truth while a room is open; an external write re-seeds the room and resets clients. Use `editor` for a custom schema and async Markdown codec, `fields` for structured values, `identify()` and `authorize()` for identity and access. Inspect definitions with `vitehub inspect definitions`.

Realtime is the collaboration layer for the supported document and editor models. It does not replace Auth, Workspace persistence, or a general WebSocket server.

Prove two clients joining, a concurrent edit, an idle save, reconnect, and a reset after an external write. Inspect the generated registry and handler for hosted output.
::
