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
