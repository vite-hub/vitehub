---
title: Tenants
description: "Keep content separate for each site, select a tenant from each request or in the Console, and assign user roles per tenant."
navigation.title: Tenants
navigation.order: 10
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
- **A tenant starts empty by default.** `seed` fills only the base content. Reading a tenant that has no saves adds no rows.
- **Bind each read and write.** Use `content.tenant(id)` or `content.base`. Calls such as `content.collection()`, `content.list()` and `content.tags()` are type errors and throw `CONTENT_TENANT_REQUIRED`.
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
- **SEO files follow the tenant.** `/sitemap.xml`, `/rss.xml`, `/llms.txt`, `/llms-full.txt`, `/sitemap.md`, the `.md` copies, and `/mcp` use the published pages of the request's tenant. A shared `github()` Source appears on every site. The change stream follows the same tenant. Leave `seo.site` unset to use each request's origin. If you set it, all tenants use that origin.
- **An invalid id** from `resolve` answers 400 with `CONTENT_TENANT_ID_INVALID`.
- **Live rooms stay in their tenant.** Editors of one tenant co-edit a document in one room. The server picks the room from the request's tenant, so the same document of another tenant is a separate room, and a room of another tenant gets 403 with `CONTENT_TENANT_MISMATCH`.

## Operations, CLI, and scheduled publishing

Every content operation takes an optional `tenant` input, so the Console, the CLI, MCP, and an Agent can work on one tenant. It wins over the tenant of the request. Without it, the operation uses the tenant of its request. With `tenants.resolve` and no request, it fails with `CONTENT_TENANT_REQUIRED` (400). `authorize` decides with that `tenant`. The `content.tenants` operation lists the tenants whose drafts the caller may read.

```bash [commands/tenants]
pnpm vitehub content tenants
pnpm vitehub content list posts --tenant acme
```

`--tenant <id>` works on every `vitehub content` command except `tenants`, `infer`, and `check --dir`. A `schedule` in a tenant is stored in that tenant, and the one Schedule Definition that calls `content.publishDue()` publishes the due documents of the base content and of every tenant that has a schedule. If one tenant fails, the others still publish, then the call throws. Each `published` entry names its `tenant`.

## Base documents in a tenant

By default, a tenant reads only its own documents. Set [`tenants: 'override'`](/docs/cms/configure#base-documents-in-every-tenant) on a collection to share published base documents. Each tenant reads the base version until it saves its own at the same path.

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
