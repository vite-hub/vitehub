---
title: Presence, requests, and notices
description: Share presence without an editor, ask the browser in a room, and send a notice to every browser.
navigation.title: Presence and requests
navigation.order: 8
icon: i-lucide-users
---

## Presence without an editor

`connectRealtimeRoom(definition, documentId, options?)` joins one room to share presence, such as who is on a page and where each cursor is. It does not edit the room document and needs no Vue. [Comments](/docs/comments/server-api#presence-rooms) uses it for its page rooms.

When the rooms of a definition only share presence, set `document: false`. Nothing loads or saves, and `authorize()` is asked only for `read`:

```ts [server/realtime/presence.ts]
import { defineRealtime } from 'vite-hub/realtime'

export default defineRealtime({
  authorize: true,
  document: false,
})
```

A client that sends a document update to such a room is disconnected. `save()`, `refresh()`, and `history.checkpoint()` requests get HTTP 404, and `room.refresh()` returns `{ reseeded: false }`. `editor`, `history`, and `persistence` are type errors with `document: false`.

```ts fragment
import { connectRealtimeRoom } from 'vite-hub/realtime/client'
import { commentRoom, normalizeCommentPage } from 'vite-hub/comments'

const page = normalizeCommentPage(location.pathname)
const room = connectRealtimeRoom('comments', commentRoom(page), { changes: true, params: { page } })
room.setLocal('cursor', { x: 120, y: 80 })
room.onUpdate(() => render(room.people(), room.states()))
room.onChange(change => reload(change))
```

| Member | Behavior |
| --- | --- |
| `people()` | The people in the room, this browser included. |
| `states()` | The fields that each other client set with `setLocal()`, by client id. |
| `setLocal(field, value)` | Sets one field of this browser's awareness state. `null` removes it. |
| `status()` | `connecting`, `connected`, or `disconnected`. |
| `saveStatus()` | The save status of the room document: `digest`, `savedAt`, `savedBy`, `error`, and `issues`. `savedAt` is a `Date`, or `null` before the first save. `undefined` until the room syncs. |
| `notify(change)`, `onChange(listener)` | Send and receive change hints through the workspace events room. Both need `changes: true`. |
| `onUpdate(listener)` | Runs when people, their fields, the status, or the save status change. Returns a function that removes it. |
| `destroy()` | Leaves the room. |

`saveStatus()` lets a page follow a room document without the editor, for example calling `room.onUpdate(() => showVersion(room.saveStatus()?.digest))` to show a "new version" notice after `room.refresh()`.

`identity` sets who this browser shows as. A definition with `identify` or `authorize: true` replaces it with the server's identity. When the room re-seeds, the client joins the new seed on its own.

`params` sends query parameters on presence and workspace connections, so a definition can check context such as the current page.

> [!WARNING]
> The definition must check that context against the requested document before it grants access.

### Requests to a browser

Server code can ask the one browser in a room of a presence definition, and wait for its answer. The [page bridge](/docs/agents/capabilities/page) uses it so that an Agent works the person's page. Set `requests: true` on the definition:

```ts [server/realtime/tabs.ts]
import { defineRealtime } from 'vite-hub/realtime'

export default defineRealtime({ access: 'public', document: false, requests: true })
```

The browser answers with `onRequest()`. The value it returns goes back as JSON:

```ts fragment
import { connectRealtimeRoom } from 'vite-hub/realtime/client'

const tab = crypto.randomUUID()
const room = connectRealtimeRoom('tabs', tab)
room.onRequest(body => ({ title: document.title, asked: body }))
```

Server code asks it with `useRealtime(definition).room(id).request(body, options?)`:

```ts fragment
import { useRealtime } from 'vite-hub/realtime'

const [error, answer] = await useRealtime('tabs').room(tab).request({ want: 'title' })
if (error) console.warn(error.code, error.why)
```

- One browser answers. A room with two browsers returns `REALTIME_ROOM_CROWDED`, so give each tab its own random room id.
- A room without a browser waits `wait`, `"5s"` by default, for one to join, such as after a reload. Then it returns `REALTIME_ROOM_EMPTY`.
- The browser has `timeout` to answer, `"30s"` by default. `signal` stops the request.
- An answer only counts from the browser that was asked. A browser that leaves fails its requests at once.
- On Cloudflare the request goes to the Durable Object that holds the rooms. On Node it reaches the rooms of this process. With Redis or Postgres, a browser on another instance gives `REALTIME_ROOM_ELSEWHERE`, and `capabilities.crossInstanceRequests` is `false`.
- The room id is the only key. Anyone who knows it can join the room of a public definition, so use a random id and keep it out of URLs and logs, or keep a room per person with `scope: "user"`.

#### A room per person

Add `scope: 'user'` to `defineRealtime({ access: 'public', document: false, requests: true, scope: 'user' })` to key each room by the person who joins it, so the same room id for two people is two rooms.

The person is the signed-in [Auth](/docs/auth) user of the tab. The definition reads the session when the app has Auth and does not require one: everyone without a session shares one anonymous scope. With `identify` or `authorize: true`, those decide who the person is. Server code then names the person, and asks only their room:

```ts fragment
const [error, answer] = await useRealtime('tabs').room(tab, { user: session.user.id }).request({ want: 'title' })
```

`user: null` asks the anonymous room. A request without `user` returns `REALTIME_ROOM_REFUSED`. A tab joins with the identity it has when it connects, so a tab that signs in reaches its new scope after it reconnects. The [page bridge](/docs/agents/capabilities/page) keeps its rooms this way.

[Room request errors](/docs/realtime/limits-and-errors#room-request-errors) lists every code.

### Notices to every browser

Server code can tell every browser in a room that something changed, and not wait for an answer. Use it when the server changes data that open pages show, so they load it again:

```ts fragment
import { useRealtime } from 'vite-hub/realtime'

const [error, sent] = await useRealtime('tabs').room(tab).notify({ type: 'orders' })
```

The browser reads it with `room.onNotice(() => void loadOrders())`.

- Every browser in the room gets the notice. A room without a browser drops it.
- A room of a document definition gets it too. The room document stays as it is: unlike `refresh()`, a notice does not re-seed the room, so the browsers do not join again and `authorize` does not run again. Use it for small, frequent changes, and `refresh()` when the stored document changed.
- It needs no `requests: true`, and it never throws. `sent.delivered` counts direct sends only. With Redis or Postgres it can be `0` even when browsers on another instance get the notice.
- Set `awareness: false` on a presence definition when its rooms should carry notices without sharing presence or cursors.
- On Cloudflare the notice goes to the Durable Object that holds the rooms. With Redis or Postgres it also reaches browsers on the other instances.
- A definition with `scope: "user"` needs `room(id, { user })`, as with requests. `notify(body, { users })` reaches several people at once.

A program that only listens, such as a command-line tool, joins with `connectRealtimeNotices` from `@vite-hub/realtime/client/notices`. It opens no document and shares no presence. In Node it can sign in with a header, which a browser cannot send:

```ts fragment
import { connectRealtimeNotices } from '@vite-hub/realtime/client/notices'

const room = connectRealtimeNotices('tabs', tab, { origin: 'https://app.example.com', headers: { authorization: `Bearer ${token}` } })
room.onNotice(() => void loadOrders())
```

`room.connections()` on the server counts the WebSockets open to a room now, these listeners included, while `people()` lists only those that share presence. It counts a socket only if it sent a keepalive ping or a message in the last 45 seconds, so a connection that dropped without closing stops counting. On Cloudflare it also counts the sockets that stayed open while the Durable Object hibernated. With Redis or Postgres it counts this instance only.

For a definition with `scope: "user"`, `const [error, users] = await room.connectedUsers()` lists each user ID once, even if the user has several tabs open. It includes `null` for anonymous connections and uses the same 45-second window and server limits as `connections()`. A room opened with `{ user }` returns only that scope. Shared rooms return an empty list.

`room.close()` closes the WebSockets of a room with close code 4401, such as when a person's access ends. `close({ users })` closes the room of each listed person. On a `scope: "user"` Definition, a room without a `user` and without `users` closes nothing. The client may connect again, and the definition decides again whether to let it in. With Redis or Postgres it closes the sockets of this instance only.

### From another site

A script that other sites load from your app, such as a review toolbar, joins rooms on your app with `origin`. Its definition lets those pages in with `origins` and identifies people by a ticket the script got from your app, never by cookies:

```ts fragment
// On the other site's page
const room = connectRealtimeRoom('presence', roomId, { origin: 'https://app.example.com', params: { ticket } })
```

```ts fragment
// server/realtime/presence.ts
export default defineRealtime({
  origins: ({ origin }) => allowedSites.has(origin),
  identify: ({ request }) => readTicket(new URL(request.url).searchParams.get('ticket')),
  authorize: ({ user }) => Boolean(user),
  document: false,
})
```

The app's own pages connect as before. `origins` is only asked about other origins.

A script without a bundler loads the prebuilt client, `@vite-hub/realtime/client/browser.js`. It is one ES module with Yjs inside and no imports. Serve its text from your app with `Content-Type: text/javascript` and `Access-Control-Allow-Origin: *`, because a module from another origin needs CORS. Then import it when the script needs presence:

```js
const { connectRealtimeRoom } = await import('https://app.example.com/realtime-client.js')
const room = connectRealtimeRoom('presence', roomId, { origin: 'https://app.example.com', params: { ticket } })
```

The other site's Content Security Policy must allow the script in `script-src` and `wss://` to your app in `connect-src`. The client does not use `eval`.
