---
title: Choose where the CMS keeps your documents
description: Start from the Content tutorial, then keep documents in a GitHub repository and set who may edit.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

The CMS is the `cms` preset of [Content](/docs/content). It stores the documents of your `collections`, with drafts and revision history. The first tutorial, [Write and publish your first Content document](/docs/content/get-started), adds the preset, saves a draft, and publishes it.

This page covers what the CMS adds after that: where the documents live, and who may edit them.

> [!NOTE] Before you start
> Finish the [Content tutorial](/docs/content/get-started). You need its `server/content.ts` with `extends: cms` and a `posts` collection.

::tutorial-step{title="Keep the default store"}
## Keep the default store

With `extends: cms` alone, drafts, revisions, and published documents live in your Blob store and Database. Locally, they are files and a SQLite database. It needs no GitHub access and supports [scheduled publishing](/docs/content/scheduling).

Before a hosted deploy, create the Database and Blob resources of your host. [Hosts](/docs/cms/hosts) shows what each host needs.

::

::tutorial-step{title="Keep documents in GitHub"}
## Keep documents in GitHub

To keep the documents as files in a repository, pass `repo` to the preset. A save is a commit on the `vitehub/content` draft branch, and a publish is one commit on `main`. Someone who edits the files in a checkout and an editor in the Console meet in Git.

```ts [server/content.ts]
import { cms } from 'vite-hub/cms'
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { z } from 'zod'

export default defineContent({
  extends: [cms, { repo: 'owner/name' }],
  collections: {
    posts: documents({
      path: 'content/posts/**/*.md',
      fields: { title: z.string(), date: z.coerce.date() },
    }),
  },
})
```

Set `VITEHUB_GITHUB_TOKEN` to a token that can read and write the repository. The GitHub store has no schedules. [GitHub store](/docs/cms/configure#github-store) lists every option, and [Pull request mode](/docs/cms/configure#pull-request-mode) opens a pull request for each publish.

::

::tutorial-step{title="Decide who may edit"}
## Decide who may edit

In `vite dev`, the `vitehub` CLI on your machine needs no policy. The hosted Console and production editors do: without a policy, the Console shows no collections. Use the CMS roles with `extends: [cms, { roles: true }]`, or write an `authorize` function. [Roles and access](/docs/cms/access) shows the setup, and [Access](/docs/content/configure#access) lists every field that `authorize` gets.

::

## Next steps

::card-group
:::card{title="Configure CMS" icon="i-lucide-sliders-horizontal" to="/docs/cms/configure"}
Pick the Database, the Blob store, and the Workspace name.
:::

:::card{title="Roles and access" icon="i-lucide-shield-check" to="/docs/cms/access"}
Give each user a role with the Better Auth `admin` plugin.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/cms/hosts"}
Deploy the app and create its resources.
:::
::
