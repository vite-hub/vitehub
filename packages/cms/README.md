# @vite-hub/cms

[![npm version](https://img.shields.io/npm/v/@vite-hub/cms)](https://www.npmjs.com/package/@vite-hub/cms)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/cms` is the CMS of ViteHub. It stores the editable collections of [`@vite-hub/content`](https://www.npmjs.com/package/@vite-hub/content) without wiring: Content is the primitive, collections on a Workspace, and the CMS adds that Workspace and its Database tables.

## Turn it on

```ts
// server/content.ts
import { defineContent } from "vite-hub/content"
import { documents } from "vite-hub/content/collections"
import cms from "vite-hub/cms"
import * as v from "valibot"

export default defineContent({
  extends: cms,
  collections: { posts: documents({ path: "posts/**/*.md", fields: { title: v.string() } }) },
})
```

[`vite-hub`](https://www.npmjs.com/package/vite-hub) then turns on `workspace`, `database`, and `blob` if you left them unset, and adds CMS. A setting you pass wins, and `false` keeps a feature off. `@vite-hub/cms/vite` exports `hubCms()`, which `vitehub()` adds for you. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

At build time CMS reads `server/content.ts` without running it. Import the preset from `vite-hub/cms` or `@vite-hub/cms`, pass it as `extends: cms` or `extends: [cms, { ... }]`, and use literal options. Use the boolean literal `true` for `roles`. The build then:

- writes the Workspace Definition to `.vitehub/content/workspace.mjs` and contributes it as the `content` Workspace (option `workspace`);
- adds the `content-history` tables (Blob + Database store) and the `content-sessions` table to the default or only Database (option `database`);
- uses the implicit `default` Database of `@vite-hub/database` when the app has no Database Definition;
- checks that Workspace, Database, and Blob are enabled and that the Blob store exists (option `blob`, default `default`);
- restarts the dev server when the selection in `server/content.ts` changes.

## GitHub store

`extends: [cms, { repo: "owner/name" }]` keeps documents in a Git repository. `repo` selects the GitHub store; `store: "github"` without `repo` reads `VITEHUB_WORKSPACE_GITHUB_REPOSITORY` when first used. Published content is on `branch` (default `main`) and drafts on `draftBranch` (default `vitehub/content`), created by the first save. `root` (default `""`, the repository root) is the folder that holds the collection paths. `publish: "commit"` (default) commits to `branch`, and `publish: "pr"` opens a pull request. With `defineContent({ previews: true })` and a `github()` Source of the same repository, the publish result has `previews`: a signed `/pr/<number>/<url>` link of each document, valid for one hour, because publish branches are private. The GitHub store needs a Database for editor sessions and no Blob store. It cannot schedule publishes, so the Console does not ask for a `content.publishDue()` runner.

## Roles

`@vite-hub/cms/access` (`vite-hub/cms/access`) has the CMS roles for the Better Auth `admin` plugin. It needs `better-auth`; the root entry does not import it.

```ts
// server/auth.ts
import { admin } from "better-auth/plugins"
import { defineAuth } from "vite-hub/auth"
import { authDatabase } from "vite-hub/auth/database"
import { cmsAccess } from "vite-hub/cms/access"

export default defineAuth({ database: authDatabase(), plugins: [admin(cmsAccess)] })
```

| Role | Content | Comments |
| --- | --- | --- |
| `user` (default) | None | None |
| `viewer` | `read`, `read-draft` | None |
| `commenter` | `read`, `read-draft` | `read`, `create`, `resolve` |
| `editor` | `read`, `read-draft`, `write` | `read`, `create`, `resolve` |
| `publisher` | `read`, `read-draft`, `write`, `publish` | `read`, `create`, `resolve`, `delete` |
| `admin` | Everything, with the Better Auth admin permissions | Everything |

`user.role` holds one role, or several separated by commas. `cmsCan(user, { content: ["publish"] })` checks it without a request; a missing user or an unknown role is denied. Opt into the role policy with `extends: [cms, { roles: true }]` or `authorize: cmsContentAuthorize`. With `extends: cms` alone, every action stays denied, including for unrelated application roles. Your own `authorize` overrides the preset policy. `cmsCommentsAuthorize` and `cmsConsoleAuthorize` give Comments and the Console the same roles. `vitehub cms roles` prints the table. The role policy also decides `read`, the `/api/content/**` route, so visitors without a role get `401`. Set `defineContent({ access: "public" })` when visitors read that route. The roles still decide drafts, writes, and publishing.

## Inspect

`usesCms({ projectRoot, serverDirs })` and `cmsStore(...)` from `@vite-hub/cms/vite` read `server/content.ts` the same way, without running it. `vitehub inspect definitions --kind database` lists the tables that the CMS contributes, with `@vite-hub/cms/vite` as the contributor, and names it as a reason for the implicit `default` Database. `vitehub inspect definitions --kind cms` shows the store, the Workspace, and whether access uses the CMS roles, the app's `authorize`, or no policy.

## Errors

| Code | Meaning |
| --- | --- |
| `CONTENT_B0001` | The build cannot read the preset selection, or an option is unknown or not valid. |
| `CONTENT_B0002` | The app lacks something the preset needs: Workspace, Database, or Blob is off, the Database choice is ambiguous, or a named Database or Blob store does not exist. |
| `CONTENT_CMS_OPTION_INVALID` | An option passed to `defineContent({ extends: [cms, { ... }] })` is not valid at runtime. |

See the [CMS docs](https://vitehub.dev/docs/cms).
