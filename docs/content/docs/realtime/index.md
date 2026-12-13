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

## What you get

- [TipTap and live carets](/docs/realtime/get-started#connect-a-tiptap-editor): `useRealtimeTiptap()` syncs Yjs edits and shows named cursors for each connected person.
- [Automatic Workspace saves](/docs/realtime/configure#control-saves): rooms save to Workspace 2 seconds after typing stops, or after 10 seconds of edits.
- [Explicit room access](/docs/realtime/server-api#identity-and-authorization): set `authorize: true`, `authorize()`, or `access: 'public'`. Missing rules throw at load.
- [Presence and browser requests](/docs/realtime/presence): run presence-only rooms with `document: false` and send server requests to a browser.
- [Durable checkpoints](/docs/realtime/server-api#workspace-documents-and-history): save named versions with `history.checkpoint()`, returning `[error, checkpoint]`.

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
