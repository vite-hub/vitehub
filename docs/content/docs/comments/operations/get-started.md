---
title: Add comments to an app
description: Define who may comment, create the tables, and read the first thread from the CLI.
layout: tutorial
navigation.title: Operations tutorial
navigation.order: 21
icon: i-lucide-rocket
---

Comments let people talk about something in your app, such as a page, an order, or a design. Each conversation is a thread. Your server decides who may read, write, and delete.

In this tutorial, you write the rule for who may comment, create the database tables, and read threads from the terminal and the Console. The [Console](/docs/console) is the ViteHub admin app at console.vitehub.dev. It calls your app.

> [!NOTE] Before you start
> Use the app from [Installation](/docs/getting-started/installation). You need no account and no API key. Comments are saved in your app's Database.

## Add the Console

Install Comments and the Database packages:

```bash pm [commands/install]
pnpm add @vite-hub/comments @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

Add the Console to the ViteHub options of your app:

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { console: { auth: false } },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ console: { auth: false } })],
})
```
::::
:::

- You do not turn on the Database yourself. When `server/comments.ts` exists, `vitehub()` turns it on and adds a default Database.
- `console` adds the Console, so you can see the threads. `auth: false` means no sign-in. Use it only on your own computer. Before you deploy, [link the app in the Console](/docs/console/get-started#link-a-deployed-app).

If you set `database: false`, the build fails with `COMMENTS_B0001`.

## Define the policy

Create `server/comments.ts`. Its `authorize` function decides each action. Return `true` to allow it and `false` to refuse it.

```ts [server/comments.ts]
import { defineComments } from 'vite-hub/comments'

export default defineComments({
  authorize: ({ user, action }) => {
    if (!user) return false
    // Everyone signed in reads and writes. Only admins delete the comments of others.
    return action !== 'delete' || user.role === 'admin'
  },
})
```

## Create the tables

Create the tables that hold the threads:

```bash [commands/migrate]
pnpm vitehub database generate
pnpm vitehub database migrate
```

## Read a thread

Start the dev server. The `vitehub comments` commands call it, so keep it running:

```bash [commands/start]
pnpm dev
```

In a second terminal, create a thread on the `/` page. You can also create threads from code or from the [UI parts](/docs/ui/comments).

```bash [commands/create-thread]
pnpm vitehub comments create --subject '{"kind":"page","id":"/"}' --anchor '{"kind":"page"}' --body 'First comment'
```

The answer is the new thread. Its `id` starts with `thread_`, and its author is `{ "id": "local", "name": "You" }`. Then list the threads and read one. Replace `<id>` with the `id` of your thread:

```bash [commands/read-thread]
pnpm vitehub comments list --json
pnpm vitehub comments get --thread-id '<id>'
```

On a deployed app, the Comments section of the [Console](/docs/console) shows the same threads that `authorize` lets you read, with `?thread=<id>` share links (see [Triage in the Console](/docs/comments/configure#triage-in-the-console)).

### In `vite dev`

You can try comments without sign-in in `vite dev`. Set `console: { auth: false }`, or leave out the `console` option. When nobody is signed in, `vite dev` then runs every action as the user `{ id: 'local', name: 'You' }`. `authorize` sees that user, and your new comments have it as author.

A production build never does this. There, a call without sign-in has no user. The policy above refuses it with `COMMENTS_R0009`.

## The overlay and browser client

To read and write threads from your own pages, use `createCommentsClient()` with [`createRestTransport()`](/docs/comments/server-api#rest-transport).

The same `server/comments.ts` also runs the page overlay. Unlike `vite dev` operations, the overlay does not use the `local` user: without sign-in, `authorize` gets `user: null`. To try the overlay as a guest, allow `user: null` as in [Let guests comment](/docs/comments/configure#let-guests-comment), then open `http://localhost:3000/?vitehub` as in [Pin a comment](/docs/comments/get-started#pin-a-comment). To leave the overlay out while keeping the API and CLI, set `vitehub({ comments: { overlay: false } })`. See [Turn comment mode on and off](/docs/comments/configure#turn-comment-mode-on-and-off).

## Next steps

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/comments/operations/configure"}
See every option of comment operations.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/comments/operations/server-api"}
Create and read threads from your server code.
:::

:::card{title="UI parts" icon="i-lucide-message-square" to="/docs/ui/comments"}
Build a comment UI with ready Vue parts.
:::
::
