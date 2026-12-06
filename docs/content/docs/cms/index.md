---
title: CMS
layout: landing
navigation.title: Overview
description: Store editable Markdown, JSON, and YAML documents from one file, edit them in the Console, and publish them to your site or to a pull request.
navigation.order: 1
icon: i-lucide-newspaper
---

::product-hero{headline="Edit Markdown drafts and publish them to your site." tagline="Add `extends: cms` to `server/content.ts` to edit drafts in the hosted Console and publish." hosts="Node, Docker, Cloudflare, Vercel"}
  :landing-demo{name="cms"}
::

The CMS is `vite-hub/cms`, built on [Content](/docs/content). Add `extends: cms` to `server/content.ts` to store your [document collections](/docs/content/configure#document-collections). It turns on Workspace, Database, and Blob, adds the Workspace and its history tables, and adds a Database when your app has none. You write no Workspace, Database, or schema code.

```ts [server/content.ts]
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { cms } from 'vite-hub/cms'
import { z } from 'zod'

export default defineContent({
  extends: cms,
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
| [Blob + Database store](/docs/content/get-started) | `extends: cms` in `server/content.ts` | Drafts, revisions, and published documents in your Blob store and Database, plus scheduled publishing. Runs wherever Blob and Database work, with no GitHub access. |
| [GitHub store, commits to `main`](/docs/cms/configure#github-store) | `extends: [cms, { repo: 'owner/name' }]`, and `VITEHUB_GITHUB_TOKEN` | Documents are files in your repository. A save is a commit on the `vitehub/content` draft branch. A publish is one commit on `main`. Checkout and Console edits meet in Git. No Blob store. |
| [GitHub store with pull requests](/docs/cms/configure#pull-request-mode) | `publish: 'pr'` in the same options | A publish opens a pull request into `main`. Review it, wait for checks, and merge it any way you like. The Console shows the link until it merges. |

::product-features
  :::product-feature-item{title="One preset adds storage" icon="i-lucide-blocks" to="/docs/cms/configure#what-the-preset-adds"}
  `extends: cms` adds Workspace, Database tables, and Blob by default. Run `vitehub database generate` once. Literal options only.
  :::

  :::product-feature-item{title="Store in Blob or GitHub" icon="i-lucide-folder-git-2" to="/docs/cms/configure#github-store"}
  Blob and Database support schedules. Setting `repo` uses GitHub branches, needs a Database, and drops schedules.
  :::

  :::product-feature-item{title="Publish via pull requests" icon="i-lucide-git-pull-request" to="/docs/cms/configure#pull-request-mode"}
  On GitHub, `publish: 'pr'` opens a pull request. Documents stay pending until it merges.
  :::

  :::product-feature-item{title="Require roles or authorize" icon="i-lucide-lock" to="/docs/cms/access"}
  Use `roles: true` with Better Auth `admin()`, or `authorize`. Without either, every action is denied.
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
- [Server API](/docs/cms/server-api): package exports and every preset option.
