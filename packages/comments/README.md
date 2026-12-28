# @vite-hub/comments

`@vite-hub/comments` lets a team comment on a live ViteHub site, Figma style. People pin comments to any element of any page, reply, mention each other, and resolve threads. Everyone on the same page sees the pins, the people, and their cursors live. Where an element renders a Content field, the same person can edit its text in place, and the edit saves a Content draft.

## Turn it on

```bash
pnpm add @vite-hub/comments
```

```ts
// vite.config.ts
import { defineConfig } from "vite"
import comments from "@vite-hub/comments/vite"

export default defineConfig({ plugins: [comments()] })
```

There is nothing else to set up. `comments()` adds Nitro as the server unless the app has it, serves the Comments API, and keeps threads in `.vitehub/data/comments.sqlite`, a file that it opens with Node's built-in `node:sqlite` and creates the tables in. On the dev server, anyone may comment as a guest. Open any page with `?vitehub`.

A production build connects to `DATABASE_URL`, `TURSO_DATABASE_URL`, or a Cloudflare D1 binding `DB`, whichever the server has. Or point it somewhere: `comments({ database: "d1:COMMENTS" })`, `"env:COMMENTS_DATABASE_URL"`, or `"file:./data/comments.sqlite"` on Node. Comments creates its tables there on first use, and moves the tables of an earlier version before its first query, so there is no migration to run.

### Sign in with GitHub

Create a GitHub App, install it on the repository, and list `https://<site>/_vitehub/comments/auth/callback/github` as its callback URL. Then set `VITEHUB_GITHUB_CLIENT_ID`, `VITEHUB_GITHUB_CLIENT_SECRET`, and `VITEHUB_SECRET` on the server. People who can push to the repository may comment. The session is an encrypted cookie, so the server stores no users.

### In a ViteHub app

[`vite-hub`](https://www.npmjs.com/package/vite-hub) wires the package for you, with any ViteHub Database, presence over Realtime, Content edits in place, the Console, and MCP tools.

For a team, use `vitehub({ console: true, comments: true })`. Link the app and open the site from the Console. In **Members**, choose **Off**, **Read**, or **Full** for Comments per app. The MCP tools `invite_member` and `update_member` take the same limits in `projectSections`. No app user list is needed.

Add `server/comments.ts` to set app rules or hooks. Without the file, `vitehub({ comments: true })` turns Comments on with `defineComments()`, and so does an object such as `{ database: "team" }`. The Console does not turn it on. `comments: false` turns it off. Docs sites of `@vite-hub/docs` on `vite-hub/nuxt` set it by default; `docs: { comments: false }` turns it off.

```ts [server/comments.ts]
import { defineComments } from "vite-hub/comments"

export const comments = defineComments()
```

ViteHub then adds the `vitehub_comment_threads`, `vitehub_comment_messages`, `vitehub_comment_counters`, and `vitehub_comment_forge` tables to the default Database (or the only one, or `defineComments({ database: "name" })`; without a Database Definition, the implicit `default` Database of `@vite-hub/database`), serves `/_vitehub/comments/**`, and adds a Comments section to the Console. Apply the tables with `vitehub database generate` and `vitehub database migrate`. A production build fails with `DATABASE_CONTRIBUTED_TABLES_NOT_GENERATED` while the migrations lack a Comments table or column, such as one that a new version of Comments added.

Comments is a ViteHub page tool. Open any page with `?vitehub` or `?vitehub=comments` to inject the page tools loader. The loader calls `GET /_vitehub/page/tools` (allowing Comments when `authorize` permits `read` or offering GitHub sign-in/account switching), sets the `vitehub-tools` hint cookie, renders the bottom pill, and imports the overlay (`<vitehub-comments>`). Clicking **×** collapses the tools to a small hexagon button that reopens them. The cookie is only a hint; every Comments route re-runs `authorize`. Requests without the hint receive a small inline bootstrap so static prerendered pages still load tools when hinted. Opening the Console calls the same session route, without requiring the Console for the loader itself.

Single-page apps whose `index.html` Vite serves or builds receive a short inline check that loads the tools when the query or cookie is present, working even on static hosting. All paths (`/_vitehub/page/tools`, `/_vitehub/page/assets/loader.js`, `/_vitehub/comments/**`, and Realtime presence) honor Vite `base` or Nuxt `app.baseURL` automatically.

By default, a custom `identify` replaces the site cookie and Auth session. Set `siteAccess: "members"` to keep your app login and add the signed member’s page permissions. The app user stays the author. A member without an app login writes as `site-access:<id>`. Guests add no permissions, and your own subjects keep their app rules.

For a signed Console operation, `identify({ event, consoleUser })` receives the Console caller. Match accounts by email only when both accounts have a verified email.

`authorize` gets `console: true` for admitted Console operations and for a signed team member with a role for the requested page action. A guest never gets this flag from a site cookie. To include guests, check `commentsRoleAllows(user, action)`. This policy lets Console members and the app’s editors comment.

```ts fragment
// Console callers, and the app's editors on the page.
authorize: ({ console, user }) => console === true || user?.role === "editor",
```

By default the overlay comments on the page itself, `{ kind: "page", id: "/pricing" }`. `page` maps a page to a subject of your own. The server decides: the overlay reads the subject from the session route, and a thread that the overlay starts must be on that subject. `authorize` still runs on it. A `page` given to the API, as the `?page=` query of a route such as `GET /threads?page=/pricing` or in the body of `POST /threads`, means that same subject.

```ts fragment
import { defineCommentSubject, defineComments } from "vite-hub/comments"

export const comments = defineComments({
  subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
  page: async ({ url }) => {
    const id = url.pathname.match(/^\/d\/([^/]+)/)?.[1]
    return id ? { kind: "drop", id, revision: await latestRevision(id) } : undefined
  },
})
```

`url` has the origin and the normalized path, without query and hash. Return `undefined` or `null` for the page itself. With `revision`, new threads from the overlay start on the version that the person saw: the overlay sends the `revision` that `/session` gave for the page, and the server keeps it when it is not newer than the one `page` gives now. A missing or newer revision becomes the one from `page`.

Console `comments:read` access allows reading threads and joining presence. Writes also require full `comments` access and the Comments policy.

With the pill open, press `C` and click the page to start a thread, or press `B` to draw on the page with a marker, a pen, arrows, or text labels and comment with a picture of it. Press `E` to edit text that `contentField()` marks:

```vue
<script setup lang="ts">
import { contentField } from "vite-hub/content/client"
</script>

<template>
  <h1 v-bind="contentField('about', 'hero.title')">{{ page.hero.title }}</h1>
  <span v-bind="contentField('customers', customer.id, 'name')">{{ customer.name }}</span>
</template>
```

An edit reads the draft, changes one string field, and saves the document with `ifDigest`. It needs `content.can({ action: "write" })`. Publishing stays in the Content publish flow.

### Add Hosted Comments

Register your site in the Console with **Hosted Comments only**, then copy the script into your page HTML. For a connected app, copy it from **Settings** > **Connection** > **Hosted Comments**, and set `comments: { overlay: false }`. This turns off the app's overlay but keeps its Comments API. When the app's Comments start, Hosted Comments stay off or stop after you send or discard any draft. The browser console shows `COMMENTS_HOSTED_CONFLICT`. The hosted overlay draws in `<vitehub-hosted-comments>`, so it never takes the element of the app's overlay. The Console signs reviewers in and stores their page threads. Send shows a comment at once and sends it in the background, with one outbox for each project. Confirming an unlink permanently deletes that project's hosted threads and replies.

## Server API

Every method returns `[error, data]`.

```ts fragment
import { comments } from "~/server/comments"

const [error, threads] = await comments.list({ page: "/pricing", status: "open" })
// threads[0].messages[0].body, threads[0].subject: { kind: "page", id: "/pricing" }
const author = { id: user.id, name: user.name }
const actor = { id: "codex", name: "Codex", model: "example-model" }
const session = { harness: "T3 Code", thread: "t3-thread://v2/env/thread" }
await comments.reply(threadId, { body: "Fixed in the draft", author, actor, session })
await comments.resolve(threadId, { by: author, actor, session })
```

Use the signed-in account as the author. Pass the executing agent and its current session on each write. Comments displays `Codex (Ada)`. A human writing directly omits `actor` and `session`.

Use `defineComments({ onAction })` to save [whoacted](https://github.com/words-with-agents/whoacted) events on your server. Each event identifies the thread, the affected thread or message in `subject`, the writer and the time. For a new thread, `messageId` identifies its first message while `subject` stays the thread id. Operations supply the caller. In trusted server code, pass `{ by, actor, session }` as the last argument to `edit`, `reopen`, `removeMessage`, `remove` and `removeScope`. Calls without a known writer skip the hook. The hook runs after the change commits and its errors are logged.

Keep `session.thread` private to the signed-in writer. It goes to the hook only. The optional `actor.url` is visible to every thread reader and should only contain a shareable URL.

For a bounded read, use `listCommentThreads(comments, query, max)` from `@vite-hub/comments/server`. The result holds `threads` and `more`. Check `more` before treating the list as complete. For several changes, `resolveCommentThreads(items, { get, resolve })` reads each number once and skips stale timestamps. Supply a scoped `get(n)` and pass the second argument of `resolve(thread, ifUpdatedAt)` to the write. Return false if the thread changed or disappeared. The result lists the threads you resolved and the numbers that changed.

To close only the thread you reviewed, call `comments.resolve(thread.id, { by, ifUpdatedAt: thread.updatedAt })`. If a reply, edit, deletion of a reply, or status change wins the race, the call returns `COMMENTS_THREAD_CHANGED` and leaves the thread alone. Read it again before you retry. If the thread itself was deleted, the call returns `COMMENTS_NOT_FOUND`. Omit `ifUpdatedAt` to resolve unconditionally.

## Post to the pull request

On a preview, `forge: { provider: "github" }` posts each thread to the pull request that the build previews: one summary comment that lists every thread, then one comment per comment, with the page, the element, the components, and the browser. Resolving a thread hides its comment. It posts with the GitHub App of `VITEHUB_GITHUB_APP_ID` and `VITEHUB_GITHUB_PRIVATE_KEY`, or as each person: people who signed in with GitHub post as themselves, and `token(author)` returns the token for any other sign-in. Each thread's `forge` field says whether it posted.

## Failures in logs

A failure in `onComment`, `onMention`, or the pull request sync never fails the comment. With the evlog Nitro module registered, Comments logs it with `comments: { hook, step?, thread, code }`: a failed `onComment` on the wide event of the request, the others as their own evlog events. `onComment` runs before the answer; give slow work to its `waitUntil(promise)`, which keeps the promise running after the answer, and a rejection is logged as its own event with `hook: "onComment"`. Without evlog, they go to the console. See [Limits and errors](https://vitehub.dev/docs/comments/limits-and-errors#see-hook-and-sync-failures-in-logs).

## Hand comments to an agent

Choose **Copy prompt** on an open thread, then paste the text into your coding agent. To copy all open threads on the page, use **More** (⋯) → **Copy prompt** or the **Copy prompt** button in **All comments**. The prompt identifies the page and the selected threads. <kbd>Shift</kbd> <kbd>C</kbd> hides or shows the pins.

With the default Comments access policy, a Console member's prompt gives the Console host, team, app and thread IDs. Agents can fetch current feedback with `comments.get`. Only members with resolve access get a request to close threads after the fix goes live. For guests and apps with a custom `authorize` policy, the prompt includes the feedback itself. Both forms include available file links because `comments.get` returns attachment keys, not files.

## Deployment and security boundaries

- Threads live only in the Database. Presence rooms hold no document, and connections are read-only. The server binds each person's presence to the user that `identify` or the Auth session resolves.
- Pins anchor to the Content field first, then a CSS path checked against the element text, then the text alone, then the page point. A pin whose element is gone shows dashed.
- After a thread changes, the server sends a Realtime notice to tabs displaying its subject, including different pages that show the same subject. Each tab reads the threads again through the Comments API. Cursors and presence stay on the current page. Pages without Realtime read the threads again on focus and every 30 seconds.
- Without a Realtime driver, such as on Vercel, comments work without presence or cursors.
- Write routes compare `Origin` with the request origin, and honour `X-Forwarded-Proto` and `X-Forwarded-Host` from a proxy that ends TLS.
- Page context stores only the URL origin and pathname, validated against the request origin and thread page. Query parameters, URL credentials, and fragments are discarded. Nuxt component files come from its resolved component registry.
- Guests can comment only when `authorize` allows `user: null`. They name themselves in the browser, and their names and IDs are display data only. Guests cannot delete comments or threads. `defineComments({ rateLimit: { limit: 5, window: "1m" } })` limits the writes of each guest address.
- The overlay is a custom element with a shadow root, so the page's CSS does not reach it.

## Public imports

| Import | Purpose |
| --- | --- |
| `@vite-hub/comments` | `defineComments()` and types. `installComments()` is in `@vite-hub/comments/server`. |
| `@vite-hub/comments/card.js` | `mountCommentCard(target, options)` mounts a composer or thread in an element or shadow root. The browser module includes Vue and the card styles. |
| `@vite-hub/comments/client` | Framework-free client, transport types, `createAnchor()`, `resolveAnchor()`, and `commentsAgentPrompt()` (also exported as `commentsPagePrompt()`) for **Copy prompt**. |
| `@vite-hub/comments/testing` | In-memory client transport for tests and examples. |
| `@vite-hub/comments/anchor` | DOM anchors, text quotes and drawing tools for custom viewers and frames. |
| `@vite-hub/comments/database` | `commentsSchema`, the Drizzle tables, and `commentsTables`, the statements that create them. |
| `@vite-hub/comments/realtime` | `commentsRealtime()`, the presence room Realtime Definition. |
| `@vite-hub/comments/runtime` | `createCommentsHandler()` and `defineCommentsPlugin()` for a manual Nitro setup; `commentsMcpTools()` and `mcpToolResult()` for an app's own MCP server. |
| `@vite-hub/comments/vite` | `comments()`, the plugin for apps without `vite-hub`, and `hubComments()`, the integration that `vitehub({ comments })` adds. An app that adds `hubComments()` to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |
| `@vite-hub/comments/runtime/connect` | `connectDatabase()` of `@vite-hub/database/connect`, for the files that `comments()` generates. `/node` also opens SQLite files. |

Generated files under `.vitehub/nitro/comments` are inspectable build output, not application imports.

`createCommentsHandler(options)` returns a Fetchable, `{ fetch(request) }`. Mount it as a Nitro or H3 route at `/_vitehub/comments/**`, or call `handler.fetch(request)` yourself. Every outcome is a `Response`, also the errors. The handler gives the Request to `identify` as `event`, and reads cookies, the Cloudflare bindings, and `waitUntil` from its Standard Context, `request["~standard"]`. In a ViteHub app, Nitro sets it. For a Request from elsewhere, the handler sets it.

```ts
import { createCommentsHandler } from "@vite-hub/comments/runtime";
import { comments } from "./server/comments";

const handler = createCommentsHandler({ comments, realtime: false });
const response = await handler.fetch(new Request("https://site.test/_vitehub/comments/threads?page=/"));
```

`commentsMcpTools(comments)` returns tools with `call(input, { user })`, where your server authenticates `user` or passes `null` for an anonymous caller. A call returns `{ text, images, structured, isError }`: `comments_get_thread` puts the image attachments of the thread in `images`, up to 4 MB. `mcpToolResult(result)` turns it into the MCP tool result, with one `image` block for each image. With a request `event`, such as the Request or an H3 event, a configured Comments `identify` or session reader takes precedence over `user`. The `page` filter of `comments_list_threads` and of `comments.threads` takes a path such as `/pricing` or a full URL of the page. When `authorize` hides threads from the caller, the list says how many and why, and its structured output has a `hidden` count. See [Fix comments with an Agent](https://vitehub.dev/docs/comments/configure#fix-comments-with-an-agent).

## Learn more

- [Comments](https://vitehub.dev/docs/comments) covers access, guests, mentions, hosts, and errors.
- [Content](https://vitehub.dev/docs/content) covers collections, drafts, and publishing.
- [Realtime](https://vitehub.dev/docs/realtime) covers room drivers.

### Floating window

Comments loads when its pill button is first used. Its thread list and replies open in the shared page-tools window. Expand or minimize it without replacing the reply form. Navigation updates the thread list to the current page. The pill asks before turning off tools with an unsent comment.

Select **Edit**, then a marked field, to edit plain text in place. A field that is not plain text says to edit it in the Console at console.vitehub.dev. The Content write and publish rules do not change.

## One model

The overlay, the server API, the comment operations, the browser client, the Console, and MCP share one model: threads on a subject, numbered `n` in a scope, with Markdown `messages`, mentions as ids, `metadata`, an optional subject `revision`, and attachments. One `authorize` policy decides on every surface.

A custom `people` directory can return `{ id, name, username, image }` from `search` and `byIds`. Search both the display name and the username. Use `kind: "agent"` to mark an agent. When a username is set, write `@username` in the text and pass the person's id in `mentions`. Without a username, write the display name or id after `@`. The server checks the text and access before saving. Messages with usernames keep the original labels in `mentionNames`, keyed by id, so a later rename leaves old mentions intact.

`server/comments.ts` exports one definition, as `comments` or as the default export. Either form runs every surface: the overlay and the Comments API, presence rooms, the MCP tools, and the comment operations of the Console, the CLI, and MCP. See [Comment operations](https://vitehub.dev/docs/comments/operations/get-started). Threads live in `commentsSchema` from `/database`, or `commentsPostgresSchema` from `/database/postgres` with `vitehub({ comments: { dialect: "postgresql" } })`.

## Browser client

Figma-style comments for your own running app. A signed-in team member drops a pin on any spot of a page, and the team replies in the thread.

This package holds what the server and the UI share:

- `@vite-hub/comments/client` exports the browser types: `CommentThread`, `CommentMessage`, `CommentAnchor`, `CommentSubject`, `CommentUser`, `CommentStatus`, and the `CommentsTransport` contract.
- `@vite-hub/comments/client` has no framework. It makes anchors, finds them again, and calls the comment operations through a transport.
- `@vite-hub/comments/testing` has `createMemoryTransport()` for tests and docs examples.

The Vue parts are in `@vite-hub/ui`. Use `createRestTransport()` from `@vite-hub/comments/client` for the Comments API, which guests and share-link readers can use too, or `createRpcTransport()` from `@vite-hub/comments/rpc` for the operations RPC on a development server. A browser cannot sign Console calls, so the RPC transport works only with `console: { auth: false }` or without the `console` option. `transport.attachmentUrl(key)` of the REST transport is the URL of an attachment for people who may read its thread. The overlay uses the anchoring API of `@vite-hub/comments/anchor`, which writes `element` anchors with placement hints.

## Anchors

An anchor says where a comment sits, so the pin can find the spot again after the layout changes.

```ts
import { createAnchor, resolveAnchor } from "@vite-hub/comments/client";

document.addEventListener("click", (event) => {
  // From a click: the element under the point, plus where in its box the click landed.
  const anchor = createAnchor({ x: event.clientX, y: event.clientY });
  // { kind: "element", selector: "#pricing > div > button", x: 480, y: 310 }

  const position = resolveAnchor(anchor);
  if (position.detached) {
    // The element is gone, hidden, or no longer holds the quote.
  } else {
    position.x; // The pin position in client coordinates.
  }
});
```

| Kind | Made from | Keeps |
| --- | --- | --- |
| `page` | `"page"` | Nothing. The whole page. |
| `element` | an element, or a point | The element selector and a point in thousandths of its box. |
| `text` | a `Selection` or a `Range` | The selector of the nearest element, and the quote as `exact`, `prefix`, `suffix`. |
| `area` | an element and `options.area` | The selector and a rectangle in thousandths. |
| `image` | an `img`, with a point or `options.area` | The same as `element` or `area`, on an image. |

The selector uses the first of these that names exactly one element: `data-comment-id`, `id`, `data-testid`. Else it is a short path such as `#plans > div > p:nth-of-type(2)`. Ids that a framework makes up, such as React's `:r1:`, `radix-…`, `headlessui-…`, or Vue's `v-1`, and ids that are mostly digits or hashes, are skipped. Add `data-comment-id` to an element that must keep its comments when the markup changes.

For a carousel or a before/after comparison, give each view its own `data-comment-id`. The ID scopes comments on children too, even if a button has the same ID in every view. An image without its own `data-comment-id` gets an `imageKey` derived from its `src`, `srcset` and `alt` attributes. Changing the image detaches the pin until the original returns. Old anchors without a key still work by selector.

Scripts embedded in a frame can use `createCommentTargets()` from `@vite-hub/comments/anchor` to capture a structural path with `pathOf(element)` and a key with `imageKey(element)`. Call `matchesImage(element, key)` before placing a mark. The factory has no imports so it can also run inside a standalone script.

`resolveAnchor()` never guesses. A selector that names more than one element is ambiguous, so the anchor is detached. A text anchor tries every match and takes the one that holds the quote. A quote that occurs more than once needs enough text around it to match, else the anchor is detached. A resolved anchor has `clipped: true` when a scroll container or an `overflow: hidden` ancestor cuts the spot off. Hide the pin then. To place many anchors at once, call `resolveAnchors(entries)` with `[key, anchor]` pairs: it reads the text of the page once, where one `resolveAnchor()` per comment reads it every time.

Offsets are in thousandths of the element box. A pin at `500` stays in the middle when the window resizes. Use `createBoxAnchor({ selector, x, y, width, height, imageKey })` when you already have those measurements. Omit the dimensions for a point.

### Custom viewers

The factories in `@vite-hub/comments/anchor` run in a frame without a client or a server. Keep each factory in the document it annotates.

- `createCommentText().capture(block, range)` returns the quote and up to 32 characters on either side. Pass the result to `locate(block, quote)` and use the range only when the match exists and is unambiguous. Both calls accept a `skip` selector for hidden source text. If the viewer trims its selection, pass `trim: true` to `capture` to keep the spaces in the context. Pass `rendered: true` to `locate` to handle spacing and MathML glyphs in a browser selection. Use `selectedText` and `maxLength` on capture to keep the end of a shortened selection as context. If a paragraph can split, pass a containing element as `fallback` to `locate`. An unchanged quote can move if its saved context identifies it. A small edit to the quote needs matching text on both sides. Check for ambiguity before using the range. Omit the fallback for a quote that must stay in one view. To find many quotes in one pass, call `createCommentText().locator()` once and use the function it returns like `locate`: it reads the text of each element once. It does not see later changes to the page, so make a new one for each pass.
- `createCommentTargets().strokeTarget(surface, anchor)` remembers the image or named view under the first stroke. Check `containsArea` against its saved rectangle before using that target for the finished drawing.
- `createCommentInk().capture(strokes, box)` keeps points relative to a rectangle in pixels. Use `replay(ink, svg, width, height)` when the rectangle changes size. `encodeInk(ink)` returns a metadata string or `null` if a simplified drawing still exceeds 4,000 characters. `decodeInk(value)` validates stored drawings before use.

## Client

```ts
import { createAnchor, createCommentsClient, createRestTransport } from "@vite-hub/comments/client";

const client = createCommentsClient({
  transport: createRestTransport(), // the Comments API; see Transport below
  user: { id: "ana", name: "Ana Ruiz" },
  query: { page: location.pathname },
});

const stop = client.start(); // Loads the threads, then keeps them fresh.
await client.create({
  subject: { kind: "page", id: location.pathname },
  anchor: createAnchor(document.querySelector("#pricing button")!),
  body: "This button is too small.",
});
client.threads; // The cached threads, ordered by number.
client.onChange(() => console.log(`${client.threads.length} threads`));
```

Without `transport`, the client uses the Comments API of the app, with the guest that `saveCommentsGuest(name)` saved in this browser. In Vue, `useComments({ subject })` from `@vite-hub/ui/headless` and `<CommentLayer :subject>` use that client and learn the user from `GET /session`.

To retry a create safely, give it a `requestId`, such as `crypto.randomUUID()`, and keep it for that draft. A second create with the same `requestId` in the same scope returns the first thread and creates no new thread. Only the author of the first thread gets it back, for the same subject, and only when that author may still read it. Anything else fails: the Operations and `POST /threads` answer `409` with `COMMENTS_R0022`, and the server API `comments.create()` returns `COMMENTS_INVALID_INPUT` with the reason. Make a new `requestId` for each new comment.

A reply takes a `requestId` too. A second reply with the same `requestId` in the same thread returns the thread with the first message, adds nothing, and runs no hooks. Another author with that key gets the same `409`.

`start()` listens to the transport's `subscribe`, such as Realtime. Without `subscribe` it refreshes when the window gets focus. A list that comes back late never undoes a thread that was created, changed, or deleted while it was on its way, and an event that is older than the stored thread is ignored. A transport that lost its connection sends `{ type: "reconnected" }` when it has it again, and the client lists the threads once more.

### Outbox

`createCommentsClient({ ..., outbox: { account } })` saves each new comment and reply in IndexedDB before it sends. `create` and `reply` show the draft with `delivery: { status: "pending" }` in `threads` and `outbox.entries` the moment you call them, and `onChange` fires before the save ends. The draft goes out, and other tabs see it, once it is saved. Drafts go out in the order you wrote them and survive a reload. If the save fails, as when the disk is full, the draft stays on the page as `failed` with its body and files, and `outbox.retry(id)` saves and sends it. The outbox checks the author on each write and stores progress so another tab can resume. When one origin serves more than one Comments API, give each its own `namespace`: entries saved under one never go out under another. See [Write comments offline](https://vitehub.dev/docs/comments/offline).

A 401 or 402 pauses the account. If each destination has a separate quota, set `outbox.quotaScope` to `"entry"`. A 402 then fails only that draft. Its replies wait until the parent goes out. Retry with `outbox.retry(id)`. A 401 still pauses the account.

For your own thread view, use `commentDelivery(entry)`, `commentNeedsAttention(entry, { now, online })` and `indexCommentDeliveries(threads, entries, clock)` from `@vite-hub/comments/client`. Only the active attempt has a `sendingSince` time. A custom transport can use `retryAfterOf(response)` for the delay in milliseconds, and `compareCommentActivity` and `matchesCommentQuery` for a local list.

A standalone frame without storage can keep one `createCommentSubmission(commentRequestId)` per composer. Call `requestId(session, target, body, ...files)` on each attempt and `reset()` after success or discard. Reuse the same objects for a retry. To recover a lost response, `send({ signal, current, post, lookup, waiting })` checks the receipt before it posts again. The lookup returns the receipt as a Response, `null` for a confirmed miss, or `undefined` when the read failed. The caller keeps the draft if recovery stops.

With an outbox, `files` may be a promise, such as of a screenshot that renders after Send:

```ts fragment
const files = renderScreenshot().then(blob => [blob]);
await client.create({ subject, anchor, body, files }); // Shows and saves now; sends once `files` settles.
```

To keep files the reader already picked when the page reloads before the screenshot arrives, pass them as `files` and the screenshot as `deferredFiles`:

```ts fragment
await client.create({ subject, anchor, body, files: picked, deferredFiles: renderScreenshot().then(blob => [blob]) });
```

The draft holds the queue until the files arrive, then goes out with them. If saving the files fails, Retry saves them again. If the promise rejects, the draft goes out without them. If the page reloads first, the next page sends a saved draft without them. Without Web Locks, the default outbox stays in memory. With a custom store and no locks, drafts wait in memory until their files arrive and can be saved in send order.

If a comment write gets no answer, retry it to recover the server copy. A later refusal does not make the draft safe to edit or dismiss. A lost upload or thread lookup answer does not lock the draft on its own.

Without an explicit query `limit`, refresh loads every page. Multi-page refreshes require two matching scans before replacing the cache. If three scans cannot agree because the list keeps changing, refresh raises `COMMENTS_R0015` and preserves the previous cache; refresh again to retry. An explicit `limit` makes one request.

### Transport

A transport is the seam to the server. Each method has the name and the input of one `comments.*` operation.

```ts
import type { CommentCreateInput, CommentDeleteInput, CommentEditInput, CommentEvent, CommentFiles, CommentGetInput, CommentListQuery, CommentReplyInput, CommentStatusInput, CommentThread, CommentUser, CommentUsersInput } from "@vite-hub/comments"

interface CommentsTransport {
  supportsAttachments?: boolean; // Defaults to true for custom transports.
  list(query: CommentListQuery): Promise<CommentThread[]>;
  get(input: CommentGetInput): Promise<CommentThread | null>; // { threadId } or { scope, n }
  create(input: CommentCreateInput & CommentFiles): Promise<CommentThread>; // `files` to store before the comment
  reply(input: CommentReplyInput & CommentFiles): Promise<CommentThread>; // and `subject` of the thread, for the upload
  edit(input: CommentEditInput): Promise<CommentThread>;
  delete(input: CommentDeleteInput): Promise<CommentThread | null>;
  resolve(input: CommentStatusInput): Promise<CommentThread>;
  reopen(input: CommentStatusInput): Promise<CommentThread>;
  users(input: CommentUsersInput): Promise<CommentUser[]>;
  subscribe?(listener: (event: CommentEvent) => void): () => void;
}
```

A mutation returns the thread as it is afterwards. `delete` returns `null` when the thread is gone.

Queued `create` and `reply` get `requestId`, the remaining `files`, and `outbox`. Check `outbox.account` against the current author on every server write, including file uploads. Await `outbox.uploaded(key)` for each stored file, add the keys to `attachments`, and return the first thread for a repeated `requestId` on the same target. `createRestTransport()` and `createRpcTransport()` do this. A thrown error with `status` tells the outbox whether to wait, and `retryAfter` in milliseconds tells it how long.

Transports accept attachment keys by default, including the shipped `createRpcTransport()`. Custom transports that reject attachment keys should set `supportsAttachments: false` to disable file controls in comment surfaces.

`createMemoryTransport()` keeps threads in memory. Use it in tests and docs examples:

```ts
import { createCommentsClient } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";

const ana = { id: "ana", name: "Ana Ruiz" };
const transport = createMemoryTransport({ user: ana });
const client = createCommentsClient({ transport, user: ana });
```

`transport.as(user)` gives another person on the same store, and `transport.reconnect()` sends `reconnected` to the listeners.

## Errors

Errors have a stable code, a `why`, and a `fix`.

| Code | Meaning |
| --- | --- |
| `COMMENTS_R0001` | `createAnchor()` found nothing to anchor to. |
| `COMMENTS_R0002` | The thread does not exist. |
| `COMMENTS_R0003` | The message does not exist in the thread. |
| `COMMENTS_R0004` | Only the author can edit or delete a message. |
| `COMMENTS_R0005` | A comment needs some text. |
