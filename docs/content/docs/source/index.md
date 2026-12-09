---
title: Source
layout: landing
navigation.title: Overview
description: Read files from your project, GitHub, or your own code without changing them, and serve lists as paged routes.
navigation.order: 1
icon: i-lucide-folder-input
---

::product-hero{headline="Read project files, GitHub repos, and paged lists." tagline="Define read-only loaders in `server/sources` for `useSource()`, or serve paged GET routes from `server/collections`." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="source"}
::

::code-tree
```ts [server/sources/docs.ts]
import { glob } from 'vite-hub/source'

// Markdown files from your docs folder
export default glob({
  cwd: 'docs',
  include: '**/*.md',
})
```

```ts [server/sources/handbook.ts]
import { github } from 'vite-hub/source'

// Files from a GitHub repository
export default github({
  repo: 'acme/handbook',
  ref: 'main',
})
```

```ts [server/api/intro.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSource } from 'vite-hub/source'

// Read one file: docs/intro.md
export default defineEventHandler(async () => {
  const [error, intro] = await useSource('docs').read('intro.md')
  if (error) throw error
  return intro
})
```

```ts [server/api/handbook.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { useSource } from 'vite-hub/source'

// List the path of every file in the repository
export default defineEventHandler(async () => {
  const [error, keys] = await useSource('handbook').keys()
  if (error) throw error
  return keys
})
```

```ts [server/collections/articles.ts]
import {
  array,
  defineCollection,
} from 'vite-hub/source'

// ViteHub serves this list to anyone at /api/articles
export const articles = defineCollection({
  access: 'public',
  source: array([
    { slug: 'hello', title: 'Hello', tag: 'news' },
    { slug: 'vite', title: 'Why Vite', tag: 'guide' },
  ], {
    filters: ['tag'],
    search: ['title'],
  }),
})
```

```vue [app/pages/articles.vue]
<script setup lang="ts">
import { useCollection } from 'vite-hub/source/client'

// Load the guides, one page at a time
const { items, hasMore, loadMore } =
  useCollection('articles', {
    filter: { tag: 'guide' },
  })
</script>

<template>
  <p v-for="article in items" :key="article.slug">
    {{ article.title }}
  </p>
  <button v-if="hasMore" @click="loadMore()">
    More
  </button>
</template>
```
::

## Pick it when

Pick Source for read-only loaders and paged GET routes. Pick Workspace for writable files, path rules, diffs, or snapshots.

::product-features
  :::product-feature-item{title="Built-in and custom readers" icon="i-lucide-files" to="/docs/source/configure#source-loader-options"}
  Use `glob()`, `github()` with `@vite-hub/forge`, or `defineSource()`. Literal `glob()` bundles files at build time.
  :::

  :::product-feature-item{title="Read from any route" icon="i-lucide-code-2" to="/docs/source/server-api#source-reader-api"}
  `useSource()` file readers give read-only `keys()`, `read()`, and `list()`. Paths outside the root fail.
  :::

  :::product-feature-item{title="Serve typed paged routes" icon="i-lucide-list" to="/docs/source/server-api#expose-a-typed-collection"}
  `server/collections` generates GET routes for `useCollection()`. Use `array()` for small lists, `table()` for Drizzle.
  :::

  :::product-feature-item{title="Require route access rules" icon="i-lucide-shield-check" to="/docs/source/server-api#protect-a-collection"}
  Set `access: 'public'` or `authorize` with Auth. Public `table()` routes must set `transform`. `authorize` answers 401 or 403.
  :::
::

## Next

- [Read your first Source](/docs/source/get-started)
- [Read the Source server API](/docs/source/server-api)
- [Compare Source hosts](/docs/source/hosts)

::agent-only
Use Source to read files, records, or external resources through a typed, read-only loader. Sources provide context; they do not grant write authority.

Choose the narrowest loader and scope its root, branch, or query. Validate source provenance and access before passing content to an Agent or route.

Prove a successful read, an out-of-scope path, missing content, and the returned metadata or revision.
::
