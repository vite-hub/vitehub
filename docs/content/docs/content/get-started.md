---
title: Write and publish your first Content document
description: Add a collection, save a draft, and publish it from the terminal. The change goes live with no build and no deploy.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Content stores documents, such as blog posts, that people or Agents edit while the app runs. An editor saves drafts and publishes them. Visitors see only what is published.

In this tutorial, you add a `posts` collection, save a draft with the `vitehub` CLI, and publish it. You do not build or restart the server to publish. You set up no storage and no database schema yourself. In production, editors use the Console at [console.vitehub.dev](https://console.vitehub.dev).

> [!NOTE] Before you start
> Use the **Node** deployment host in [Installation](/docs/getting-started/installation) and run commands in the app root. You need no account or API key. For other hosts, see the [Content provider matrix](/docs/frameworks-hosts/support-matrix#agents-and-app-features).

::tutorial-step{title="Add Content"}
## Add Content

:::copy-prompt
Add ViteHub Content to this app with a `server/content.ts` file that defines one editable collection. Follow https://vitehub.dev/docs/content/get-started#add-content
:::

Run the command:

```bash [commands/add]
pnpm vitehub add content
```

It installs `@vite-hub/content`, `@vite-hub/cms`, `zod`, and the Database, Workspace, and Blob packages. It edits no config file: ViteHub finds the `server/content.ts` file that it writes and turns on what Content needs. The file looks like this:

```ts [server/content.ts]
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { z } from 'zod'

export default defineContent({
  collections: {
    posts: documents({
      path: 'posts/**/*.md',
      fields: {
        title: z.string(),
        date: z.coerce.date(),
      },
    }),
  },
})
```

- `collections` with no `workspace` use the default store: Blob and Database. Because `@vite-hub/cms` is installed, `vitehub()` turns on `workspace`, `database`, and `blob` for you. Do not set `workspace` yourself.
- A collection is a group of documents of the same kind. `posts` stores Markdown files under `posts/` and requires a `title` and `date` on each post.

::

::tutorial-step{title="Create the tables"}
## Create the tables

Create the database tables that keep the drafts and their revision history:

```bash [commands/generate]
pnpm vitehub database generate
```

`database generate` writes a migration to `server/databases/default/migrations/`. A migration is a file that creates or changes tables. Commit that folder. The dev server applies pending migrations to your local SQLite database when it starts, so you run no other command here.

Because you did not define a database, ViteHub uses one named `default`. To set it up yourself, see [Take over the Database](/docs/cms/configure#take-over-the-database).

::

::tutorial-step{title="Save a draft"}
## Save a draft

Start the dev server:

```bash [commands/start]
pnpm dev
```

Keep the server running. Open a second terminal and create `hello-world.md` with the post:

```md [hello-world.md]
---
title: Hello world
date: 2026-01-31
---

My first post.
```

Because `date` is a required field, a post without a date cannot be published. Save the file as a draft, then read it as a visitor does:

```bash [commands/draft]
pnpm vitehub content edit posts hello-world --file ./hello-world.md
curl http://localhost:3000/api/content/get/posts/hello-world
```

The `curl` request returns `null`. Visitors see only published documents, so the draft stays hidden.

::

::tutorial-step{title="Publish without a build"}
## Publish without a build

Publish the draft:

```bash [commands/publish]
pnpm vitehub content publish --collection posts --id hello-world
```

`publish` lists the draft and asks you to confirm. Check the post's state, then read it again:

```bash [commands/status]
pnpm vitehub content status posts
curl http://localhost:3000/api/content/get/posts/hello-world
```

`status` shows the post as `published`:

```text [output/status.txt]
published  posts/hello-world
```

This time, the `curl` request returns the post as JSON, with `title` and `date` in `data`. You did not build the app or restart the server. A publish goes live as soon as it finishes, and a later change works the same way.

In production, editors write and publish in the [Console editor](/docs/content/console), and [Content CLI](/docs/content/cli) shows every command. The Console and production editors need an access policy: see [Access](/docs/content/configure#access). To show a document on a page, use [ViteHub UI Markdown](/docs/ui/markdown#content-pages).

::

## Next steps

::card-group
:::card{title="Collections and Sources" icon="i-lucide-layers" to="/docs/content/collections-and-sources"}
Compare editable collections with read-only Sources, and use both in one app.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/cms/hosts"}
Deploy the app and create its Database and Blob resources.
:::

:::card{title="Console editor" icon="i-lucide-file-pen-line" to="/docs/content/console"}
Let editors write, review, and publish in the browser.
:::

:::card{title="Access" icon="i-lucide-shield" to="/docs/content/configure#access"}
Choose who can read, edit, and publish in production.
:::
::
