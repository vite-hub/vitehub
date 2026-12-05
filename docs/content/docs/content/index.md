---
title: Content
layout: landing
navigation.title: Overview
description: Turn Markdown files into pages your app can read, list, and search, and let people edit drafts and publish them.
navigation.order: 1
icon: i-lucide-file-text
---

::product-hero{headline="Turn Markdown files into searchable pages and drafts." tagline="Read, list, and search Markdown from `server/content.ts`, or add editable collections with drafts and publishing." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="content"}
::

::code-tree
```ts [server/content.ts]
import sqlite from 'comark-content/database/sqlite-node'
import sqliteFullTextSearch
  from 'comark-content/plugins/sqlite-full-text-search'
import { defineContent } from 'vite-hub/content'
import { glob } from 'vite-hub/source'

export default defineContent({
  // Keep a search index in SQLite
  plugins: [
    sqliteFullTextSearch({ database: sqlite() }),
  ],
  // Every Markdown file in your docs folder
  sources: {
    docs: glob({ cwd: 'docs', include: '**/*.md' }),
  },
})
```

```md [docs/intro.md]
# Hello from Content

This file is in your project.
Content reads it as the page /intro.
```

```ts [server/api/intro.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import content from '../content'

// One page, and a menu of every page
export default defineEventHandler(async () => {
  return {
    page: await content.get('/intro'),
    menu: await content.navigation(['docs']),
  }
})
```

```bash [CLI]
pnpm vitehub content status
pnpm vitehub content diff posts hello
pnpm vitehub content publish --collection posts --id hello
```

```ts [server/api/search.get.ts]
import { defineEventHandler, getQuery } from 'vite-hub/server'
import content from '../content'

// Search every page: /api/search?q=hello
export default defineEventHandler(async (event) => {
  const { q } = getQuery(event)
  return content.search(['docs'], String(q ?? ''))
})
```

```ts [app/utils/content.ts]
import {
  createContentClient,
} from 'vite-hub/content/client'

// Read pages from the browser.
// It calls the /api/content route for you.
export const content = createContentClient()

// await content.get('/intro')
// await content.navigation()
```
::

Search uses optional `comark-content` plugins. [Search configuration](/docs/content/configure#providers) shows how to install them and where they store data. You need no Comark setup to read and render Markdown.

## Pick it when

Pick Content to query Markdown or collections. Pick CMS for ready-made draft storage, or Source for raw files.

::product-features
  :::product-feature-item{title="Read, list, and search pages" icon="i-lucide-search" to="/docs/content/server-api#runtime-api"}
  `content.get()` reads pages; `/api/content` needs Nitro 3. Search needs `comark-content`; each instance indexes in memory.
  :::

  :::product-feature-item{title="Draft first, validate on publish" icon="i-lucide-file-pen-line" to="/docs/content/configure#document-collections"}
  Collections need `extends: cms` or a history Workspace. `publish()` rejects invalid fields.
  :::

  :::product-feature-item{title="Edit leases and scheduled posts" icon="i-lucide-timer" to="/docs/content/editing-together"}
  Leases need SQLite, libSQL, or D1, not Postgres. `schedule()` needs Blob and Database, not GitHub.
  :::

  :::product-feature-item{title="SEO and terminal CLI" icon="i-lucide-terminal" to="/docs/content/seo"}
  `seo` builds sitemaps; `vitehub content` publishes locally, or to a deployed Console with `--url`. `glob()` bundles Markdown into server builds.
  :::
::

## Next

- [Read a document](/docs/content/get-started)
- [Read the configuration](/docs/content/configure)
- [Read the server API](/docs/content/server-api)

::agent-only
Use Content to parse, query, search, and serve Markdown or other Source content through Comark. It is for application content, not arbitrary code execution.

Use the [Content CLI](https://vitehub.dev/raw/docs/content/cli.md) (`vitehub content list|show|status|diff|edit|publish|schedule --json`) to read, edit, publish, and schedule documents in a running dev server. `edit` honours edit leases unless `--override-lease`.

Keep content definitions and Source access explicit. Validate front matter and route parameters before using a result in a response.

Prove one local content query, one filtered or paginated query, and one served response. Include missing and malformed content cases.
::
