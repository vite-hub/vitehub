---
title: CMS configuration
description: "Choose the Database, Blob store, and Workspace of the content store, keep documents in GitHub, publish through pull requests, and decide who may edit."
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

`collections` without a `workspace` use the default store: Blob and Database. It needs no options. Set `store` to pick another Database, Blob store, or Workspace name, or the GitHub store:

```ts [server/content.ts] fragment
import { defineContent } from 'vite-hub/content'

export default defineContent({
  store: { database: 'content', blob: 'media', workspace: 'site' },
  collections: { posts },
})
```

## Options

`store` is a plain object. Each key is optional.

| Option | Default | Description |
| --- | --- | --- |
| `database` | The Database named `default`, else the only Database, else a `default` Database that ViteHub adds | Database that gets the history tables and the editor sessions table. Required when the app has several Databases and none is named `default`. |
| `blob` | `default` | Blob store for file contents. Not for the GitHub store. |
| `workspace` | `content` | Name and store identity of the Workspace. It must not match a Workspace in `server/workspaces/`. |
| `type` | `github` with `repo`, else `blob-database` | Where documents live. `github` keeps them in a repository ([GitHub store](#github-store)). Set it only for a GitHub store without `repo`. |
| `repo` | `VITEHUB_WORKSPACE_GITHUB_REPOSITORY` | GitHub store: the repository, as `owner/name`. Setting it picks the GitHub store. |
| `branch` | `main` | GitHub store: the published branch. `content.publish()` commits here. |
| `draftBranch` | `vitehub/content` | GitHub store: the draft branch. The first save creates it from `branch`. It must differ from `branch`. |
| `root` | `''` | GitHub store: the repository folder that collection paths start from. `''` is the root. |
| `publish` | `commit` | GitHub store: how a publish reaches `branch`. `commit` commits to it. `pr` opens a pull request ([Pull request mode](#pull-request-mode)). |

The build reads `server/content.ts` without running it, so write `store` as an object of literal values. The [Server API](/docs/cms/server-api#option-values) lists the accepted values.

`store` and a top-level `workspace` together are an error. Use `workspace` when the app keeps its own [Workspace with retained history](/docs/content/configure#document-collections). Then ViteHub adds no store.

## Turn the features on

ViteHub needs no settings for the store. When `@vite-hub/cms` is installed and `server/content.ts` has `collections` without a `workspace`, ViteHub turns on `workspace`, `database`, and `blob` if you left them unset. `vitehub add content` installs the package. The GitHub store needs no Blob.

A setting you pass wins. `blob: { stores: { media: ... } }` configures Blob. `workspace: false` keeps Workspace off and fails the build with [`CONTENT_B0002`](/docs/cms/limits-and-errors#errors).

## What the store adds

| Piece | Value | Inspect it |
| --- | --- | --- |
| Workspace | `content`, on the [Blob + Database Store](/docs/workspace/stores#blob-database-store) with workspace identity `content` | `vitehub inspect definitions` and the Console Workspaces section list it as added by `@vite-hub/cms/vite`. The generated module is `.vitehub/content/workspace.mjs`. |
| Database | Only when the app has no Database Definition: the implicit `default` Database. Its migrations go to `server/databases/default/migrations/`, where `server/databases/default.ts` would keep them. | `vitehub inspect definitions --kind database` lists it with `Definition: Implicit` and names `@vite-hub/cms/vite` as a plugin that needs it. |
| Database tables | `workspaceHistorySchema` from `vite-hub/workspace/blob-database` and `contentSessionsSchema` from `vite-hub/content/database`, added to the `default` Database or the only Database | `vitehub inspect` and the Console Database section show a `Contributed tables` field. |
| Features | `workspace`, `database`, and `blob`, when the ViteHub options leave them unset | The `@vite-hub/workspace/vite`, `@vite-hub/database/vite`, and `@vite-hub/blob/vite` plugins are in the resolved Vite config. |
| Blob store | `default` | Files live under `vitehub/workspace-history/` in that store. |
| `defineContent()` | The Workspace `content`, or the name in `store.workspace` | `content.collection(name)` reads and writes that Workspace. `vitehub inspect definitions --kind cms` shows what decides access. |

The collections work as in [Document collections](/docs/content/configure#document-collections): saves go to the `draft` ref, `publish()` copies documents to `published`, and `/api/content/**` serves only published documents.

## Access

Set `authorize: cmsContentAuthorize` from `vite-hub/cms/access` to use the CMS roles. Install the Better Auth `admin` plugin with `admin(cmsAccess)` from the same import, and give each user a role: `viewer`, `commenter`, `editor`, or `publisher`. `admin` can do everything. `user`, the role of new users, can do nothing. Without `authorize`, every action is denied. [Roles and access](/docs/cms/access) explains the setup.

```ts [server/content.ts] fragment
import { cmsContentAuthorize } from 'vite-hub/cms/access'

export default defineContent({
  authorize: cmsContentAuthorize,
  collections: { posts },
})
```

The [Console editor](/docs/content/console) and the [Content Agent Capability](/docs/content/agent-capability) check access through `content.can()`. To use your own policy instead, write your own `authorize`:

```ts [server/content.ts] fragment
export default defineContent({
  collections: { posts },
  // Everyone reads /api/content/**. Editors do everything. Other signed-in users read drafts.
  authorize: ({ user, action }) => action === 'read' || user?.role === 'editor' || (action === 'read-draft' && Boolean(user)),
})
```

`action` is `read` for a request to `/api/content/**`, `read-draft` for drafts, `write` for save, remove, and restore, or `publish`. With a policy, `/api/content/**` serves only the requests that it allows for `read`. The CMS roles allow `read` only to users with a role, so a site whose visitors read `/api/content/**` sets `access: 'public'`. The roles still decide `read-draft`, `write`, and `publish`.

- [Access](/docs/content/configure#access) lists every field that `authorize` gets, and shows how to give Agents less access than their user.
- [Give editors only the Content section](/docs/content/console#give-editors-only-the-content-section) keeps editors out of other Console sections.

## Tenants

Set `tenants` to keep separate content for each customer of one app. Each tenant has its own files, history, schedules, and editor sessions in the same Blob store and Database. Every read and write names its tenant: `content.tenant(id)` opens one tenant, and `content.base` opens the content without a tenant.

```ts [server/content.ts] fragment
export default defineContent({
  tenants: true,
  collections: { posts },
})
```

```ts [server/api/sites/[site]/posts.get.ts]
import { defineEventHandler, getRouterParam } from 'vite-hub/server'
import content from '../../../content'

export default defineEventHandler(event =>
  content.tenant(getRouterParam(event, 'site')!).collection('posts').list(),
)
```

- **Blob + Database store only.** The GitHub store has one repository for all content, so `tenants` with `repo` throws `CONTENT_TENANTS_STORE_UNSUPPORTED`.
- **A tenant starts empty.** `seed` fills only the base content, the content without a tenant. A tenant gets no files from `seed` or from the base, except in collections with `tenants: 'override'`. Reading a tenant that has no saves adds no rows.
- **`content` has no reads or writes.** With `tenants`, `content.collection()`, `content.list()`, `content.sitemap()`, and the other calls that depend on a tenant are type errors, and they throw `CONTENT_TENANT_REQUIRED`. `content.tenant(id)` and `content.base` have them. `content` keeps `sources`, `seo`, `robots`, `preview`, `route`, `access`, `live`, `hasPolicy`, `tenants`, and `dispose`.
- **Tenant ids** are 1 to 63 lower-case letters, digits, dots, and dashes, as in `acme.example-1`. They start and end with a letter or digit and have no `..`. Other ids throw `CONTENT_TENANT_ID_INVALID`.

`authorize` and `authorizeDraftRender` get the `tenant` of the call, or `null` for the base. [Tenants](/docs/content/server-api#tenants) lists the runtime API.

### The tenant of a request

Set `tenants.resolve` to serve each site from its own tenant. It maps a request to a tenant id, or to `null` for the base content. Content reads no host, header, or path itself:

```ts [server/content.ts] fragment
export default defineContent({
  tenants: {
    resolve: ({ request }) => new URL(request.url).hostname.split('.')[0] ?? null,
  },
  collections: { posts },
})
```

ViteHub calls `resolve` once per request and serves `/api/content/**`, preview, the sitemap, and its other routes from that tenant. Write `tenants` inline in `defineContent()`, so ViteHub sees it when it builds the app.

In your own code, `await content.forRequest(request)` returns the runtime of the tenant of a request. It is the same runtime as `content.tenant(id)`, or `content.base` when `resolve` returns `null`:

```ts [server/api/posts.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import content from '../content'

export default defineEventHandler(async (event) => {
  const site = await content.forRequest(event.req)
  return site.collection('posts').list()
})
```

A cached function takes the tenant id as an argument, so the id is part of the cache key:

```ts [server/utils/post.ts]
import { defineCachedFunction } from 'vite-hub/cache'
import content from '../content'

export const getPost = defineCachedFunction(
  (tenant: string, id: string) => content.tenant(tenant).collection('posts').get(id),
  { maxAge: 3600, getKey: (tenant: string, id: string) => `${tenant}:${id}`, tags: (tenant: string, id: string) => content.tenant(tenant).tags('posts', id) },
)
```

A Queue job or a Schedule has no request, so it gets the tenant id in its payload:

```ts [server/queues/welcome-post.ts]
import { defineQueue } from 'vite-hub/queue'
import content from '../content'

export default defineQueue<{ tenant: string }>({
  run: ({ payload }) => content.tenant(payload.tenant).collection('posts').save('welcome', { data: { title: 'Welcome' } }),
})
```

- **Inside a request that ViteHub serves, `forRequest()` returns the tenant of that request**, whatever request you pass. Without `resolve`, it throws `CONTENT_TENANT_REQUIRED`.
- **A read names one tenant.** In a preview of one tenant, a read of another tenant or of the base returns published content, never the drafts of the preview.
- **Previews stay on their tenant.** A preview frame or a share link signed on one tenant gets 403 with `CONTENT_TENANT_MISMATCH` on another tenant or on the base content, and a base one on a tenant. A preview cookie of another tenant counts as no cookie, so the request reads published content.
- **An invalid id** from `resolve` answers 400 with `CONTENT_TENANT_ID_INVALID`.
- **Live rooms stay in their tenant.** Editors of one tenant co-edit a document in one room. The server picks the room from the request's tenant, so the same document of another tenant is a separate room, and a room of another tenant gets 403 with `CONTENT_TENANT_MISMATCH`.

### Base documents in every tenant

Set `tenants: 'override'` on a collection to give every tenant the published documents of the base content. A tenant reads each base document until it saves its own at the same path:

```ts [server/content.ts] fragment
export default defineContent({
  tenants: { resolve: ({ request }) => request.headers.get('x-site') },
  collections: {
    pages: documents({ path: 'pages/*.md', fields: { title: z.string() }, tenants: 'override' }),
  },
})
```

- **Reads merge.** Inside a tenant, `list()`, `get()`, `resolve()`, search, and `/api/content/**` return the base document unless the tenant has one at the same path. A document only the tenant has is its own.
- **A save overrides.** Saving a base document in a tenant writes the whole document to the tenant's draft. `ifDigest` takes the base digest. The file records the base digest it started from in its metadata `base`, and a publish keeps it.
- **`remove()` hides.** Removing a base document in a tenant hides it for that tenant only, as an empty file with the metadata `hidden`. It does not go to the trash. If the base deletes the document, the hide waits: it applies again when the base brings the document back. Removing an override drops it and hides the base document too. Calling `rebase()` on a hidden document throws `CONTENT_OVERRIDE_HIDDEN`. Revert it first.
- **`revert()` shows the base again.** `revert(id)` drops the tenant's override or hide from its draft and returns the base document.
- **`rebase()` takes base changes.** The override keeps winning when the base changes. `rebase(id)` merges the base changes since the override started into it: fields one by one, a Markdown body word by word. When both sides changed the same field or words, it returns `{ conflicts, base }`, such as `[{ field: 'title' }]` or `[{ body: true }]`, and saves nothing. Otherwise it saves the merge to the draft and returns `{ document }`.
- **`ifBaseDigest` settles a conflict.** Save the text you decided on with `save(id, input, { ifBaseDigest: base })`. The override then counts as up to date with that base version, so the next `rebase()` does not report the same conflict. If the base changed again, the save throws `WORKSPACE_CONFLICT`.
- **Each one is a draft commit.** A hide, an override, a revert, and a rebase publish and roll back like any other edit. `publish()` names each change as readers see it: a published hide is a `delete`, and a published revert is an `update`, or an `add` after a hide.
- **Checks and heads see base documents.** Inside a tenant, `head()` names the tenant's merged revision, and `list({ revision })` and `check()` read it, base documents included. It changes when the tenant or the base publishes.
- **`status()` names the origin.** Inside a tenant, each document of the collection has `origin`: `base`, `override`, or `own`, and `hidden`. A base document also has `base: { digest, changed }`: the base digest that the override or hide started from, and whether the base changed since. A published hide has `state: 'published'` with `draft` and `published` both `null`.
- **A base publish reaches every tenant.** Tenants read the new base documents on their next read. Content does not loop over tenants.
- **Seed files follow the repository.** A changed seed file of the collection reaches the base, and so every tenant that does not override it, on the next deploy. A seed file deleted from the repository leaves the base on the next deploy. An editor's change or deletion of the base file stays.
- **Operations, the CLI, MCP, and the Console act on the request's tenant.** `content.revert` and `content.rebase` run `revert()` and `rebase()`, and `content.rebase` returns the clashes as `conflicts` with the `base` digest, which `content.save` takes as `ifBaseDigest`. `content.status`, `content.list`, and the Console show `origin`, `hidden`, and whether the base changed. `content.remove` on a base document returns `hidden: true`. See [the CLI](/docs/content/cli#base-documents-in-a-tenant).
- **`tenants` is required.** `tenants: 'override'` without `tenants` in `defineContent()` throws `CONTENT_OVERRIDES_TENANTS_REQUIRED`.

## GitHub store

Set `repo` to keep documents in a Git repository instead of Blob and the Database. Published content and drafts live on separate branches, and a publish is a commit. Use this store when someone edits content files in a checkout, so local and online edits meet in Git. Without `repo`, the Blob + Database store holds the content, not the files on collection paths. It needs no GitHub access.

```ts [server/content.ts]
import { z } from 'zod'
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'

export default defineContent({
  store: {
    repo: 'acme/docs',
    branch: 'main',
    draftBranch: 'vitehub/content',
    root: '',
    publish: 'commit',
  },
  collections: {
    posts: documents({ path: 'content/posts/**/*.md', fields: { title: z.string() } }),
  },
})
```

Set `VITEHUB_GITHUB_TOKEN` to a token that can read and write the repository. ViteHub reads it at the first request, not at build time. To keep the store off your personal rate limit, use a GitHub App instead: set `VITEHUB_GITHUB_APP_ID` and `VITEHUB_GITHUB_PRIVATE_KEY` ([GitHub Store](/docs/workspace/stores#github-store)).

- `repo`, `branch`, `draftBranch`, `root`, and `publish` work only with the GitHub store. `blob` does not.
- Set `type: 'github'` without `repo` only when the repository comes from `VITEHUB_WORKSPACE_GITHUB_REPOSITORY`.
- The store comes only from these options, never from the environment, so every build reads content from the same place.

### What is stored where

| What | Where |
| --- | --- |
| Published documents | Files on `branch`, at the paths of your collections. |
| Drafts | Files on `draftBranch`. A save is one commit there. |
| Revisions and history | Commits. The commit message holds the Content metadata as a `Vitehub-Metadata:` line. Each draft commit also lists `bases`: for each document the draft changed, its digest when the draft first changed it. About 600 unpublished changed documents fit in the 64 KiB metadata limit. |
| Digests | Git blob shas. `ifDigest` and `publish({ expect })` use them. |
| Editor sessions and leases | The Database table `vitehub_content_sessions`. |
| Schedules | Not supported. |

ViteHub adds `contentSessionsSchema` to the Database, but not `workspaceHistorySchema`. It needs Workspace and Database, and no Blob. ViteHub generates the Content Workspace with the `github` store, `refs: { published: branch, draft: draftBranch }`, and your Database.

### Reads on serverless hosts

A Content read asks GitHub only for what changed. Branch heads are revalidated with their ETag, and GitHub does not count a `304 Not Modified` against the rate limit. Answers for a commit sha never change, so with [KV](/docs/kv) enabled they stay in KV for 7 days, and a new server instance, such as a new Cloudflare Worker isolate, reads them there ([GitHub Store](/docs/workspace/stores#github-store)). When Content needs many documents of one commit, for example to count issues, it reads one archive of the commit. `updatedAt` walks the branch history only for the documents that a read returns.

On a Worker that just started, with KV, the Console overview of a repository with 413 documents and 450 commits sends 3 GitHub requests. Without KV, it sends 19. Enable KV on Cloudflare Workers and other hosts that start new server instances often.

### Commit mode

- **First save.** The first save of a document creates `draftBranch` from `branch` in the same commit, with no seed commit. Until then, the draft is the published content.
- **Save and remove.** Each is one commit on `draftBranch` that changes one file. A busy draft branch is retried.
- **Draft sync.** Before a write or publish, if `branch` moved since the last merge, Content merges `branch` into `draftBranch`. It uses the GitHub Merges API on a temporary branch, checks the merged files against the Workspace write policy, updates `draftBranch`, and deletes the temporary branch. Reads do not merge.
  - Documents the draft did not change arrive as they are. For a document both sides changed, Git keeps both edits when they touch different lines.
  - If the same lines changed, Content merges the document itself: fields one by one, and the Markdown body word by word. Edits to different fields, or to different words of one paragraph, merge into the draft, which then builds on the `branch` version. A person still sees the result before it is published.
  - A field or words that both sides changed differently, or a delete against an edit, keep the draft's version of that document.
  - When `branch` holds a version the draft once had (its own publish, merged, squashed, or rebased), the draft's newer text wins with no conflict. Otherwise the document is marked as changed on both sides, and `publish()` refuses it.
  - The merge commit records the `branch` revision it brought in. If GitHub or the write policy refuses the merge (permissions, a missing branch, rate limits, or a denied file change), the sync is skipped with one warning and the write continues.
- **Publish.** `content.publish()` copies the documents the draft changed to `branch` in one commit. The commit checks that `draftBranch` did not move. Other repository files stay as they are, and so do documents changed or added only on `branch`.
- **Other files.** The generated Workspace denies every write outside the collection paths, for any `root`. Agents and raw history commits cannot change `package.json` or other files. `main` and `draftBranch` can be written only as `published` and `draft`. With a `root` folder, the Workspace reads and writes only in that folder.

You cannot publish a document that the draft and `branch` both changed until someone reviews the `branch` version ([Changed on both sides](/docs/cms/limits-and-errors#changed-on-both-sides)).

### Pull request mode

With `publish: 'pr'`, `content.publish()` does not touch `branch`. It checks the documents with the commit mode rules (only what the draft changed, whole publish refused on a conflict), then:

1. creates `vitehub/publish/<draft7>-<timestamp>-<uuid>` from the head of `branch` (`<draft7>` is the first 7 characters of the draft revision), and commits the changes there;
2. opens a pull request from that branch into `branch`;
3. returns `{ revision, documents, pullRequest: { number, url }, pending: true }`. `revision` is the commit on the publish branch. With [`previews: true`](/docs/content/preview#branch-commit-and-pull-request-previews) and a `github()` Source of the same repository, it also returns `previews: [{ collection, id, url, expiresAt }]`: a `/pr/<number>/<url>` link for each document with a `url`. Publish branches are private, so each link has a signed token that works for one hour.

`onPublish` listeners and Comark source refreshes run when `branch` changes, so not for a pending publish. Until the pull request merges, `status()` keeps the document state (`draft` or `changed`) and adds `pullRequest: { number, url }`. When `branch` has the bytes of the publish branch, the document is `published` and the link goes away. A pull request closed without a merge shows nothing, and the draft keeps the change. The Console shows the link in the publish message, or "Open preview" when it has a preview link that it can open, and `vitehub content publish` prints both.

It is a normal pull request: review it, wait for checks, and merge it any way. Merge commits, squashes, and rebases all work. If the draft changed since, it keeps its newer text. The token needs permission to create branches and pull requests.

- **One pull request per document.** You cannot publish a document that an open publish pull request already covers. `publish()` throws `CONTENT_R0017` with the link. Merge or close it first. For publishes from several instances at once, read [Pull request reservations](/docs/cms/limits-and-errors#pull-request-reservations).
- **A refused pull request leaves nothing behind.** If GitHub refuses to open it, Content deletes the publish branch and throws GitHub's reason.
- **Publish branches.** Content never deletes a branch after it opens the pull request. Turn on "Automatically delete head branches" in the repository settings, or delete them yourself. `status()` finds pending documents from the `vitehub/publish/` branches and their open pull requests, not from commit messages, so a pull request with a rewritten commit still shows.

## Drop cached pages on publish

Pass `invalidate` to `defineContent()`, so a publish drops the cached functions and handlers that show the published documents. Use `invalidateTag` from `vite-hub/cache`.

```ts [server/content.ts] fragment
import { invalidateTag } from "vite-hub/cache"

export default defineContent({
  collections: { posts },
  invalidate: invalidateTag,
})
```

After a publish commit, Content calls `invalidate` with the collection tag and one tag per published document, 100 tags at a time. A rename drops both ids, and a published deletion drops the document tag. A scheduled publish goes through `publish()`, so it drops tags too. If a call throws, Content tries that batch once more. If it fails again, the publish stays a success, Content logs `CONTENT_INVALIDATE_FAILED`, and `result.cache.failed` lists the tags of the batches that are still cached. The Console document action does not show `result.cache`, so a failure there only reaches the log. Put the tags on the cache with [`content.tags()`](/docs/content/server-api#cache-tags), and read the [limits](/docs/guides/cache-server-results#drop-cached-entries-when-content-is-published).

With [pull request mode](#pull-request-mode), nothing is published until the merge. The tags drop when an instance that has already read the collection through `content.get()`, `content.list()`, `content.query()` or the content routes sees the new `branch` head: the collection tag and the tag of each document the merge changed. This also covers other server instances and a push to the branch outside `publish()`. It needs such a read: a site that only serves cached pages drops nothing until one happens, and a new instance has nothing to compare with. If the call fails there, Content logs `CONTENT_INVALIDATE_FAILED` and does not retry. A collection with no changed document drops nothing.

## Take over the Database

To set the Database yourself, for example its connection URL or Cloudflare D1 options, add `server/databases/default.ts`. The store's tables then go to your Definition instead of the implicit `default` Database. It keeps `server/databases/default/migrations/`, so existing migrations still apply.

```ts [server/databases/default.ts]
import { defineDatabase } from 'vite-hub/database'

export default defineDatabase({ schema: {} })
```

## Import existing Markdown

With the Blob + Database store, the Workspace keeps the only copy of each document. Markdown files left in the repository after import are a second copy. Editors change the Workspace, so the files go stale, and a second import can bring back old text. Import the files once, then delete them:

1. Save every file of a folder as a draft. The id of a draft is the file path below the folder, without the extension. A file with field issues is still saved, and its line lists the issues. A file that the draft already holds is skipped, so you can run the command again. Add `--dry-run` to list what it would save. Add `--url` to run against the deployed app, or leave it out for the dev server.

   ```bash [commands/import]
   pnpm vitehub content import posts ./posts --url https://example.com
   ```

2. Publish the drafts. The command lists the changes and pins their digests. `import --publish` does this step for the files that it saved, when none fails.

   ```bash [commands/publish]
   pnpm vitehub content publish --url https://example.com
   ```

3. Delete the files from the repository, and any code that reads them.

A new environment then starts with an empty Workspace. To copy documents into it, read each one from the deployed app with `vitehub content get`, then save it with `vitehub content edit --file`, or export the files and run `vitehub content import` on the folder. If the repository must stay the source of the documents, use the [GitHub store](#github-store).

## Migrate from manual wiring

With the earlier setup, the app has a Database Definition that lists `workspaceHistorySchema` and a Workspace Definition on `createBlobDatabaseWorkspaceStore()`. To keep your history, point `store` at the same Database, Blob store, and Workspace identity:

1. Remove `workspaceHistorySchema` and `contentSessionsSchema` from the Database Definition. ViteHub adds them, and listing them twice fails with `DATABASE_DUPLICATE_TABLE`.

   ```ts [server/databases/content/index.ts]
   import { defineDatabase } from 'vite-hub/database'

   export default defineDatabase({ name: 'content', schema: {} })
   ```

2. Delete the Workspace Definition, such as `server/workspaces/site.ts`.
3. Set `store` with the old names. `workspace` must equal the old `createBlobDatabaseWorkspaceStore({ workspace })` identity, because the identity picks the stored history.

   ```ts [server/content.ts] fragment
   export default defineContent({
     store: { database: 'content', blob: 'content', workspace: 'site' },
     collections: { posts },
   })
   ```

4. Run `pnpm vitehub database generate`. The tables are unchanged, so it writes no new migration.

If the old Workspace name and its store identity differ, or if the Blob + Database Store uses a custom `prefix`, keep the manual setup with `defineContent({ workspace })` so existing blobs stay readable.

## Migrate from `extends: cms`

An app that still has `extends` fails the build with `CONTENT_EXTENDS_REMOVED`. `defineContentPreset` and the `ContentPreset*` types are gone. Change `server/content.ts`:

1. Remove `extends: cms` and the `cms` import.
2. Change `extends: [cms, { ... }]` to `store: { ... }`, with the same keys.
3. Change `roles: true` to `authorize: cmsContentAuthorize`, imported from `vite-hub/cms/access`. `admin(cmsAccess)` in the auth config does not change.
4. Rename the inner `store` option to `type`.

If a spread supplies `collections`, put `store: { ... }` after the last spread or computed key. Use `store: {}` to keep the default settings, or set `workspace: 'name'` to keep an app-owned Workspace.

```diff [server/content.ts]
-import { cms } from 'vite-hub/cms'
+import { cmsContentAuthorize } from 'vite-hub/cms/access'

 export default defineContent({
-  extends: [cms, { repo: 'owner/name', store: 'github', roles: true }],
+  store: { repo: 'owner/name', type: 'github' },
+  authorize: cmsContentAuthorize,
   collections: { posts },
 })
```
