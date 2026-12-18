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
import * as v from "valibot"

export default defineContent({
  collections: { posts: documents({ path: "posts/**/*.md", fields: { title: v.string() } }) },
})
```

## User reference

- [CMS configuration](https://vitehub.dev/docs/cms/configure) for `store` options, Blob + Database tables, [GitHub store](https://vitehub.dev/docs/cms/configure#github-store), pull request publishing, and migrations.
- [Roles and access](https://vitehub.dev/docs/cms/access) for `@vite-hub/cms/access` (`cmsAccess`, `cmsCan()`, `cmsContentAuthorize`, `cmsCommentsAuthorize`, `cmsConsoleAuthorize`), Better Auth `admin`, and `vitehub cms roles`.
- [CMS server API](https://vitehub.dev/docs/cms/server-api) and [CMS limits and errors](https://vitehub.dev/docs/cms/limits-and-errors) for static store selection, option validation, and `CONTENT_*` errors.

## Contributor contracts

- **Vite plugin and inspection**: `@vite-hub/cms/vite` exports `hubCms()` (which `vitehub()` adds; adding it manually triggers Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040)), `usesCms({ projectRoot, serverDirs })`, and `cmsStore(...)`. The plugin restarts the dev server when the store selection in `server/content.ts` changes. Invalid `defineContent({ store })` options fail with `CONTENT_STORE_OPTION_INVALID`.
- **Store wiring**: `hubCms()` adds the `content-history` tables (Blob + Database store) and the `content-sessions` table to the default or only Database (`store.database`), checks that Workspace, Database, and Blob are enabled and that `store.blob` (default `default`) exists, and with `store: { type: "github" }` without `repo` reads `VITEHUB_WORKSPACE_GITHUB_REPOSITORY` on first use.
- **GitHub store scheduling**: The GitHub store cannot schedule publishes, so the Console does not ask for a `content.publishDue()` runner.

See the [CMS docs](https://vitehub.dev/docs/cms).
