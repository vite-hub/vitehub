---
title: Collections and Sources
description: Choose between editable collections and read-only Sources in defineContent(), or use both in one app.
navigation.title: Collections and Sources
navigation.order: 7
icon: i-lucide-layers
---

`defineContent()` has two keys, and each holds documents in a different way:

- **`collections`** are editable at run time. People and Agents save drafts, review them, and publish them. A change goes live with no build and no deploy.
- **`sources`** are read-only files. Content reads them from your repository, and a build ships them with the server. A change needs a commit, a build, and a deploy.

Readers use the same methods for both, such as `content.get()` and `content.list()`.

| | Collections | Sources |
| --- | --- | --- |
| Where the documents live | A Workspace: the Blob store and the Database (local files in development, R2 and D1 on Cloudflare), or a GitHub repository | Files in your repository, such as `glob()`. A `github()` Source reads a repository at run time |
| Who changes them | People in the Console, the `vitehub` CLI, Agents, or server code | Someone who edits the files and commits |
| When a change goes live | When you publish | After a commit, a build, and a deploy. A `github()` Source is read at run time but stays read-only |
| Drafts, history, scheduling | Yes. Each save is a draft revision, and a publish can run later | None |
| Console editor | Yes. The section shows only when `defineContent()` has `collections` | No |
| What the app needs | A Workspace with retained history. The default store sets it up with a Database and a Blob store, when `@vite-hub/cms` is installed | The files |
| Best for | Posts, pages, and data that editors change while the app runs | Docs next to the code that they describe |

## Start with collections

Use a collection first. A change or a publish goes live with no build and no deploy, and a draft can be seen before it is live, for example through a [shared preview link](/docs/content/cli#share). Editors work in the [Console](/docs/content/console), and the `vitehub` CLI and Agents use the same operations.

`pnpm vitehub add content` writes this file. [Get started](/docs/content/get-started) publishes the first document:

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

## Use Sources for files that change with the code

Use a Source when the documents belong to the code: documentation next to the feature that it explains, reviewed in pull requests like any file. A Source needs no Database and no Blob store.

```ts [server/content.ts]
import { defineContent } from 'vite-hub/content'
import { glob } from 'vite-hub/source'

export default defineContent({
  sources: {
    docs: glob({ cwd: 'docs', include: '**/*.md' }),
  },
})
```

`docs` is a Source. A Source is a place that Content reads documents from. This one reads every `.md` file in the `docs` folder of your project. A build parses the files and ships them with the server, so every host serves them. `vite dev` parses them live, so an edit shows at once. See [Sources parsed at build](/docs/content/configure#sources-parsed-at-build).

Create the Markdown file:

```md [docs/intro.md]
# Hello from Content

This page came from a local Source.
```

Create an API route that reads it:

```ts [server/api/guide.get.ts]
import { defineEventHandler, HTTPError } from 'vite-hub/server'
import content from '../content'

export default defineEventHandler(async () => {
  const page = await content.get('/intro')
  if (!page) throw new HTTPError({ status: 404, message: 'Page not found' })
  return page
})
```

`content.get('/intro')` finds `docs/intro.md` and returns it as a document. When no document has the path, it returns `null`, so the route sends a 404. The generated `/api/content/get/<path>` route returns `null` with status 200 for a missing path.

Start the dev server with `pnpm dev`, then call the route:

```bash [commands/request]
curl http://localhost:3000/api/guide
```

The response is the `Hello from Content` document, as JSON:

```json [output/guide.json]
{"path":"/intro","data":{},"meta":{"issues":[],"issueRules":{},"readingTime":{"words":10,"minutes":1},"key":"docs/intro.md","source":"docs","stem":"intro","extension":".md","kind":"document","type":"text/markdown","partial":false,"hash":"5760765759451925"},"nodes":[["typeset-styles",{}],["h1",{"id":"hello-from-content"},"Hello from Content"],["p",{},"This page came from a local Source."],["motion-runtime",{}]]}
```

`nodes` is the body of the file. The first node, `typeset-styles`, loads comark-ui's prose styles, and the `# Hello from Content` heading follows it. The last node, `motion-runtime`, starts comark-ui's motion layer for buttons, links, and tabs.

You can read the same document in browser code with `createContentClient()`. It calls the routes that Content adds to your server under `/api/content`:

```ts [app/utils/content.ts]
import { createContentClient } from 'vite-hub/content/client'

export const content = createContentClient()

await content.get('/intro')
```

## Use both

One `defineContent()` can hold `sources` and `collections`. They share one namespace, so a collection cannot reuse the name of a Source. Keep the repository files in a Source and the editable documents in a collection:

```ts [server/content.ts]
import { defineContent } from 'vite-hub/content'
import { documents } from 'vite-hub/content/collections'
import { glob } from 'vite-hub/source'
import { z } from 'zod'

export default defineContent({
  sources: {
    docs: glob({ cwd: 'docs', include: '**/*.md' }),
  },
  collections: {
    posts: documents({ path: 'posts/**/*.md', fields: { title: z.string() } }),
  },
})
```

See [Sources and collections together](/docs/content/configure#sources-and-collections-together).

## Keep the documents in the repository and still edit at run time

When the Markdown files must stay in your repository, keep using a collection and choose the GitHub store. Documents are files in your repository. A save is a commit on a draft branch, and a publish is a commit on `main`, or a pull request. Editors still work in the Console, with no build and no deploy for a publish. A checkout and the Console meet in Git. See [GitHub store](/docs/cms/configure#github-store).

## Share base documents across tenants

With `tenants` in `defineContent()`, a collection with `tenants: 'override'` gives each tenant the published base documents, and a tenant saves its own version of any of them. Seed files of the collection follow the repository on each deploy, deleted files included. `vitehub content revert` and `rebase` manage a tenant's changes. See [Base documents in every tenant](/docs/cms/configure#base-documents-in-every-tenant).

## Move existing Markdown into a collection

To move files that a Source reads into a collection, import them once as drafts, publish them, and delete the files. See [Import existing Markdown](/docs/cms/configure#import-existing-markdown).

## Next steps

- [Get started](/docs/content/get-started): publish your first document.
- [Configure](/docs/content/configure): every option of `defineContent()`, access rules, and search.
- [Server API](/docs/content/server-api): every method of `content`.
