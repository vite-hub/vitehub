---
title: Tenants
description: "Keep separate content for each site or customer of one app, take the tenant from each request, give each user a role per tenant, and pick a tenant in the Console."
navigation.title: Tenants
navigation.order: 4
icon: i-lucide-building-2
---

Set `tenants` to keep separate content for each customer of one app. Each tenant has its own files, history, schedules, and editor sessions in the same Blob store and Database. `content.tenant(id)` opens one tenant:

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
- **Top-level calls use the base.** With `tenants: true`, `content.collection()` and the other methods on `content` read and write the base content. `content.base` is the same runtime. Set `resolve` to take the tenant from the request instead.
- **Tenant ids** are 1 to 63 lower-case letters, digits, dots, and dashes, as in `acme.example-1`. They start and end with a letter or digit and have no `..`. Other ids throw `CONTENT_TENANT_ID_INVALID`.

`authorize` and `authorizeDraftRender` get the `tenant` of the call, or `null` for the base. [Tenants](/docs/content/server-api#tenants) lists the runtime API.

## The tenant of a request

Set `tenants.resolve` to serve each site from its own tenant. It maps a request to a tenant id, or to `null` for the base content. Content reads no host, header, or path itself:

```ts [server/content.ts] fragment
export default defineContent({
  tenants: {
    resolve: ({ request }) => new URL(request.url).hostname.split('.')[0] ?? null,
  },
  collections: { posts },
})
```

ViteHub runs every request of the app in the tenant that `resolve` returns, once per request. Inside a request, `content.collection()`, `content.get()`, `/api/content/**`, preview, and the other top-level calls use that tenant. Write `tenants` inline in `defineContent()`, so ViteHub sees it when it builds the app.

- **Outside a request, top-level calls throw.** A Schedule, a Queue job, or a script has no tenant, so `content.collection()` throws `CONTENT_TENANT_REQUIRED` instead of reading the base. Use `content.tenant(id)` or `content.base` there, or wrap the call in `content.tenants.run(request, callback)`.
- **Previews stay on their tenant.** A preview frame or a share link signed on one tenant gets 403 with `CONTENT_TENANT_MISMATCH` on another tenant or on the base content, and a base one on a tenant. A preview cookie of another tenant counts as no cookie, so the request reads published content.
- **An invalid id** from `resolve` answers 400 with `CONTENT_TENANT_ID_INVALID`.
- **SEO files follow the tenant.** `/sitemap.xml`, `/rss.xml`, `/llms.txt`, `/llms-full.txt`, `/sitemap.md`, the `.md` copies, `/mcp`, and the change stream list only the published documents of the request's tenant. A `github()` Source is shared, so every tenant lists its pages. Leave `seo.site` unset when each tenant has its own host: the files then write URLs with the origin of the request. A `seo.site` puts that one origin in the files of every tenant.
- **Live rooms stay in their tenant.** Editors of one tenant co-edit a document in one room. The server picks the room from the request's tenant, so the same document of another tenant is a separate room, and a room of another tenant gets 403 with `CONTENT_TENANT_MISMATCH`.

## Base documents in every tenant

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
- **`remove()` hides.** Removing a base document in a tenant hides it for that tenant only, as an empty file with the metadata `hidden`. It does not go to the trash. Removing an override hides the base document too, and drops the override. `rebase()` on a hidden document throws `CONTENT_OVERRIDE_HIDDEN`: revert it first.
- **`revert()` shows the base again.** `revert(id)` drops the tenant's override or hide from its draft and returns the base document.
- **`rebase()` takes base changes.** The override keeps winning when the base changes. `rebase(id)` merges the base changes since the override started into it: fields one by one, a Markdown body word by word. When both sides changed the same field or words, it returns `{ conflicts }`, such as `[{ field: 'title' }]` or `[{ body: true }]`, and saves nothing. Otherwise it saves the merge to the draft and returns `{ document }`.
- **Each one is a draft commit.** A hide, an override, a revert, and a rebase publish and roll back like any other edit. `publish()` names each change as readers see it: a published hide is a `delete`, and a published revert is an `update`, or an `add` after a hide.
- **Checks and heads see base documents.** Inside a tenant, `head()` names the tenant's merged revision, and `list({ revision })` and `check()` read it, base documents included. It changes when the tenant or the base publishes.
- **`status()` names the origin.** Inside a tenant, each document of the collection has `origin`: `base`, `override`, or `own`, and `hidden`. A base document also has `base: { digest, changed }`: the base digest that the override or hide started from, and whether the base changed since. A published hide has `state: 'published'` with `draft` and `published` both `null`.
- **A base publish reaches every tenant.** Tenants read the new base documents on their next read, and their change streams on this server read again. Content does not loop over tenants.
- **Seed files follow the repository.** A changed seed file of the collection reaches the base, and so every tenant that does not override it, on the next deploy. A seed file deleted from the repository leaves the base on the next deploy. An editor's change or deletion of the base file stays.
- **Operations, the CLI, MCP, and the Console act on the `tenant` input, or the request's tenant.** `content.revert` and `content.rebase` run `revert()` and `rebase()`, and `content.rebase` returns the clashes as `conflicts`. `content.status`, `content.list`, and the Console show `origin`, `hidden`, and whether the base changed. `content.remove` on a base document returns `hidden: true`. See [the CLI](/docs/content/cli#base-documents-in-a-tenant).
- **`tenants` is required.** `tenants: 'override'` without `tenants` in `defineContent()` throws `CONTENT_OVERRIDES_TENANTS_REQUIRED`.

## Operations, CLI, and scheduled publishing

Every content operation takes an optional `tenant` input, so the Console, the CLI, MCP, and an Agent can work on one tenant. It wins over the tenant of the request. Without it, the operation uses the tenant of its request. With `tenants.resolve` and no request, it fails with `CONTENT_TENANT_REQUIRED` (400). `authorize` decides with that `tenant`. The `content.tenants` operation lists the tenants whose drafts the caller may read.

```bash [commands/tenants]
pnpm vitehub content tenants
pnpm vitehub content list posts --tenant acme
```

`--tenant <id>` works on every `vitehub content` command except `tenants`, `infer`, and `check --dir`. A `schedule` in a tenant is stored in that tenant, and the one Schedule Definition that calls `content.publishDue()` publishes the due documents of the base content and of every tenant that has a schedule. If one tenant fails, the others still publish, then the call throws. Each `published` entry names its `tenant`.

## Roles per tenant

`cmsTenantAuthorize` gives each user a CMS role in each tenant. `role()` returns the role of the user in a tenant, such as their role in the Better Auth organization of that site, or `null` for none:

```ts [server/content.ts] fragment
import { cmsTenantAuthorize } from 'vite-hub/cms/access'
import { siteRole } from './sites'

export default defineContent({
  tenants: true,
  collections: { posts },
  authorize: cmsTenantAuthorize({
    role: ({ user, tenant }) => siteRole(String(user.id), tenant),
  }),
})
```

An editor of `acme` saves drafts in `acme` and is denied in every other tenant. In the base content, `user.role` decides, as with `cmsContentAuthorize`, and it grants nothing in a tenant. A call without a user is denied in a tenant. [Roles and access](/docs/cms/access) lists what each role may do.

## Pick a tenant in the Console

When the app has tenants, the Content section of the [Console](/docs/content/console) shows a tenant picker beside the section name. It lists the tenants whose drafts the user may read. **Default** runs in the tenant of the request, or in the base content.

The Console sends the picked tenant with each document action: list, get, save, publish, trash, restore, purge, schedule, and the rest. `authorize` decides each action with that tenant. A tenant the user cannot read answers 403 with `CONTENT_FORBIDDEN`, and an invalid id answers 400 with `CONTENT_TENANT_ID_INVALID`. An app without tenants shows no picker.

- **No live editing or preview in a picked tenant.** Live rooms and preview links follow the tenant of the request. In a picked tenant, editors take turns with edit leases, and a preview answers 404 with `CONTENT_PREVIEW_UNAVAILABLE`.
- **Media stays shared.** The media library of the section reads the same Blob store in every tenant.
- **The Console sections come from base roles.** `cmsConsoleAuthorize` reads `user.role`, so a user with a role only in a tenant sees no Content section. Return `{ sections: ['content'] }` for them from your own [Console `authorize`](/docs/console/access#what-authorize-returns).
