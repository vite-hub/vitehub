---
title: Realtime server API
description: Document adapters, editor codecs, structured documents, identity, authorization, saves, and checkpoints. Presence, requests, and notices are on their own page.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports and generated output

| Import | Use |
| --- | --- |
| `defineRealtime` from `vite-hub/realtime` | Declare a room file in `server/realtime`. |
| `defineRealtimeEditor`, `realtimeMarkdownEditor` from `vite-hub/realtime/editor` | Declare an editor schema and Markdown codec, or use the built-in kit. |
| `RealtimeDocumentConflict` from `vite-hub/realtime` | Throw from a document adapter when `ifDigest` no longer matches. |
| `realtimeDocumentLayout`, `readRealtimeStatus` from `vite-hub/realtime/editor` | Read a room document's `body`, `fields`, and `status` root types. |
| `useRealtimeTiptap` from `vite-hub/realtime/vue` | Connect a Vue TipTap editor, fields, presence, saves, and resets. |
| `connectRealtimeRoom` from `vite-hub/realtime/client` | Join one room for [presence without an editor](/docs/realtime/presence#presence-without-an-editor), in any framework. |
| `@vite-hub/realtime/client/browser.js` | The same client as one prebuilt ES module, for a script on [another site](/docs/realtime/presence#from-another-site) that has no bundler. |
| `useRealtime` from `vite-hub/realtime` | Get a room with `useRealtime(name).room(id)`. Its `refresh()`, `request()`, `notify()`, `people()`, `connections()`, `connectedUsers()`, and `close()` return `[error, data]` ([Requests to a browser](/docs/realtime/presence#requests-to-a-browser), [Notices to every browser](/docs/realtime/presence#notices-to-every-browser)). `capabilities` tells what the room driver supports. |
| `isRealtimeAvailable` from `vite-hub/realtime/server` | Check if this build has a room driver ([Builds without Realtime](/docs/realtime/configure#builds-without-realtime)). |
| `workspaceDocument` from `vite-hub/realtime/server` | The Workspace document adapter, to wrap or combine. |
| `blobDocument` from `vite-hub/realtime/server` | A document adapter that stores each document as one Blob file ([Blob documents](#blob-documents)). |

ViteHub generates `.vitehub/nitro/realtime/registry.mjs` and
`.vitehub/nitro/realtime/handler.ts`. Read them to inspect the build, but do
not import them.

## How a room keeps state

While a room is open, its Yjs state is the source of truth. Realtime loads
the stored document once, when the room opens, and then only saves to it. It
never rebuilds a Yjs document from Markdown for clients that already have
state, because merging two separately built documents duplicates content.

When the stored document changes outside the room, Realtime re-seeds the room
from the new version and resets every client. A reset closes the connection.
The Vue composable drops its Y.Doc, reports the reset, and reconnects with an
empty one.

## Custom document adapters

`document: { workspace: 'docs' }` stores each path as a Markdown file in a
Workspace working tree. To store documents elsewhere, pass an adapter object.
Realtime calls it with plain snapshots. Your storage stays a copy synced from
the room.

This adapter stores pages in the `pages` table of the default Database:

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

export default defineDatabase({
  schema: {
    pages: sqliteTable('pages', {
      id: text('id').primaryKey(),
      title: text('title').notNull(),
      body: text('body').notNull(),
      version: text('version').notNull(),
      editedBy: text('edited_by'),
    }),
  },
})
```

```ts [server/realtime/pages.ts]
import { and, eq } from 'drizzle-orm'
import { useDatabase } from 'vite-hub/database'
import { RealtimeDocumentConflict, defineRealtime } from 'vite-hub/realtime'

export default defineRealtime({
  authorize: true,
  document: {
    kind: 'pages',
    async load({ documentId }) {
      const { db, schema } = useDatabase('default')
      const [page] = await db.select().from(schema.pages).where(eq(schema.pages.id, documentId))
      if (!page) return { body: '', digest: null }
      return { body: page.body, digest: page.version, fields: { title: page.title } }
    },
    async save({ documentId }, { body, fields }, { ifDigest, user }) {
      const { db, schema } = useDatabase('default')
      const title = String(fields?.title ?? '')
      const page = { body, title, version: crypto.randomUUID(), editedBy: user?.id ?? null }
      // `ifDigest: null` saves a page that does not exist yet.
      const saved = ifDigest === null
        ? await db.insert(schema.pages).values({ id: documentId, ...page }).onConflictDoNothing().returning()
        : await db.update(schema.pages).set(page).where(and(eq(schema.pages.id, documentId), eq(schema.pages.version, ifDigest))).returning()
      if (!saved.length) throw new RealtimeDocumentConflict()
      return { digest: page.version, issues: title ? [] : [{ field: 'title', message: 'Add a title', path: [] }] }
    },
  },
})
```

| Member | Contract |
| --- | --- |
| `load(context)` | Returns `{ body, fields?, digest }`. `digest: null` means the document does not exist yet. Called when a room opens and on `refresh()`. |
| `save(context, { body, fields }, options)` | Stores the snapshot only if the stored digest equals `options.ifDigest`. Else throws `RealtimeDocumentConflict` (a Workspace conflict also counts). Returns `{ digest, issues?, stored? }`. |
| `stored` | The stored form when the adapter normalized the snapshot. Realtime merges the difference into the room as a structural diff, with no reset, and keeps concurrent edits. Omit `fields` to leave live fields as they are. An interrupted shared save can reset the room; see below. |
| `issues` | Validation problems that did not block the save. They show in the room `status` map. |
| `checkpoint(context, { digest, message, user })` | Optional. Records a history entry that must contain `digest`. Enables `history.checkpoint()`. Without it, `history.checkpoint` fails with `REALTIME_CHECKPOINT_UNSUPPORTED` when the server loads the definition. |
| `hold(context, { users })` | Optional. Called while a writable room has clients: when one joins or leaves, and every 60 seconds. `users` are the identified people connected now. Use it to hold a lease. A thrown error shows in the room `status` until a later call works. |
| `release(context)` | Optional. Called once after the last writer left a room that `hold()` kept, after the room saved. |
| `kind` | Optional label for `vitehub inspect`. |

`context` is `{ authority, definition, documentId }`. `authority` is `memory`,
`cloudflare`, `postgres`, or `redis`, so an adapter can refuse a temporary store
behind a durable or shared room. With `postgres` or `redis`, several instances
call `save()` for one room, one at a time, and `ifDigest` is the digest of the
last save of any instance. `options` is `{ ifDigest, reason, user, editors }`:

- `reason` is `idle`, `leave`, or `request`.
- `user` is the latest identified editor.
- `editors` lists every identified user who changed the room since the last
  save.

Adapters run where the driver holds the room. On Cloudflare that is the Durable
Object, so bindings come from its environment.

### Interrupted normalizing saves

On Postgres and Redis, the adapter save and the shared room-record write are
separate operations. If the record write fails, the saving instance keeps the
exact stored Yjs state and digest and retries that record before its next save.
It does not use body equality to recognize its own completed save.
An existing room on another instance retries for at least ten seconds before
treating an unmatched pending save as an outside write.

If that instance stops, or another instance recovers the pending record before
the saver retries, only the submitted snapshot and the loaded document remain.
A normalized body or changed fields cannot be distinguished from an outside
write. Realtime then re-seeds with `source-changed`, rather than guessing and
overwriting an outside change. The Vue reset event includes the old Y.Doc as
`previous`; copy its contents in an `onReset` listener to recover edits made
after the interrupted save. The composable destroys that Y.Doc after the
listeners return. A pending save whose submitted body and fields match the
loaded document recovers without a reset.

### Blob documents

`blobDocument(store, { prefix, contentType })` stores each document's body as
one Blob file at `prefix + documentId`. To keep the drafts private, use a store
that `blob.serve` does not serve, or serve it with `authorize: true`. On Vercel
Blob, such a store also writes private objects. The digest
is the SHA-256 of the body. `contentType` defaults to `text/markdown; charset=utf-8`. A `%` in
the document id stays a literal `%` in the Blob pathname, so `a%2Fb.md` and
`a/b.md` are two files.

```ts [server/realtime/drafts.ts]
import { blob } from 'vite-hub/blob'
import { defineRealtime } from 'vite-hub/realtime'
import { blobDocument } from 'vite-hub/realtime/server'

export default defineRealtime({
  authorize: true,
  document: blobDocument(blob, { prefix: 'drafts/' }),
})
```

`save()` reads the stored file first. It throws `RealtimeDocumentConflict`
when the file changed, was created, or was deleted after the room loaded it.
It then writes with the Blob `ifMatch` condition, so an outside write between
that read and the save's write also throws `RealtimeDocumentConflict`, and the
outside write stays. The store must support conditional writes: see
[Write only if unchanged](/docs/blob/server-api#write-only-if-unchanged).

After you change the file outside the room, call `useRealtime(name).room(id).refresh()`
so the room loads it.

## Editor codecs

The editor codec owns the schema and the Markdown conversion. The server
builds the ProseMirror schema from `extensions()` and calls the codec. It never
creates an editor view, so a codec must not depend on the DOM. All functions
can be async.

```ts [shared/editor.ts] fragment
import { defineRealtimeEditor } from 'vite-hub/realtime/editor'

export const pagesEditor = defineRealtimeEditor({
  extensions: () => [/* the same TipTap extensions the browser uses */],
  async fromMarkdown(markdown) { return await parseToProseMirrorJSON(markdown) },
  async toMarkdown(document) { return await serializeProseMirrorJSON(document) },
})
```

Use it in the definition with `editor: pagesEditor` and in the browser with
`useRealtimeTiptap('pages', id, { editor: pagesEditor })`. Both sides must
use the same extensions. When documents of one definition use different
schemas, `editor` can be a function of the document context, such as
`({ documentId }) => editorFor(documentId)`. The function can be async, so it
can load the editor packages when the first room opens. Content uses this for
one codec per collection ([Edit Content together](/docs/content/editing-together#live-editing)).
Without `editor`, Realtime uses `realtimeMarkdownEditor`: StarterKit, images,
tables, and raw YAML frontmatter as an atom node, parsed by `@tiptap/markdown`.

A lossless codec gives `toMarkdown(fromMarkdown(x)) === x` for your users'
documents. Realtime converts only at seed and save time, so a lossy codec
changes stored formatting on the first save, not on every keystroke.

### Change the schema safely

TipTap deletes the nodes that its schema does not know from the shared Yjs
document, for every client and the server. Give `defineRealtimeEditor()` a `version` string (such as `version: '2'`), and
change it when a new `extensions()` or codec cannot read the Yjs state of the
previous one, such as when you remove or rename a node type:

- A Durable Object room restores its Yjs state only when the stored digest and
  the version both match. Otherwise it seeds from the stored Markdown with a
  new epoch, as after an outside write. Unsaved Yjs edits of the old version
  are lost, so the first version you set also re-seeds each persisted room once.
- `useRealtimeTiptap('pages', id, { editor: pagesEditor })` sends the version
  with the connection. A connection with another version, or without one, is
  read-only with `readOnlyReason` `version`. The server drops its document
  updates and keeps it open for live updates. Ask the user to reload to edit.

### Guard documents the codec cannot keep

Most codecs normalize some Markdown and lose some. For example, a codec can
drop an undeclared `::callout` wrapper or unwrap raw HTML. A room saves on its
own, so the first save after any edit rewrites the stored document. Add
`verify()` to tell Realtime what the codec does with a stored document:

```ts [shared/editor.ts] fragment
export const pagesEditor = defineRealtimeEditor({
  extensions: () => [/* ... */],
  fromMarkdown,
  toMarkdown,
  async verify(markdown, { fields }) {
    const lost = await findUnsupportedConstructs(markdown)
    if (lost.length) return { writable: false, issues: lost.map(name => ({ message: `Unsupported: ${name}` })) }
    return { writable: true, canonical: await toMarkdown(await fromMarkdown(markdown)) }
  },
})
```

| Result | Effect |
| --- | --- |
| `writable: false` | The whole room opens read-only, body and fields. `status.error` explains why, and `status.issues` holds the `issues`. The room never saves. `save()` and `history.checkpoint()` answer `409` with `REALTIME_READ_ONLY`. A client update closes the connection with `4403`. |
| `canonical` | The body the codec writes for the unchanged document. A save with this body and unchanged fields writes nothing, so editing back to the start does not rewrite `* item` as `- item`. |
| `issues` | Shown in `status.issues` until the first save. |

Realtime calls `verify(body, { fields })` each time it seeds a room from the
stored document: when the room opens and after a re-seed. After you fix the
stored document, `refresh()` re-seeds the room, so it can become writable.

On a save, Realtime calls `toMarkdown(document, previous)` with the stored body
as `previous`. A codec that writes the unchanged blocks as `previous` has them
changes only the edited lines, and a save that gives back the stored body
writes nothing. Comark UI's editor codec does this.

Realtime also guards every save, with or without `verify()`:

- It builds the ProseMirror document from the room with the schema of
  `extensions()` and checks it. If the room holds a node or content that the
  schema does not allow, it does not save. The room stays dirty, `status.error`
  explains why, and `save()` answers `422` with `REALTIME_INVALID_DOCUMENT`.
- It parses the Markdown it is about to save. If `fromMarkdown(toMarkdown(doc))`
  differs from the room body, it saves anyway and adds an entry to
  `status.issues`.
- If the stored body ends with a newline and the codec output does not,
  Realtime adds it back.

## Structured documents

Every room document has three root types, named in `realtimeDocumentLayout`:

| Root | Type | Written by |
| --- | --- | --- |
| `body` | `Y.XmlFragment` | Clients, through TipTap Collaboration. |
| `fields` | `Y.Map` with one JSON value per field | Clients. For two writes to the same field at once, the last write wins. Different fields never conflict. |
| `status` | `Y.Map`: `digest`, `error`, `issues`, `savedAt`, `savedBy` | The server only. `error` also holds the read-only reason from `verify()`. |

```ts
import { useRealtimeTiptap } from 'vite-hub/realtime/vue'

const realtime = useRealtimeTiptap('pages', 'about')

realtime.fields.value?.set('title', 'About us')
realtime.saveStatus.value // { digest, error, issues, savedAt, savedBy }
realtime.readOnly.value // true when the server rejects edits from this connection
realtime.readOnlyReason.value // 'access', 'document', 'version', or null
```

`readOnlyReason` is `access` when `authorize` denied write, `document`
when `verify()` returned `writable: false`, and `version` when the browser runs
another editor `version` than the server. Pass `editable: !readOnly` to the
editor, show `saveStatus.error` for the `document` reason, and ask the user to
reload for the `version` reason.

`status` lives in the Yjs document, so it arrives in order with its content,
survives a Durable Object restart, and plain Yjs can read it.
The server checks each client update against a copy of the room, and closes
the connection with `4403` when an update changes `status`. Write whole values
to a field. Nested objects in a field are replaced, not merged.

## Identity and authorization

```ts [server/realtime/pages.ts] fragment
export default defineRealtime({
  identify: async ({ event }) => {
    const session = await getConsoleSession(event)
    return session && { id: session.user.id, name: session.user.name, image: session.user.image }
  },
  authorize: ({ user, documentId, mode }) => user !== null && (mode === 'read' || canEdit(user, documentId)),
  document: pagesDocument,
})
```

Each definition must say who can use its rooms. Set `authorize: true` or `authorize()`. Set `access: 'public'` only for rooms that each person can read and write. A definition without one of them fails with [`REALTIME_MISSING_ACCESS`](/docs/realtime/limits-and-errors#realtime_missing_access) when the first request loads it.

| Option | Behaviour |
| --- | --- |
| `access: 'public'` | Lets each person who can reach the app read and write each room, without a user. You cannot use it with `authorize`. |
| `identify({ request, event, definition })` | Finds the user for each WebSocket and HTTP request. Return `null` for anonymous. Replaces the ViteHub Auth session. |
| `origins({ origin, request, event, definition })` | Lets a page on another origin connect, such as a script that sites load from your app. Return `true` to accept `origin`. Other origins get 403 unless the definition uses the Auth trusted-origin policy described below. Behind a TLS-terminating proxy, the app origin uses the first `X-Forwarded-Proto` and `X-Forwarded-Host` values. A cross-site handshake carries cookies too, so `identify` and `authorize` must then trust only what the page sends, such as a ticket in `params`. With `authorize: true` and no `identify`, `origins` is an error: use the Auth trusted-origin policy instead. See [From another site](/docs/realtime/presence#from-another-site). |
| `room({ request, event, documentId, definition })` | Picks the room that a request for `documentId` joins. Defaults to `documentId`. Use it to keep rooms apart by something only the server knows, such as the tenant of the request. Return a safe Workspace path. `authorize` and the adapter get the returned room, and server calls such as `useRealtime(name).room(id)` name that room. Throw an `HTTPError` to refuse the request. |
| `authorize: true` | Requires an identified user (else 401). Without `identify`, the user is the ViteHub Auth session, and the Auth trusted-origin policy applies. |
| `authorize({ request, event, user, documentId, mode })` | Called with `mode: 'read'` on every request, and `mode: 'write'` on connections, saves, and checkpoints. Return `true` to allow. Any other result denies, `undefined` too. It runs for signed-out callers too, with `user: null`: return `false` for them when the rooms need sign-in. A denied read answers 401 without a user, else 403. Without `identify`, Realtime reads the ViteHub Auth session for a request from the app origin, or from an Auth-trusted origin when there is no `origins` hook. A request from another origin accepted by `origins`, or a request without an `Origin` header, gets `user: null`. `user` has every field of the Auth session user, the same fields as the `user` of `requireAuth(event)`, such as `role` from the `admin()` plugin: `authorize: ({ user, mode }) => mode === 'read' \|\| user?.role?.split(',').includes('owner') === true`. With `identify`, the callback gets its result unchanged and types it as `RealtimeUser`. Narrow extra fields before you use them. Presence, room holds, and checkpoints get only `id`, `name`, `email`, and `image`. A connection denied write is read-only: the server closes it with `4403` if it sends a change. `documentId` is `null` for the Workspace event channel. |

`event` is the H3 event of the WebSocket upgrade or HTTP request (`RealtimeRequestEvent`, an `H3Event`), so you can pass it to your own helpers that take an `H3Event`. Read the request and its cookies from `event['~standard'].req`, the platform bindings from `event['~standard'].runtime`, and the H3 event context from `event.context`. See [Standard Context](/docs/reference/context#standard-context).

An identified user replaces the client's `user` presence field, so nobody can
fake names and avatars. Without an identity, the client sets its own presence.

In the browser, pass `identity` to `useRealtimeTiptap` when presence comes
from a session other than ViteHub Auth. Server identity still wins.

## Carets

`realtime.extensions` includes other people's carets and selections, in each
person's presence color. They use TipTap's CollaborationCaret classes:
`collaboration-carets__caret`, `collaboration-carets__label`, and
`ProseMirror-yjs-selection`. TipTap ships no styles for them. `@vite-hub/ui`
styles them in `styles.css`.

Do not add `@tiptap/extension-collaboration-caret` next to Realtime. It has its
own copy of y-tiptap, so it cannot find Realtime's sync plugin and draws
nothing. To change the markup, pass `render` and `selectionRender` in `carets`,
with the same arguments as in TipTap's CollaborationCaret. `render` builds the
caret element. `selectionRender` returns a selection's decoration attributes.
Options you leave out keep the default.

```ts fragment
const realtime = useRealtimeTiptap('docs', 'guides/welcome.md', {
  carets: {
    render: (user) => {
      const caret = document.createElement('span')
      caret.className = 'caret'
      caret.style.borderColor = user.color
      caret.title = user.name
      return caret
    },
  },
})
const editor = useEditor({ extensions: realtime.extensions.value })
```

`realtime.extensions` binds the carets to the current document. It is empty
during SSR and while the document id is empty. It changes with the document,
so create the editor again for each document. Pass `carets: false` to leave
carets out.

## Editor sync state

To know which transactions come from the shared document, import
`ySyncPluginKey` from `vite-hub/realtime/vue`. The key from
`@tiptap/y-tiptap` belongs to another copy, so it always returns `undefined`
in these editors.

```ts fragment
import { ySyncPluginKey } from 'vite-hub/realtime/vue'

editor.on('update', ({ transaction }) => {
  const change = transaction.getMeta(ySyncPluginKey)
  if (change?.isChangeOrigin && !change.isUndoRedoOperation) return
  markAsEdited()
})
```

`isChangeOrigin` is also `true` when this person undoes or redoes a change.
`isUndoRedoOperation` tells those apart.

`ySyncPluginKey.getState(editor.state)` returns the `doc`, `type`, and
`binding.mapping` that the position functions of `@tiptap/y-tiptap` need. Use
them to keep a place in the text while other people type.

## Saves, refresh, and resets

| Client call | Endpoint | Result |
| --- | --- | --- |
| Idle save | none | 2 s after the last edit, at most 10 s, and when the last client leaves ([Configure](/docs/realtime/configure#control-saves)). |
| `realtime.save()` | `POST …?document=save` | Saves now, including every edit this client sent. Returns `[error, saved]`, where `saved` is `{ digest, document, issues, savedAt, savedBy, error }`. `savedAt` is a `Date`, or `null`. The Y.Map `status` and the HTTP response keep it as an ISO string. |
| `realtime.refresh()` | `POST …?document=refresh` | Reloads the stored digest. If it changed, re-seeds the room and resets clients. Returns `[error, { digest, reseeded }]`. |
| `realtime.history.checkpoint()` | `POST …?history=checkpoint` | Saves, then records a history entry through the adapter, in one room operation. Returns `[error, checkpoint]`: the save plus `snapshot`. |

Each call returns `[error, data]` (for example, `const [error, saved] = await realtime.save()`) and does not throw. `error.code` is a `RealtimeRequestErrorCode` ([Realtime limits and errors](/docs/realtime/limits-and-errors)).

Save and checkpoint requests send the client's Yjs state. The server answers
`409` with `REALTIME_SYNC_PENDING` until it has that state, and the composable
retries 20 times before it returns that code. If a save or checkpoint finds the
stored document changed, the server answers `409` and the call returns
`REALTIME_SOURCE_CHANGED`, even if the room resets before the reply. Use
`onReset()` to tell when the editor's document is replaced.

When server code changes a stored document, for example in a route that an
Agent calls, call `useRealtime(definition).room(documentId).refresh()` after the
write. The open room re-seeds and resets its clients at once, so people see
the change without a browser `refresh()`:

```ts [server/api/pages/[id].put.ts] fragment
import { useRealtime } from 'vite-hub/realtime'

await db.pages.update(id, { body })
const [error, refreshed] = await useRealtime('pages').room(id).refresh()
```

`refreshed.reseeded` is `true` when a room re-seeded. It never throws. A room with
unsaved edits finds the change at its next save. A room that is not open loads
the new copy when it opens. On Cloudflare it reaches rooms through the Worker's
`$DurableObject` binding.
Content calls it after every save from outside a live room.

Listen for resets to tell people what happened and recover unsaved text:

```ts fragment
realtime.onReset(({ reason, previous }) => {
  // reason: 'source-changed' (someone saved outside the room) or 'stale' (the room was re-seeded while offline)
  // previous: the Y.Doc this client held, destroyed after listeners return
})
```

After a reset, `realtime.document` and `realtime.extensions` point to a new
document. Create the editor again when `document` changes, as for a document
switch.

## Workspace documents and history

`document.workspace` accepts a Workspace name or a Workspace definition.

- **A name**, such as `document: { workspace: 'docs' }`, uses the Workspace of `server/workspaces/docs.ts`. Several Realtime definitions can use one Workspace, and so can an Agent.
- **A definition**, written as an object in the Realtime definition, creates a Workspace with the name of the Realtime definition. It accepts the options of `defineWorkspace()`, and `useWorkspace()` opens it by that name.

```ts [server/realtime/notes.ts]
import { defineRealtime } from 'vite-hub/realtime'

export default defineRealtime({
  authorize: true,
  document: {
    workspace: {
      rules: { '/**': { write: true, mediaType: 'text/markdown' } },
    },
  },
})
```

This definition creates the `notes` Workspace, and `vitehub()` turns Workspace on for it. Write the object in the file: the build reads the file without running it, so it does not find a Workspace that comes from a variable or a function call. A `server/workspaces/notes.ts` file next to this definition fails the build with `WORKSPACE_B0003`, because each Workspace name has one definition. Restart the dev server after you add or remove an inline Workspace.

With `document: { workspace }`, saves write the Markdown file to the Workspace
working tree with `ifDigest`, and keep its media type and metadata. Workspace
hooks can normalize the file. Realtime merges the stored form back into the
room. Saves need a Workspace Store with conditional writes. A Cloudflare room
also needs a durable Workspace Store.

`history.checkpoint()` commits the working tree to Workspace history with the
Store's author by default. Set `document.checkpointAuthor(user)` to look up a
name and email approved for Git history, such as a GitHub `noreply` identity.
The callback receives the identified requester, not the last editor. Anonymous
requests and callbacks that return `undefined` keep the Store's author.
Realtime does not use the sign-in email as a Git author automatically. On
GitHub, custom authors produce unsigned commits. Leave this option unset for
branches that require signed commits.

The commit includes every staged path, also other documents saved by their rooms.
If Workspace history moved, Realtime rebases onto the remote head and retries.
A path changed both locally and remotely takes the remote version and re-seeds
the room.

Turning the composable off destroys its document provider, disconnects
Workspace events, clears queued notifications, and makes requests return
`REALTIME_DISABLED`. Turning it on reconnects both providers for the current
document.
