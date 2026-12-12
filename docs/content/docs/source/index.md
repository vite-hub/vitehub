---
title: Source
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Read files from your project, GitHub, or your own code without changing them, and serve lists as paged routes.
navigation.order: 1
icon: i-lucide-folder-input
---

::product-hero{install="pnpm add vite-hub" headline="Read project files, GitHub repos, and paged lists." tagline="Define read-only loaders in `server/sources` for `useSource()`, or paged GET routes with `defineCollection()` from `vite-hub/source`."}
  :landing-demo{name="source"}
::

## Use it when

| You need | Use |
| --- | --- |
| Read-only file loaders and paged GET routes | Source |
| Writable file trees with path rules and diffs | [Workspace](/docs/workspace) |
| Editable Markdown collections with drafts | [Content](/docs/content) |

## Hosts

| Source feature | Host requirement |
| --- | --- |
| Literal `glob()` options or inline content | No runtime file system |
| Disk-backed loaders | Files and `node:fs` at runtime |
| `github()` | Network access to GitHub |
| Collection routes | Source plugin, added by `vitehub()` or the Nuxt module |

[Compare Source hosts](/docs/source/hosts).

## What you get

- [Loaders](/docs/source/configure#source-loader-options): use `glob()`, `github()` with `@vite-hub/forge` installed, or `defineSource()`.
- [Readers](/docs/source/server-api#source-reader-api): `useSource()` gives you `keys()`, `read()`, and `list()`.
- [Caching](/docs/source/server-api#cache-a-source-reader): wrap remote Sources with `cachedSource()` and scope the cache name by access.
- [Paged Collections](/docs/source/server-api#expose-a-typed-collection): generate GET routes over `array()` or Drizzle `table()`.
- [Route access](/docs/source/server-api#protect-a-collection): set `access: 'public'` or `authorize`. Public `table()` routes require `transform`.

## Limits

- Sources are read-only and reject absolute paths, `..`, drive paths, and null bytes. `glob()` rejects symlinks by default.
- Invalid query values return HTTP 400. Stale `array()` cursors return HTTP 409. Reload from the first page.
- `array()` loads every item per request. `authorize` guards routes, not rows. `useCollection()` maps HTTP 401 and 403 to `SOURCE_R0026`.

See [Limits and errors](/docs/source/limits-and-errors).

## Next

- [Read your first Source](/docs/source/get-started)
- [Read the server API](/docs/source/server-api)

::agent-only
Use Source for read-only file loaders in `server/sources/` and typed paged GET routes in `server/collections/`. Import `glob`, `github`, `defineSource`, `useSource`, `array`, and `defineCollection` from `vite-hub/source`. Import `table` from `vite-hub/source/drizzle` and `useCollection` from `vite-hub/source/client`.

Sources never grant write authority; use Workspace for writable files or diffs. Install `@vite-hub/forge` for `github()`. Read tokens for private repos from Server Env (`VITEHUB_GITHUB_TOKEN` or `FORGES_GITHUB_TOKEN`) or a trusted `auth` callback, never from model input.

Every routed Collection must set `access: 'public'` or `authorize`. Public `table()` Collections must set `transform` so internal columns are not leaked. Never share one `cachedSource()` name across callers with different access scopes.

Prove a valid read, a rejected `..` path, a missing file, and a filtered Collection request with an invalid cursor returning 400 or 409.
::
