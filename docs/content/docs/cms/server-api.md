---
title: CMS server API
description: The CMS imports, the store options and the values they accept, what the store sets in defineContent(), and how to use the CMS without vitehub().
navigation.title: Server API
navigation.order: 5
icon: i-lucide-code-2
---

The CMS gives you the store and the roles for Content. Set `store` or `authorize` in `defineContent()` in `server/content.ts`. What you call at runtime, such as `content.collection()`, `save()`, and `publish()`, is the [Content server API](/docs/content/server-api).

## Imports

| Import | Use |
| --- | --- |
| `cmsAccess`, `cmsCan`, `cmsContentAuthorize`, `cmsTenantAuthorize`, `cmsCommentsAuthorize`, and `cmsConsoleAuthorize` from `vite-hub/cms/access` | The CMS roles for the Better Auth `admin` plugin, and policies built on them ([Roles and access](/docs/cms/access)). `cmsTenantAuthorize({ role })` gives a role per [tenant](/docs/cms/tenants). `cmsStatements`, `cmsAc`, and `cmsRoles` are the parts of `cmsAccess`. |

```ts [server/content.ts]
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { z } from 'zod'

export default defineContent({
  store: { workspace: 'site' },
  collections: {
    posts: documents({ path: 'posts/**/*.md', fields: { title: z.string() } }),
  },
})
```

## Select the store

`defineContent()` picks the store from its options:

| Form | Use |
| --- | --- |
| `collections` only | The Blob + Database store, with every option at its default. |
| `store: { ... }` | Set only the [options](/docs/cms/configure#options) you need. |
| `workspace` | Your own Workspace with retained history. ViteHub adds no store. |

The build reads `server/content.ts` without running it, to add the Workspace and tables. So the file must:

- be a `defineContent()` call, as the default export;
- write `store` as an object of literal values, not a value built at runtime;
- if a spread or computed key hides which store to use, set `store` or a literal `workspace` name after it.

The build follows a re-export of the default export from a relative file, such as `export { default } from './content/index'`. When it cannot read the file, the build fails with `CONTENT_B0001`. At runtime, `defineContent()` checks the same rules.

The store fills `workspace`, so `store` and a top-level `workspace` together are an error. `store` also:

- sets no `authorize`. Without `authorize`, every action is denied. Set `authorize: cmsContentAuthorize` to use the CMS roles.
- uses pull request publishing for `content.publish()` with the GitHub store and `publish: 'pr'`.

The build also reads `tenants`: `true`, or an object with `resolve`. Write it inline, so the build and `vitehub inspect` know whether the app takes the tenant from each request ([Tenants](/docs/cms/tenants)).

Without `@vite-hub/cms` installed, `collections` fail with an error that tells you to install it or to set `workspace`. An app that still has `extends` fails with `CONTENT_EXTENDS_REMOVED` ([Migrate from `extends: cms`](/docs/cms/configure#migrate-from-extends-cms)).

## Option values

| Option | Accepts |
| --- | --- |
| `database`, `blob`, `workspace` | Letters, numbers, dots, underscores, and dashes, starting with a letter or number. Slashes separate parts, such as `content/main`. |
| `type` | `'blob-database'` or `'github'`. |
| `repo` | A repository as `owner/name`. The owner has letters, numbers, and dashes. The name has letters, numbers, dots, underscores, and dashes, and is not `.` or `..`. |
| `branch`, `draftBranch` | Up to 128 characters: letters, numbers, underscores, and dashes, separated by single dots or slashes, such as `vitehub/content`. |
| `root` | `''` for the repository root, or a folder in it, such as `content`. No `.` or `..` parts. |
| `publish` | `'commit'` or `'pr'`. |

Options must fit together:

- `repo`, `branch`, `draftBranch`, `root`, and `publish` need the GitHub store (`repo` or `type: 'github'`). They fail with `type: 'blob-database'`.
- `blob` does not apply to the GitHub store.
- `draftBranch` must differ from `branch`. The defaults are `vitehub/content` and `main`.
- An unknown key in `store` fails.
