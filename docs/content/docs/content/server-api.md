---
title: Content server API
description: Read documents, navigation, and search results, and save, publish, and inspect document collections from server code.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `defineContent` from `vite-hub/content` | Define the Content runtime that ViteHub serves from `server/content.ts`. |
| `documents`, `singleton` from `vite-hub/content/collections` | Define an editable collection or a singleton. This entry needs `@vite-hub/workspace`. |
| `optional` from `vite-hub/content` | Mark a field optional. |
| `seo` from `vite-hub/content` | A per-document [SEO field](/docs/content/seo#seo-fields). |
| `reference` from `vite-hub/content` | A field that stores the id of a document in another collection. See [References](#references). |
| `image`, `file` from `vite-hub/content` | [Blob reference](/docs/blob/server-api#blob-reference-schemas) fields. Blob owns them, and `vite-hub/blob` exports them too. |
| `contentSessionsSchema` from `vite-hub/content/database` | The table behind [`content.sessions`](/docs/content/editing-together). Add it to the Workspace history Database. |
| `contentSessionTimeouts` from `vite-hub/content` | Presence, lease, and idle durations in milliseconds: `{ presence: 45_000, lease: 300_000, idle: 900_000 }`. |
| `contentHead` from `vite-hub/content` or `vite-hub/content/client` | A document's [head tags](/docs/content/seo#head-tags), in the `useHead()` shape. |
| `defineContentSitemapHandler`, `defineContentRobotsHandler`, `renderContentSitemap` from `vite-hub/content` | Serve or render the [sitemap and robots.txt](/docs/content/seo#sitemap-and-robotstxt) in another server. |
| `contentSource` from `vite-hub/content` | Adapt one Source with Comark options such as `prefix` and `schema`, and a sitemap [`url`](/docs/content/seo#source-urls). |
| `renderContentHtml` from `vite-hub/content` | [Render a document to HTML](/docs/content/configure#render-html-on-the-server) in a server route without a framework. The HTML is sanitized unless `sanitize: false`. |
| `defineContentHandler` from `vite-hub/content` | Serve a Content runtime as a Fetchable route, `{ fetch(request) }`, in another server. Nitro and H3 accept it as a route handler. It asks `authorize` for `read`; pass `{ user: request => ... }` so the policy gets the signed-in user. |
| `generateContentTypes`, `defineContentTypesPlugin` from `vite-hub/content` | Generate the [Content types](#types), or write them from a Nitro plugin in development. |
| `createContentClient`, `defineContentClientPlugin` from `vite-hub/content/client` | Use or extend the typed Comark Content client. |
| `createContentEditorCodec`, `contentRealtimeEditor`, `ContentImage` from `vite-hub/content/editor` | Content's editor codec, Realtime adapter, and image extension. See [Live editing](/docs/content/editing-together#build-your-own-live-editor). |
| `contentField`, `formatContentField`, `parseContentField` from `vite-hub/content/client` | Mark the element that renders a field, and read its [field address](#field-addresses). |
| `comark-content/database/*`, `comark-content/plugins/*`, `comark-content/sources/*` | Optional Comark databases, plugins, and native Sources. Install `comark-content` to import these. |

Libraries can install `@vite-hub/content` and import from `@vite-hub/content` and `@vite-hub/content/client`. `documents` and `optional` come from `@vite-hub/content/collections`, which needs `@vite-hub/workspace`. Read-only Content needs no Workspace or Database. `vitehub()` adds the Content plugin when the package is installed.

## Runtime API

`defineContent()` returns a Comark Content hub with ViteHub adapters for named Sources and collections. The examples on this page use this definition: a read-only `docs` Source, a `posts` collection, and a `settings` singleton.

```ts [server/content.ts]
import sqlite from 'comark-content/database/sqlite-node'
import sqliteFullTextSearch from 'comark-content/plugins/sqlite-full-text-search'
import { defineContent } from 'vite-hub/content'
import { documents, singleton } from 'vite-hub/content/collections'
import { glob } from 'vite-hub/source'
import { z } from 'zod'

export default defineContent({
  plugins: [sqliteFullTextSearch({ database: sqlite() })],
  sources: {
    docs: glob({ cwd: 'docs', include: '**/*.md' }),
  },
  collections: {
    posts: documents({
      path: 'posts/**/*.md',
      fields: { title: z.string(), date: z.coerce.date(), tags: z.array(z.string()).default([]) },
    }),
    settings: singleton({ path: 'settings.json', fields: { title: z.string() } }),
  },
  authorize: ({ user, action }) => user?.role === 'admin' || (user?.role === 'editor' && action !== 'publish'),
})
```

Editors can read and edit drafts; admins can also publish.

| Method | Behavior |
| --- | --- |
| `content.get(path)` | One parsed document by public path, such as `/guide`, or `null` when no document has that path. |
| `content.list(names?)` | Lists documents. Takes one instance name or an array. |
| `content.navigation(names?)` | One navigation tree across the selected instances. |
| `content.search(names, query, options?)` | Full-text search across the named instances. Needs the `sqlite-full-text-search` plugin. |
| `content.init()` | Loads and parses every instance. |
| `content.getSource(name?)` | The Comark Source of one instance. Defaults to `default`. |
| `content.handler(request)` | Answers a Web `Request`. The generated route calls it through `defineContentHandler()`. |

```ts [server/utils/guide.ts]
import content from '../content'

export async function readGuide() {
  await content.get('/guide')
  await content.navigation(['docs'])
  await content.search(['docs'], 'runtime')
}
```

Plugin methods, such as SQL queries, stay on the runtime. A collection serves published documents at paths that follow the Workspace path, so `posts/hello.md` is `/posts/hello`. `get`, `list`, `navigation`, `search`, and `handler` first check the `published` head and refresh collections that are behind. A [preview request](/docs/content/preview) reads the `draft` head instead. Plugin methods read the last refreshed published state.

### Cache

Comark Content owns the parsed document cache. ViteHub sends each cache call to the instance that owns the entry.

| Method | Behavior |
| --- | --- |
| `content.cache.refresh(name)` | Reloads one instance from its Source. |
| `content.cache.invalidate(key)`, `content.cache.expire(key)` | Invalidates or expires one entry. Keys start with the instance name, such as `docs:guide/index.md`. |
| `content.cache.get(key)`, `content.cache.set(key, value)` | Reads or writes one cache entry. |
| `content.cache.keys(name?)`, `content.cache.clear(name?)` | Lists or clears entries of one instance or all. |
| `content.cache.snapshot(name, options?)` | Refreshes one instance and builds a Comark cache artifact. |

### Cache tags

`content.tags(collection, id?)` returns the tags to put on a cached function or handler from `vite-hub/cache`: the collection tag, and the document tag when you pass `id`. Each part is encoded, so any id is a valid tag. Pair it with the [`invalidate` option](/docs/cms/configure#drop-cached-pages-on-publish).

```ts [server/utils/post.ts]
import { defineCachedFunction } from "vite-hub/cache"
import content from "../content"

export const getPost = defineCachedFunction(
  (id: string) => content.collection("posts").get(id),
  { maxAge: 3600, getKey: (id: string) => id, tags: (id: string) => content.tags("posts", id) },
)
```

`content.tags("posts", "a b")` returns `["content:posts", "content:posts:a%20b"]`. In a [tenant](#tenants), the tags carry it: `content.tenant("acme").tags("posts")` returns `["content@acme:posts"]`. In a collection with [`tenants: 'override'`](/docs/cms/configure#base-documents-in-every-tenant), a tenant's tags end with the base tags, such as `["content@acme:pages", "content:pages"]`, so a base publish drops the cached pages of every tenant. In a request, use `(await content.forRequest(request)).tags("posts")`.

Tags drop entries but don't split them: requests with the same cache key share one result, whatever their tenant. A cached handler's default key includes the host, which is enough when each tenant has its own host. A `getKey` like the one above, or a tenant chosen by a header, needs the tenant in the key: ``getKey: (tenant: string, id: string) => `${tenant}:${id}` ``. For a page cached by a route rule, name that header in the rule: `cache: { varies: ["x-tenant"] }`.

### Types

`vite dev` types the `data` of `content.get()`, `content.list()`, and `content.query()` for you. When the server starts, and again after Content changes, ViteHub writes `.vitehub/types/content.d.ts` from the schema of each Source and collection. A collection uses its fields. Comark infers the schema of a Source from its documents.

```ts [server/api/about.get.ts] fragment
import { defineEventHandler } from 'vite-hub/server'
import content from '../content'

export default defineEventHandler(async () => {
  const page = await content.get('/about')
  return page?.data.title // string, from the frontmatter of docs/about.md
})
```

A path or name that the file does not list has `data` typed as `Record<string, any>`. `.vitehub` is not committed, so a fresh checkout, such as in CI, has no file: `get()` and `list()` use that type, and `query()` rows use `Record<string, unknown>`. To type check with the file there, write the output of `generateContentTypes(content, { moduleName: "vite-hub/content" })` from `vite-hub/content` to `.vitehub/types/content.d.ts` in a script that loads your Content. Generation reads every Source and the `published` ref of every collection in the background. A failure prints one `Could not generate Content types` warning.

In development, a `glob()` Source with literal options serves an added, changed, renamed or deleted file on the next request, without a restart, and the types follow. For a `glob()` whose options are not literals, or another Source, call `content.cache.refresh(name)`.

### Client

`createContentClient()` calls `/api/content` by default. Pass `instances` to search named Sources. Client plugins, such as `comark-content/plugins/sqlite-full-text-search/client`, add methods that match server plugins.

## Collections

`content.collection(name)` opens a collection from [`defineContent({ collections })`](/docs/content/configure#document-collections). These methods are trusted server API and skip `authorize`. When a route acts for a user, check [`content.can()`](#access) first.

```ts [server/api/posts/[id].put.ts]
import { defineEventHandler, getRouterParam, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import content from '../../content'

const post = v.object({
  data: v.object({ title: v.string(), date: v.string(), tags: v.array(v.string()) }),
  body: v.string(),
  digest: v.nullable(v.string()),
})

export default defineEventHandler(async (event) => {
  const { data, body, digest } = await readValidatedBody(event, post)
  return await content.collection('posts').save(getRouterParam(event, 'id')!, { data, body }, { ifDigest: digest })
})
```

| Method | Behavior |
| --- | --- |
| `content.collections()` | Every collection and singleton, in definition order, as `content.collection(name)` returns them, with `name`, `kind`, `format`, `path`, `fields`, and `schema`. Narrow with `kind`. Empty without `collections`. |
| `posts.list(options?)` | Lists documents without body as `{ items, nextCursor, total, facets?, revision }`. Reads `published` unless `ref: 'draft'`, `revision`, or a preview request. |
| `posts.get(id, options?)` | One document, or `null`. Reads `published` unless `ref: 'draft'` or a preview request, or one history revision with `revision`. A Markdown document has the parsed `nodes` for `renderContentHtml()`. |
| `posts.raw(id, options?)` | The stored file as `{ collection, id, path, text, digest, revision }`, or `null`, not parsed or validated. Takes `ref` or `revision` like `get()`. |
| `posts.save(id, { data, body }, options?)` | Commits the file to `draft` and returns the document. Invalid fields are stored and returned as `issues`. See [Drafts in progress](/docs/content/configure#drafts-in-progress). |
| `posts.remove(id, options?)` | Deletes the document from `draft`. It stays published until the next `publish()`. In a tenant, it hides a [base document](/docs/cms/configure#base-documents-in-every-tenant) for that tenant instead. |
| `posts.revert(id, options?)` | In a tenant, drops the override or hide of a [base document](/docs/cms/configure#base-documents-in-every-tenant) from `draft` and returns the base document. Throws `CONTENT_OVERRIDE_BASE_MISSING` (404) when the base has no such document. |
| `posts.rebase(id, options?)` | In a tenant, merges the base changes since an override started into it on `draft` and returns `{ document }`, or `{ conflicts, base }` without saving. Throws `CONTENT_OVERRIDE_BASE_MISSING` (404) when the base has no such document. |
| `posts.rename(id, to, options?)` | Moves the document and its translations to `to` in one `draft` revision. The old id stays published until the next `publish()`. See [Rename](#rename). |
| `posts.restore(id, revision, options?)` | Saves the document from an earlier revision as the new draft. |
| `posts.trash()`, `content.trash()` | Documents removed from `draft` and not back on it, as `{ collection, id, locale?, path, revision, removedAt, published, metadata? }`, sorted by path, also after the deletion is published. `content.trash()` lists every collection. The list has no pages, so call `purgeTrash()` regularly. Throws `CONTENT_TRASH_UNSUPPORTED` on the GitHub store. |
| `posts.restore(id, options?)` | Saves a document from `trash()` as the new draft, from its last draft revision, and drops its record. Throws `CONTENT_NOT_IN_TRASH` when the id is not listed, such as when it was saved again. |
| `posts.purge(id)` | Drops the trash records of a document in every locale. Revisions keep the text, so `restore(id, revision)` still works. |
| `content.purgeTrash({ olderThan })` | Drops the records of documents removed longer ago than `olderThan`, such as `'30d'`, and returns them. Run it from a Schedule. |
| `content.restore`, `content.trash`, `content.purge` operations | The [CLI](/docs/content/cli#the-trash), MCP, and agents call them. `content.trash` takes an optional `collection`, and `content.restore` takes an optional `revision`. `content.purge` takes a `collection` and an `id`, or `olderThan`, and is refused without the permission to publish. Each takes an optional `tenant`. |
| `posts.status(id?)` | Compares `draft` and `published` for one document, or all without `id`. In a tenant, each document of a collection with `tenants: 'override'` also has `origin` and `hidden`, and a base document has `base: { digest, changed }`. `origin` and `base` describe the draft; pass `{ ref: 'published' }` for the published version. |
| `posts.name`, `posts.path`, `posts.fields` | The collection name, its glob, and its field names in definition order. |
| `posts.kind`, `posts.format` | `documents` for a collection, and `markdown`, `json`, or `yaml` from the [file extension](/docs/content/configure#data-files). |
| `posts.routable`, `posts.seo` | Whether documents have a [`url`](/docs/content/seo#document-urls), and the name of the `seo()` field, if any. |
| `posts.label`, `posts.singularLabel`, `posts.titleField` | The display name, the singular name from `label: { singular, plural }`, and the string field that names a document. See [Define collections](/docs/content/configure#define-collections). |
| `posts.schema` | The fields' [JSON Schema](/docs/content/configure#json-schema). |
| `content.publish(options?)` | Copies draft documents to `published` in one revision. Pass `expect` to publish exactly what was reviewed. |
| `content.schedule({ at, expect })`, `content.schedules()`, `content.unschedule(id)`, `content.publishDue()` | Publish reviewed drafts later, list and cancel schedules, and run due ones. See [Scheduling](/docs/content/scheduling). |
| `content.revisions(collection, id?, options?)` | Revisions that saved, removed, restored, or published one document, newest first. Omit `id` for a singleton. |
| `content.revisions(options?)` | Revisions that changed any collection's documents on one ref, newest first. |
| `content.can({ user?, actor?, collection, action, id? })` | Evaluates `authorize`. `action: 'read'` takes no `collection`. Returns `false` when no policy is defined. |
| `content.hasPolicy` | Whether `defineContent({ authorize })` has a policy. |
| `content.sessions.report()`, `.acquire()`, `.release()`, `.list()` | Presence and edit leases of documents. See [Editing together](/docs/content/editing-together). |
| `posts.editing` | `{ lease }` from the definition's `editing` option. |
| `content.sitemap(options?)` | [Sitemap entries](/docs/content/seo#sitemap-and-robotstxt) `{ collection, id, loc, lastmod? }` of published, indexable documents and Source documents that have a URL. |
| `content.robots(options?)` | The robots.txt text for `defineContent({ seo: { robots } })`. |
| `content.markdown(path, options?)` | The [Markdown copy](/docs/content/seo#markdown-for-agents) that a path such as `/blog/hello.md` names, or `null`. |
| `content.hasMarkdown(path)` | Whether `content.markdown(path)` has a copy, without rendering it. |

To work on documents from a terminal during development, use [`vitehub content`](/docs/content/cli).

A document is `{ collection, id, path, data, body, digest, revision, updatedAt }`. `path` is the Workspace file. `data` holds the validated field values. `digest` is the SHA-256 of the file bytes. `body` is the Markdown body, empty for JSON and YAML. `revision` is the revision it was read from. With a collection [`url`](/docs/content/seo#document-urls), `url` is its public path or `null`.

`updatedAt` is the `createdAt` of the newest revision on the read ref that changed the file: on `published`, the last publish of it, and on `draft`, the last save or restore, or the revision that started the draft. Content walks the ref back once per revision per runtime and stops at a known answer. It is `null` when the change is older than the 5,000 revisions one walk scans.

### Singletons

A [`singleton()`](/docs/content/configure#singletons-and-data-files) has `kind: 'singleton'`, and its methods take no id:

| Method | Behavior |
| --- | --- |
| `settings.get(options?)` | The document, or `null` before its first save on that ref. |
| `settings.raw(options?)` | The stored file, not parsed or validated, or `null`. |
| `settings.save({ data, body? }, options?)` | Commits to `draft`, with `issues` for invalid fields. The first save creates it. |
| `settings.remove(options?)` | Deletes the document from `draft`. |
| `settings.restore(revision, options?)` | Saves the document from an earlier revision as the new draft. |
| `settings.trash()`, `settings.restore(options?)`, `settings.purge()` | List the document in the trash, save it from there as the new draft, or drop its record. |
| `settings.status()` | `{ collection, id, state, draft, published }`, or `null` when it exists on neither ref. |
| `settings.list(options?)` | A page with the document, if it exists on the ref. |
| `settings.id`, `settings.path` | The document id (the file name without extension) and its Workspace path. |

Each method also takes the id first, like a collection, so generic code need not branch: `settings.get('settings')` equals `settings.get()`. Any other id throws `CONTENT_SINGLETON_ID_MISMATCH`. `publish({ expect })` entries for a singleton can omit `id`:

```ts [server/utils/settings.ts]
import content from '../content'

export async function publishSettings() {
  const settings = content.collection('settings')
  const { draft } = (await settings.status())!
  await content.publish({ expect: [{ collection: 'settings', digest: draft }] })
}
```

### List documents

```ts [server/utils/vue-posts.ts]
import content from '../content'

export async function vuePosts() {
  const page = await content.collection('posts').list({
    filter: { tags: 'vue' },
    search: 'hydration',
    sort: { field: 'date', direction: 'desc' },
    facets: ['tags'],
    limit: 20,
  })
  const next = page.nextCursor
    ? await content.collection('posts').list({ filter: { tags: 'vue' }, search: 'hydration', sort: { field: 'date', direction: 'desc' }, limit: 20, cursor: page.nextCursor, revision: page.revision ?? undefined })
    : undefined
  return { page, next }
}
```

| Option | Behavior |
| --- | --- |
| `ref` | `published` or `draft`. Defaults to `draft` in a [preview request](/docs/content/preview), else `published`. |
| `filter` | Field values, matched case-insensitively. An array matches any of its values. An array field matches when any element matches. A `Date` matches its ISO string. `id` filters by document id. `empty: ['summary']` matches documents without a value. |
| `search` | Case-insensitive substring over the collection's `search` fields. |
| `sort` | `{ field, direction? }`. Dates and numbers sort by value, others as strings. Default is the `sort` of the collection, else id order. |
| `facets` | Fields to count over every matching document. |
| `limit`, `cursor` | Page size (default 50, max 1,000) and the previous page's `nextCursor`. |
| `revision` | List one history revision instead of a ref head, such as `page.revision` of the first page. Not together with `ref`. |

Listing runs in memory over one revision's documents with the [`array()` Collection engine](/docs/source/server-api#collections-over-an-array). It needs no database index and works on every host. A cursor is bound to the revision and query, so it fails as stale after a publish or with another filter. Each page returns the `revision` it read, or null before the first save. Pass it with the cursor to finish reading that revision after a publish, and to `get()` to read its documents. In a preview frame, the framed draft document is not on that revision.

A draft with field issues lists and reads with `issues`, and `data` holds its stored values. On `published`, a document whose frontmatter no longer validates, for example after a field changed, is left out of `list()` with a warning. `get()` throws `CONTENT_INVALID` for it, naming each failing field. A file that does not parse is left out on every ref. `raw()` still returns its text, so a tool can show it, diff it with another ref, and save a fix with its `digest` as `ifDigest`.

```ts [server/utils/compare-refs.ts]
import content from '../content'

export async function compareRefs() {
  const posts = content.collection('posts')
  const [draft, published] = await Promise.all([posts.raw('hello', { ref: 'draft' }), posts.raw('hello')])
  return draft?.text === published?.text
}
```

A collection is also a read-only [Collection](/docs/source/server-api) over its published documents. It has no access rule, so add one before you serve it: `defineCollectionHandler({ ...posts, access: 'public' })` serves published lists with field filters to anyone. Export the same object from `server/collections/` to get the generated route. Without `access` or `authorize`, the handler throws `SOURCE_COLLECTION_ACCESS_REQUIRED`.

### Save and remove

```ts fragment
const posts = content.collection('posts')
const draft = await posts.get('hello', { ref: 'draft' })
await posts.save('hello', { data: { title: 'Hello', date: '2026-10-14', tags: ['vue'] }, body: '# Hello' }, {
  ifDigest: draft?.digest ?? null,
  message: 'Rewrite the intro',
  metadata: { author: user.id },
})
await posts.remove('old-post')
```

| Option | Behavior |
| --- | --- |
| `ifDigest` | The `draft` digest you edited. `null` requires that the document does not exist yet. Omit it to overwrite the draft. |
| `ifPublishedDigest` | The `published` digest you reviewed, or `null` if absent. On the GitHub store, it replaces the document's publish base after you reapply your edit to the published version. A changed published ref refuses the save. `ifDigest` still protects the draft on its own. |
| `ifBaseDigest` | In a tenant, the digest of the [base document](/docs/cms/configure#base-documents-in-every-tenant) you reviewed, such as the `base` of a `rebase()` conflict. The save records it as the base of the override. A changed base document refuses the save. |
| `message` | Revision message. Defaults to one such as `Save posts/hello`. |
| `metadata` | JSON-safe revision metadata, such as the author. Content reserves the `content` key. |
| `session` | The caller's [session](/docs/content/editing-together) token. Its own edit lease does not block the write, which renews it. |
| `lease` | `'override'` writes even while another session holds the edit lease. Without it, the write fails with `CONTENT_LEASE_HELD`. |

Saving content equal to the draft keeps the draft revision, unless you pass `ifPublishedDigest` to record a reviewed base. A first save on an empty draft starts it from `published`, so no published file is lost.

### Rename

```ts fragment
const draft = await posts.get('old-id', { ref: 'draft' })
const moved = await posts.rename('old-id', 'new-id', { ifDigest: draft?.digest })
```

`rename()` commits one `draft` revision that adds the new path and deletes the old one, and returns the document at its new id. In a collection with [locales](/docs/content/configure#locales), it moves every locale, and a translation's `derivedFrom` points at the moved source file. It takes `ifDigest`, `message`, `metadata`, `session`, and `lease` like `save()`; `ifDigest` is the source locale draft digest. It throws `CONTENT_RENAME_TARGET_EXISTS` when the draft has `to` in any locale, `CONTENT_RENAME_SCHEDULED` while a schedule for `id` is pending or overdue, and `CONTENT_NOT_FOUND` when the draft has no `id`.

The revision metadata lists the new id with `renamedFrom`. Until the next publish, `status()` gives the new id `renamedFrom` and the old id `renamedTo`. When `publish()` includes both changes in one locale, it returns the new id with `renamedFrom`. `content.revisions(collection, to)` follows the rename and also lists the revisions of the old id. Use the new id to read or restore an earlier version. The read returns the document as it was stored then. The restore saves it to the new draft path.

### Conflicts

If another save moved the draft head, Content commits again on the new head. It fails with `WORKSPACE_CONFLICT` only when `ifDigest` no longer matches. `details` has `collection`, `id`, `path`, `ref: 'draft'`, `expected`, and `actual`. Reload, merge, and save with the new digest. With `ifPublishedDigest`, the published version must also match and stay at the checked revision until the commit, else the conflict names the published ref.

### Status

| `state` | Meaning |
| --- | --- |
| `draft` | Saved, never published. |
| `published` | The draft and the published version match. |
| `changed` | Published, with unpublished draft changes. |
| `deleted` | Removed from the draft, still published until the next `publish()`. |

`status(id)` returns `{ collection, id, state, draft, published, issues?, schedule?, conflict? }`. `issues` counts the draft's field issues. `draft` and `published` are the digests on each ref, or `null`. `schedule` is the document's [scheduled publish](/docs/content/scheduling#statuses), if any. It returns `null` when the document is on neither ref. An empty draft mirrors `published`, so before the first save `draft` equals `published`.

In a collection with [locales](/docs/content/configure#locales), `status()` and `status(id)` compare the source locale, and each entry has `locale` and `translations`, such as `{ es: 'stale', fr: 'missing' }`. Pass `{ locale }` to compare another locale: `status({ locale: 'es' })` or `status('guide', { locale: 'es' })`.

On the [GitHub store](/docs/cms/configure#github-store), `conflict: { base }` marks a document that both the draft and the published branch changed since the draft took it, for example with a Git commit. `base` is the digest the draft started from. `publish()` refuses the document until a save with `ifPublishedDigest` records the reviewed published version. `status()` shows it before anyone publishes.

### References

Fields made with [`reference()`](/docs/content/configure#references) store ids. Three methods read the links between documents. Each one takes `{ ref }`. Without it, they read the same ref as `get()`: `published`, or the draft in a [preview](#preview).

```ts fragment
await content.references('posts', 'hello')
// [{ field: 'author', collection: 'authors', id: 'ada', missing: false }]
await content.usedIn('authors', 'ada')
// [{ collection: 'posts', id: 'hello', field: 'author' }]
await content.missingReferences({ collection: 'posts' })
// [{ collection: 'posts', id: 'hello', field: 'author', target: { collection: 'authors', id: 'grace' } }]
```

- `references(collection, id)` reads one document and checks that each id it references exists. It returns `[]` when the document does not exist.
- `usedIn(collection, id)` lists the documents that reference this one. The id must match exactly.
- `missingReferences({ collection? })` lists the references whose target does not exist, in all collections or in one.

`usedIn()` and `missingReferences()` scan stored translations as well as source versions. A result from a localized collection includes the referring version's `locale`; fallbacks aren't counted again. A target id exists if it has a readable stored version in any locale on the selected ref.

Content keeps no index of references. `usedIn()` lists every document of each collection that has a reference to the target collection, one page of 1,000 at a time, so its cost grows with the size of those collections. `missingReferences()` lists the target collections too. Content caches file texts by digest, so a later call reads fewer files from the store. `status`, `get`, and `publish --dry-run` in the CLI call these methods.

The `published` ref leaves out documents with field issues, so on `published`, `usedIn()` does not see them.

### Publish

```ts [server/utils/publish.ts]
import content from '../content'

export async function publishAll() {
  await content.publish({ collection: 'posts', ids: ['hello'], message: 'Publish hello' })
  await content.publish()
}
```

| Option | Behavior |
| --- | --- |
| `collection` | Publish one collection. Omit to publish every collection. |
| `ids` | Publish only these documents. Requires `collection`. An id that exists on neither ref throws `CONTENT_NOT_FOUND`. |
| `expect` | `[{ collection, id, locale?, digest }]`: publish exactly these documents, and only if each draft digest still matches. `digest: null` expects the document deleted on the draft. Omit `id` for a singleton. `locale` defaults to the source locale of a collection with [locales](/docs/content/configure#locales). Cannot be combined with `collection` or `ids`. See [Publish what was reviewed](#publish-what-was-reviewed). |
| `ifHead` | The value of `head('published')` you reviewed, or `null` before the first publish. In a tenant with base documents it also changes when the base publishes. A different head throws `WORKSPACE_CONFLICT` with `details.ref` set to `published`. Without it, a concurrent publish is retried on the new head. |
| `message`, `metadata` | Revision message and JSON-safe metadata. |

`publish()` returns `{ revision, documents }`. `documents` lists each change as `{ collection, id, change }` with `add`, `update`, or `delete`, and `locale` in a collection with locales. Without `expect`, a collection with locales publishes every locale. `revision` is `null` when nothing differed from the draft. Files outside the collection paths are not published. With the [`invalidate` option](/docs/cms/configure#drop-cached-pages-on-publish), the result also has `cache: { dropped, failed }`, the cache tags that the publish dropped and the ones it could not, plus a `warning` with the code `CONTENT_INVALIDATE_FAILED` when `failed` is not empty. `content.publish` in the CLI and MCP reports "Dropped N cache tags" and lists them.

### Publish what was reviewed

`collection` and `ids` publish whatever the draft holds when `publish()` runs. A draft saved after a confirmation or approval would go out unreviewed. Confirm and approve flows must use `expect`: capture the draft digests the person saw, and pass them back.

```ts [server/utils/publish-reviewed.ts]
import content from '../content'

export async function publishReviewed() {
  const reviewed = (await content.collection('posts').status())
    .filter(document => document.state !== 'published')
    .map(({ collection, id, draft }) => ({ collection, id, digest: draft }))

  // ...show the changes and wait for confirmation or approval...

  await content.publish({ expect: reviewed, message: 'Publish reviewed posts' })
}
```

If any draft digest differs, `publish({ expect })` publishes nothing and throws `WORKSPACE_CONFLICT`. `details` is `{ ref: 'draft', documents }`, with one `{ collection, id, expected, actual }` per mismatch, where `actual` is the current digest or `null` if deleted. Review them and publish with the new digests. A draft that matches `published` is skipped. A concurrent publish of other documents retries and checks `expect` again. Add `ifHead` to reject any other publish.

### Refresh an open page

With the default Blob + Database store, editors can save drafts and publish without Git or a rebuild. A page that reads Content at request time sees the change on the next request. To update a page that is already open, mount this route in a server that supports streaming.

```ts [server/api/changes.get.ts]
import { defineContentChangesHandler } from 'vite-hub/content'
import content from '../content'

export default defineContentChangesHandler(content)
```

Open an `EventSource` in the browser. Refresh the data your page renders when the server sends `refresh`. This Nuxt page uses the `posts` key for `useAsyncData`.

```ts [app/pages/posts.vue] fragment
let changes: EventSource | undefined
onMounted(() => {
  changes = new EventSource('/api/changes')
  changes.onmessage = () => refreshNuxtData('posts')
})
onBeforeUnmount(() => changes?.close())
```

The stream sends a refresh notice when it opens and when the current view changes. A slow client can receive one notice for several changes. A normal request follows publishes. A [preview cookie](/docs/content/preview) follows draft saves, renames, restores and deletions. A query parameter cannot select drafts. A failed save, an unchanged document or a pending pull request sends no message. The stream carries no document data.

The route uses the same read policy and `user` option as `defineContentHandler()`. It returns 404 with `route: false` or without editable collections. Each connection closes after one minute. The browser reconnects, so the server checks access again and the page catches up on missed changes.

For your own transport, call `const stop = content.onChange('published', listener)` on the server. Call `stop()` when the listener is no longer needed. Use `'draft'` only for authorized previews. The listener receives the new revision ID once per change, even when a publish includes several documents.

Both APIs notify listeners in the same Content runtime. With multiple instances or changes from outside the runtime, use `content.head('published')` to check for a new revision or relay changes through a shared service. A prerendered page still needs a runtime data fetch to replace its static copy.

### Revisions

```ts [server/utils/restore-post.ts]
import content from '../content'

export async function restorePreviousVersion() {
  const { revisions, cursor } = await content.revisions('posts', 'hello', { limit: 10 })
  const earlier = await content.collection('posts').get('hello', { revision: revisions[1].id })
  await content.collection('posts').restore('hello', revisions[1].id)
  return { earlier, cursor }
}
```

`revisions()` reads `draft` by default. Pass `ref: 'published'` for publishes. Each item is a Workspace revision with `id`, `createdAt`, `message`, and `metadata`. Content records `metadata.content.action` and `metadata.content.documents` on its own commits, and lists only those. One call scans at most 1,000 revisions and returns a `cursor` to continue.

Omit the document to list recent changes in all collections, for an activity feed. `metadata.content.documents` lists each revision's documents:

```ts [server/utils/activity.ts]
import content from '../content'

export async function recentPublishes() {
  const { revisions } = await content.revisions({ ref: 'published', limit: 20 })
  return revisions
}
```

### Access

```ts [server/api/posts/publish.post.ts]
import { defineEventHandler, HTTPError } from 'vite-hub/server'
import { withAuth } from 'vite-hub/auth/server'
import content from '../../content'

export default defineEventHandler(
  withAuth(async (event, { user }) => {
    if (!await content.can({ user, collection: 'posts', action: 'publish' }))
      throw new HTTPError({ status: 403 })
    return await content.publish({ collection: 'posts' })
  }),
)
```

`can()` runs [`defineContent({ authorize })`](/docs/content/configure#access), and returns `false` without a policy. Pass the signed-in Auth user as `user`, or omit it for `null`. When acting for an Agent, also pass the Invocation's `actor`:

```ts fragment
await content.can({ user: authUser, actor, collection: 'posts', action: 'write', id: 'hello' })
```

An unknown collection throws `CONTENT_COLLECTION_UNKNOWN`. A `user` that is not an object or `null`, or an `actor` without `id`, throws `CONTENT_CAN_INPUT_INVALID`.

### Tenants

```ts [server/utils/tenant-posts.ts]
import content from '../content'

export async function tenantPosts(site: string) {
  const posts = content.tenant(site).collection('posts')
  await posts.save('hello', { data: { title: 'Hello' }, body: '# Hello' })
  return { posts: await posts.list(), tenants: await content.tenants.list() }
}
```

`content.tenant(id)` returns the runtime of one tenant: `collection()`, `publish()`, `schedule()`, `revisions()`, `sessions`, `can()`, and the other methods of this section, and the reads `get()`, `list()`, `query()`, `search()`, `searchSections()`, `navigation()`, `manifest()`, `stat()`, `from()`, `getSource()`, `instances`, `cache`, `sitemap()`, `rss()`, `llms()`, `markdown()`, `hasMarkdown()`, `pages()`, `page()`, `history()`, `check()`, and `tags()`. `content.base` is the same runtime for the content without a tenant. `tenant` is the id, or `null` on `content.base`.

`await content.forRequest(request)` returns the runtime of the tenant that `tenants.resolve` gives `request`: `content.tenant(id)`, or `content.base` for `null`. It calls `resolve` once per request. Inside a request that ViteHub serves, it returns the tenant of that request. Without `resolve`, it throws `CONTENT_TENANT_REQUIRED`. See [The tenant of a request](/docs/cms/tenants#the-tenant-of-a-request).

With `tenants`, `content` itself has none of these methods: a call such as `content.list()` is a type error and throws `CONTENT_TENANT_REQUIRED`. Without `tenants`, `content` has all of them, and `content.base` is the same content. Without `tenants`, passing a tenant id to `content.tenant(id)` or an operation throws `CONTENT_TENANTS_UNDEFINED`.

`content.tenants.list()` returns the ids of the tenants that have a save, sorted. `content.tenants.remove(id)` deletes a tenant and its history. A removed id cannot be used again: a later save in it throws `WORKSPACE_NOT_FOUND`. A bad id throws `CONTENT_TENANT_ID_INVALID`. See [Tenants](/docs/cms/tenants) for the setup.

`content.publishDue()` of an app with `tenants` publishes the due schedules of the base content and of every tenant that has one, so it also works outside a request. See [Scheduled publishing](/docs/content/scheduling).

### Comark refs

`content.getSource('posts')` is the collection's Comark Source over `published`. `getSource('posts').withRef('draft')` reads the draft. Only `draft` and `published` work.

### Preview

```ts fragment
await content.preview.enable(event, { maxAge: 900 }) // sets the cookie: { setCookie, expiresAt }
content.preview.disable(event)                       // clears it
await content.preview.run(event, () => posts.get('hello')) // draft when the event has a valid cookie
content.preview.active()                             // true with a valid preview cookie
await content.preview.sign({ collection: 'posts', id: 'hello', maxAge: 900 }) // a preview frame token for one document
content.preview.frame()                              // { collection, id, document? } in a preview frame
```

With a valid preview cookie, every Content read above uses `draft`. A preview frame reads its one document's draft through collection `get()` and `list()`, and `published` everywhere else. `?vitehub-content-published` reads `published` even with the cookie. See [Draft preview](/docs/content/preview) for the signing key, cookie, and caching.

## Field addresses

`contentField()` returns the `data-content-field` attribute for the element that renders a field. Page tools read it to find the document and field behind the text. [Comments](/docs/comments/configure#mark-content-fields) uses it to edit text in place and save a draft.

```vue
<h1 v-bind="contentField('about', 'hero.title')">{{ about.hero.title }}</h1>
<span v-bind="contentField('customers', customer.id, 'name')">{{ customer.data.name }}</span>
```

The address is `<collection>[:<id>]#<field.path>`, such as `about#hero.title` for a singleton or `customers:acme#name` for a document. `formatContentField()` throws [`CONTENT_FIELD_ADDRESS_INVALID`](/docs/content/diagnostics/content_field_address_invalid) for a name or path the format cannot hold. `parseContentField()` returns `{ collection, id?, field }`, or `undefined`.
