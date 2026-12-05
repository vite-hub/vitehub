---
title: Comments
layout: landing
navigation.title: Overview
description: Let your team pin comments on the pages of your live site, reply, resolve, and edit Content text in place.
navigation.order: 1
icon: i-lucide-message-square-text
---

::product-hero{headline="Pin review comments directly on live web pages." tagline="Place pins on live pages, sign in with GitHub, and post preview threads to pull requests." hosts="Node, Docker, Cloudflare, Vercel, Netlify"}
  :landing-demo{name="comments"}
::

::code-tree
```bash [.env]
# Sign in with GitHub: people who can push to the repository may comment
VITEHUB_GITHUB_CLIENT_ID=Iv23li...
VITEHUB_GITHUB_CLIENT_SECRET=...
VITEHUB_SECRET=...
```

```ts [server/comments.ts]
import { defineComments } from 'vite-hub/comments'

// This file turns Comments on. Threads go to the app's Database.
// Change who may comment, and post threads to pull requests.
export const comments = defineComments({
  authorize: ({ user, action }) => action === 'read' || user?.github?.write === true,
  forge: { provider: 'github' },
})
```

```ts [server/api/open-threads.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { comments } from '../comments'

// The same threads, from server code
export default defineEventHandler(async () => {
  const [error, threads] = await comments.list({ subjectKind: 'page', status: 'open' })
  if (error) throw error
  // A page thread's subject id is the app path
  return threads.map(thread => ({ n: thread.n, page: thread.subject.id }))
})
```
::

## Pick it when

Pick Comments for page reviews. Pick Forms for visitor messages, or Realtime for custom live rooms.

## Pick a setup

Start with one plugin and add more later.

| Setup | You add | You get |
| --- | --- | --- |
| [Comments alone](/docs/comments/get-started) | `comments()` in `vite.config.ts` | Pins, threads, replies, and resolve on every page. Threads in your database, Turso, Cloudflare D1, or a SQLite file, in tables Comments creates. Guests on the dev server. |
| [With GitHub sign-in](/docs/comments/configure#sign-in-with-github) | A GitHub App and three server variables | People who can push to the repository sign in and comment. Pull request comments show their GitHub account. |
| [In a ViteHub app](/docs/comments/with-vite-hub) | `vitehub()` with a Database, and `server/comments.ts` | Any ViteHub Database on every host. Live cursors, Content edits in place, the Console section, MCP tools for Agents, and your own sign-in. |
| [On a docs site](/docs/docs-site/configure#comments) | `vite-hub/nuxt` beside `vite-hub/docs/nuxt` | On by default on every docs page, with threads in the Console. Set `docs: { comments: false }` to turn it off. |

::product-features
  :::product-feature-item{title="Standalone or in ViteHub" icon="i-lucide-package" to="/docs/comments/get-started#turn-on-comments"}
  Use `comments()` in `vite.config.ts` with SQLite, Turso, or D1, or `server/comments.ts` in ViteHub. Never both.
  :::

  :::product-feature-item{title="Hidden from public visitors" icon="i-lucide-lock" to="/docs/comments/configure#turn-comment-mode-on-and-off"}
  GitHub sign-in uses cookies. Visitors see nothing unless they open `?vitehub` and may read or sign in.
  :::

  :::product-feature-item{title="Anchor pins and edit text" icon="i-lucide-map-pin" to="/docs/comments/with-vite-hub#edit-content-text-in-place"}
  Pins track moved elements. In ViteHub apps, `contentField()` saves Content drafts when document collections exist.
  :::

  :::product-feature-item{title="Host storage and live cursors" icon="i-lucide-server" to="/docs/comments/hosts#host-support"}
  Vercel and Netlify need hosted Databases. Vercel cursors need Redis or Postgres; Netlify has none.
  :::
::

## Next

- [Pin your first comment](/docs/comments/get-started)
- [Read the configuration](/docs/comments/configure)
- [Compare hosts](/docs/comments/hosts)

## Comments through Operations

The same `server/comments.ts` file also runs the [comment operations](/docs/comments/operations/get-started): numbered threads on your own subjects, for the CLI, MCP, the Console, and your UI. Export the definition as `comments` or as the default export. Both use the same tables.

## Use without ViteHub

`@vite-hub/comments` also works in a Vite app without `vite-hub`. Install it, add the `comments()` plugin, and import from `@vite-hub/comments`:

```bash pm [commands/install-alone]
pnpm add @vite-hub/comments drizzle-orm@1.0.0-rc.6 valibot
```

```ts [vite.config.ts]
import vue from '@vitejs/plugin-vue'
import comments from '@vite-hub/comments/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue(), comments()],
})
```

```ts [alone/server/comments.ts]
import { defineComments } from '@vite-hub/comments'

export const comments = defineComments({
  authorize: ({ user, action }) => action === 'read' || user?.github?.write === true,
})
```

Do not add `comments()` next to `vitehub()`. [Get started](/docs/comments/get-started) walks through this setup.
