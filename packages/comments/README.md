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

`comments()` adds Nitro unless the app has it, serves the Comments API, keeps threads in `.vitehub/data/comments.sqlite` with Node's built-in `node:sqlite` on dev, and connects to `DATABASE_URL`, `TURSO_DATABASE_URL`, or a D1 binding `DB` in production (moving earlier-version tables before its first query). Open any page with `?vitehub`.

## User reference

- [Comments configuration](https://vitehub.dev/docs/comments/configure) for ViteHub app integration, [Hosted Comments](https://vitehub.dev/docs/comments/configure#add-hosted-comments), `authorize`, [Sign in with GitHub](https://vitehub.dev/docs/comments/configure#sign-in-with-github), [Console and Site access](https://vitehub.dev/docs/comments/configure#comments-through-the-console), `identify` and `siteAccess: "members"`, guests, `rateLimit`, custom subjects, `page` mapping, mentions, `onComment`, `onMention`, attachments, and the tools pill.
- [Comments server API](https://vitehub.dev/docs/comments/server-api) for `defineComments()` options, runtime methods (`list`, `get`, `create`, `reply`, `resolve`, `reopen`, `edit`, `remove`, `removeMessage`, `removeScope`, `can`, `sync`, `flush`), thread/anchor/context types, HTTP routes, `createRestTransport()`, Content field addresses (`contentField()`), presence rooms, and generated output.
- [Comments operations](https://vitehub.dev/docs/comments/operations/server-api) and [operations limits and errors](https://vitehub.dev/docs/comments/operations/limits-and-errors) for `comments.*` operations, `createRpcTransport()`, `requestId` retries, and `COMMENTS_R####` / `COMMENTS_B####` codes.
- [Write comments offline](https://vitehub.dev/docs/comments/offline) for the browser outbox, `files` / `deferredFiles`, custom transports, and retry behavior.
- [Comments limits and errors](https://vitehub.dev/docs/comments/limits-and-errors) for limits, [hook and sync failures in logs](https://vitehub.dev/docs/comments/limits-and-errors#see-hook-and-sync-failures-in-logs), and runtime errors.

## Public imports

| Import | Purpose |
| --- | --- |
| `@vite-hub/comments` | `defineComments()` and types. `installComments()` is in `@vite-hub/comments/server`. |
| `@vite-hub/comments/card.js` | `mountCommentCard(target, options)` mounts a composer or thread in an element or shadow root. The browser module includes Vue and the card styles. |
| `@vite-hub/comments/client` | Framework-free client, browser types (`CommentThread`, `CommentMessage`, `CommentAnchor`, `CommentSubject`, `CommentUser`, `CommentStatus`, `CommentsTransport`), `createAnchor()`, `resolveAnchor()`, and `commentsAgentPrompt()` (also exported as `commentsPagePrompt()`) for **Copy prompt**. |
| `@vite-hub/comments/testing` | In-memory client transport (`createMemoryTransport()`) for tests and examples. |
| `@vite-hub/comments/anchor` | DOM anchors, text quotes and drawing tools for custom viewers and frames. |
| `@vite-hub/comments/database` | `commentsSchema`, the Drizzle tables, and `commentsTables`, the statements that create them (`commentsPostgresSchema` is in `/database/postgres`). |
| `@vite-hub/comments/realtime` | `commentsRealtime()`, the presence room Realtime Definition. |
| `@vite-hub/comments/runtime` | `createCommentsHandler()` and `defineCommentsPlugin()` for a manual Nitro setup; `commentsMcpTools()` and `mcpToolResult()` for an app's own MCP server. |
| `@vite-hub/comments/vite` | `comments()`, the plugin for apps without `vite-hub`, and `hubComments()`, the integration that `vitehub({ comments })` adds. An app that adds `hubComments()` to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |
| `@vite-hub/comments/runtime/connect` | `connectDatabase()` of `@vite-hub/database/connect`, for the files that `comments()` generates. `/node` also opens SQLite files. |

Generated files under `.vitehub/nitro/comments` are inspectable build output, not application imports.

## Server and runtime contracts

- **Action audit hook**: Use `defineComments({ onAction })` to save [whoacted](https://github.com/words-with-agents/whoacted) events. Each event identifies the thread, the affected thread or message in `subject`, the writer, and the time (for a new thread, `messageId` is the first message while `subject` stays the thread id). In trusted server code, pass `{ by, actor, session }` as the last argument to `edit`, `reopen`, `removeMessage`, `remove`, and `removeScope`; calls without a known writer skip the hook. The hook runs after commit and its errors are logged. Keep `session.thread` private to the signed-in writer (it goes to the hook only); `actor.url` is visible to every thread reader and should only contain a shareable URL.
- **Bounded reads and optimistic bulk resolve**: `listCommentThreads(comments, query, max)` from `@vite-hub/comments/server` returns `{ threads, more }` (check `more` before treating the list as complete). `resolveCommentThreads(items, { get, resolve })` reads each number once and skips stale timestamps; pass `ifUpdatedAt` to the write and return `false` if the thread changed or disappeared.
- **Manual handler**: `createCommentsHandler(options)` returns a Fetchable `{ fetch(request) }` that reads cookies, Cloudflare bindings, and `waitUntil` from `request["~standard"]` (setting it when absent) and always returns a `Response`. Guest names and IDs are display data only.
- **App MCP tools**: `commentsMcpTools(comments)` returns tools with `call(input, { user })` returning `{ text, images, structured, isError }` (`comments_get_thread` includes thread image attachments up to 4 MB; `mcpToolResult(result)` formats MCP `image` blocks). With a request `event`, a configured `identify` or session reader takes precedence over `user`. The `page` filter of `comments_list_threads` and `comments.threads` accepts a path or full URL. When `authorize` hides threads, the list states how many and why, with `hidden` in structured output. See [Fix comments with an Agent](https://vitehub.dev/docs/comments/configure#fix-comments-with-an-agent).
- **Page revisions**: When `page({ url, event })` returns a `revision`, new threads from the overlay start on the version that the person saw: the overlay sends the `revision` that `/session` gave for the page, and the server keeps it when it is not newer than the one `page` gives now. A missing or newer revision becomes the one from `page`.
- **SPA and overlay invariants**: Single-page apps whose `index.html` Vite serves or builds receive a short inline check that loads the tools when the query or cookie is present, working even on static hosting. The overlay is a custom element with a shadow root so page CSS does not reach it; Hosted Comments draws in `<vitehub-hosted-comments>`. Clicking **×** collapses the tools, and the pill asks before turning off tools with an unsent comment. **Copy prompt** copies only the page URL and the selected comment numbers, so the agent needs access to read the conversation and attachments.
- **People directory**: A custom `people` directory can return `{ id, name, username, image }` from `search` and `byIds`. Search both the display name and the username. Use `kind: "agent"` to mark an agent. Write `@username` or `@` followed by the display name in the text, and pass the person's id in `mentions`. Without either, write the id after `@`. The server checks the text and access before saving. Messages with usernames keep the original labels in `mentionNames`, keyed by id, so a later rename leaves old mentions intact.

## Anchors and custom viewers

`createAnchor()` and `resolveAnchor()` from `@vite-hub/comments/client` create and locate `page`, `element`, `text`, `area` (with `options.area`), and `image` anchors in thousandths of the element box (`createBoxAnchor({ selector, x, y, width, height, imageKey })` accepts existing measurements).

- Selectors pick the first unique `data-comment-id`, `id`, or `data-testid` before falling back to a short CSS path, skipping framework-generated IDs (`:r1:`, `radix-`, `headlessui-`, `v-1`) and mostly numeric or hash IDs. `data-comment-id` scopes child comments in carousels or before/after views; images without it get an `imageKey` from `src`, `srcset`, and `alt`.
- `resolveAnchor()` never guesses: ambiguous selectors or quotes are detached, and clipped spots inside scroll or `overflow: hidden` ancestors set `clipped: true`. `COMMENTS_R0001` means `createAnchor()` found nothing to anchor to. To place many anchors at once, call `resolveAnchors(entries)` with `[key, anchor]` pairs: it reads the text of the page once.
- Standalone frames can use `@vite-hub/comments/anchor` without a client or server:
  - `createCommentTargets()` (zero imports) exposes `pathOf(element)`, `imageKey(element)`, `matchesImage(element, key)`, `strokeTarget(surface, anchor)`, and `containsArea`.
  - `createCommentText()` exposes `capture(block, range)` (up to 32 context characters, `skip`, `trim`, `selectedText`, `maxLength`) and `locate(block, quote)` (`rendered`, `fallback`). Use a `locate()` range only when the match exists and is unambiguous. With a `fallback` element, an unchanged quote can move if its saved context identifies it, and a small edit to the quote needs matching text on both sides. Omit `fallback` for a quote that must stay in one view. To find many quotes in one pass, call `locator()` once and use the function it returns like `locate`. It does not see later changes to the page, so make a new one for each pass.
  - `createCommentInk()` exposes `capture(strokes, box)`, `replay(ink, svg, width, height)`, `encodeInk(ink)` (returns `null` if simplified drawing still exceeds 4,000 characters), and `decodeInk(value)`.

## Client, outbox, and transport contracts

- **Client**: `createCommentsClient()` from `@vite-hub/comments/client` ignores late list responses that would undo newer mutations and older events, and re-lists on `{ type: "reconnected" }`. In Vue, `useComments({ subject })` from `@vite-hub/ui/headless` and `<CommentLayer :subject>` wrap it.
- **Outbox helpers**: Set `outbox.quotaScope: "entry"` so a `402` fails only that draft (while `401` still pauses the account); retry paused or failed entries with `outbox.retry(id)`. If the browser cannot save a draft, as when the disk is full, the draft stays on the page as `failed` with its body and files until you retry it. `@vite-hub/comments/client` also exports `commentDelivery(entry)`, `commentNeedsAttention(entry, { now, online })`, `indexCommentDeliveries(threads, entries, clock)` (only the active attempt has `sendingSince`), `retryAfterOf(response)`, `compareCommentActivity`, `matchesCommentQuery`, and `createCommentSubmission(commentRequestId)` (`requestId()`, `reset()`, `send({ signal, current, post, lookup, waiting })` for standalone frames without storage). Call `requestId(...)` on each attempt and `reset()` after success or discard. To recover a lost response, `send()` checks the receipt with `lookup` before it posts again; the lookup returns the receipt as a Response, `null` for a confirmed miss, or `undefined` when the read failed.
- **Transports and tests**: A custom transport can implement `subscribe(listener)`, which receives each comment event and returns a function that stops the subscription. Custom transports that reject attachment keys should set `supportsAttachments: false` (default `true`). `createMemoryTransport({ user })` from `@vite-hub/comments/testing` exposes `transport.as(user)` and `transport.reconnect()`.

## Learn more

- [Comments](https://vitehub.dev/docs/comments) covers access, guests, mentions, hosts, and errors.
- [Content](https://vitehub.dev/docs/content) covers collections, drafts, and publishing.
- [Realtime](https://vitehub.dev/docs/realtime) covers room drivers.
