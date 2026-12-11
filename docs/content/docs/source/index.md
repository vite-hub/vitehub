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

::support-matrix{rows="runtime-helpers"}
::

[Compare Source hosts](/docs/source/hosts).

## What you get

- [Built-in and custom loaders](/docs/source/configure#source-loader-options): use `glob()`, `github()`, or `defineSource()`. Literal `glob()` bundles files at build time.
- [Read from any route](/docs/source/server-api#source-reader-api): `useSource()` gives read-only `keys()`, `read()`, and `list()`. Paths outside the root fail.
- [Cached readers](/docs/source/server-api#cache-a-source-reader): wrap remote Sources with `cachedSource()` under an access-scoped cache name.
- [Typed paged collections](/docs/source/server-api#expose-a-typed-collection): `server/collections` generates GET routes for `useCollection()` over `array()` or Drizzle `table()`.
- [Explicit route access](/docs/source/server-api#protect-a-collection): require `access: 'public'` or `authorize`. Public `table()` routes must set `transform`.

## Limits

- Sources are read-only and reject absolute paths, `..`, drive paths, and null bytes. `glob()` rejects symlinks by default.
- Invalid `cursor`, `limit`, or filter values return HTTP 400. Stale `array()` cursors return HTTP 409 with `SOURCE_R0027`.
- `array()` loads every item in memory per request. `authorize` guards the route, not rows, and returns HTTP 401 or 403 with `SOURCE_R0026`.

See [Limits and errors](/docs/source/limits-and-errors).

## Next

- [Read your first Source](/docs/source/get-started)
- [Read the server API](/docs/source/server-api)

::agent-only
Use Source for read-only file loaders in `server/sources/` and typed paged GET routes in `server/collections/`. Source ships with `vite-hub`; import `glob`, `github`, `defineSource`, `useSource`, `array`, `table`, and `defineCollection` from `vite-hub/source`, and `useCollection` from `vite-hub/source/client`.

Sources never grant write authority; use Workspace for writable files or diffs. Read tokens for private `github()` repos from Server Env (`VITEHUB_GITHUB_TOKEN` or `FORGES_GITHUB_TOKEN`) or a trusted `auth` callback, never from model input.

Every routed Collection must set `access: 'public'` or `authorize`. Public `table()` Collections must set `transform` so internal columns are not leaked. Never share one `cachedSource()` name across callers with different access scopes.

Prove a valid read, a rejected `..` path, a missing file, and a filtered Collection request with an invalid cursor returning 400 or 409.
::
