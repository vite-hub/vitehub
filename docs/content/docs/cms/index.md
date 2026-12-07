---
title: CMS
layout: landing
navigation.title: Overview
description: Store editable Markdown, JSON, and YAML documents from one file, edit them in the Console, and publish them to your site or to a pull request.
navigation.order: 1
icon: i-lucide-newspaper
---

::product-hero{headline="Edit Markdown drafts and publish them to your site." tagline="Define `collections` in `server/content.ts` to edit drafts in the hosted Console and publish." hosts="Node, Docker, Cloudflare, Vercel"}
  :landing-demo{name="cms"}
::

The CMS is `@vite-hub/cms`, built on [Content](/docs/content). It is the store and the roles for your [document collections](/docs/content/configure#document-collections). `vitehub add content` installs it. When `server/content.ts` has `collections` and no `workspace`, ViteHub turns on Workspace, Database, and Blob, adds the Workspace and its history tables, and adds a Database when your app has none. You write no Workspace, Database, or schema code.

```ts [server/content.ts]
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { z } from 'zod'

export default defineContent({
  collections: {
    posts: documents({ path: 'posts/**/*.md', fields: { title: z.string() } }),
  },
})
```

## Pick it when

Pick CMS for ready-made draft storage and roles. Pick Content alone for read-only Sources or your own Workspace, or Database for SQL tables.

## Pick a setup

Start with the Blob + Database store. One option changes the store, and the collections stay the same.

| Setup | You add | You get |
| --- | --- | --- |
| [Blob + Database store](/docs/content/get-started) | `collections` in `server/content.ts`, with no `workspace` | Drafts, revisions, and published documents in your Blob store and Database, plus scheduled publishing. Runs wherever Blob and Database work, with no GitHub access. |
| [GitHub store, commits to `main`](/docs/cms/configure#github-store) | `store: { repo: 'owner/name' }`, and `VITEHUB_GITHUB_TOKEN` | Documents are files in your repository. A save is a commit on the `vitehub/content` draft branch. A publish is one commit on `main`. Checkout and Console edits meet in Git. No Blob store. |
| [GitHub store with pull requests](/docs/cms/configure#pull-request-mode) | `publish: 'pr'` in the same `store` | A publish opens a pull request into `main`. Review it, wait for checks, and merge it any way you like. The Console shows the link until it merges. |

::product-features
  :::product-feature-item{title="Collections add storage" icon="i-lucide-blocks" to="/docs/cms/configure#what-the-store-adds"}
  `collections` add Workspace, Database tables, and Blob by default. Run `vitehub database generate` once. Literal `store` values only.
  :::

  :::product-feature-item{title="Store in Blob or GitHub" icon="i-lucide-folder-git-2" to="/docs/cms/configure#github-store"}
  Blob and Database support schedules. Setting `store.repo` uses GitHub branches, needs a Database, and drops schedules.
  :::

  :::product-feature-item{title="Publish via pull requests" icon="i-lucide-git-pull-request" to="/docs/cms/configure#pull-request-mode"}
  On GitHub, `publish: 'pr'` opens a pull request. Documents stay pending until it merges.
  :::

  :::product-feature-item{title="Set who may edit" icon="i-lucide-lock" to="/docs/cms/access"}
  Use `authorize: cmsContentAuthorize` with Better Auth `admin()`, or your own `authorize`. Without one, every action is denied.
  :::
::

## Next

- [Write and publish your first document](/docs/content/get-started)
- [Configure CMS](/docs/cms/configure)
- [Compare CMS hosts](/docs/cms/hosts)

## Edit, preview, and publish

The CMS stores your collections. [Content](/docs/content) does the rest, on both stores:

- [Edit in the Console](/docs/content/console): editor, media library, and revision history.
- [Preview drafts](/docs/content/preview) on your own pages before you publish.
- [Edit together](/docs/content/editing-together): presence, edit leases, and live editing.
- [Publish on a schedule](/docs/content/scheduling) on the Blob + Database store.
- [Edit from the terminal](/docs/content/cli) with `vitehub content`, or let an Agent draft and publish with the [Content Agent Capability](/docs/content/agent-capability).
- [Read published documents](/docs/content/server-api) from server routes and from the browser at `/api/content/**`.

## Deploy and operate

- [Roles and access](/docs/cms/access): give each user a role with the Better Auth `admin` plugin.
- [Hosts](/docs/cms/hosts): where each store runs and what to provision before a hosted deploy.
- [Limits and errors](/docs/cms/limits-and-errors): GitHub store limits and fixes for each error code.
- [Server API](/docs/cms/server-api): package exports and every `store` option.
