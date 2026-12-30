---
title: Content
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Let people edit Markdown drafts and publish them with no deploy, and read, list, and search the documents, or serve read-only files from your repository.
navigation.order: 1
icon: i-lucide-file-text
---

::product-hero{install="vitehub add content" headline="Edit Markdown drafts, publish with no deploy." tagline="Define collections with `defineContent()` from `vite-hub/content` and `documents()` from `vite-hub/content/collections`. Query, search, and publish."}
  :landing-demo{name="content"}
::

## How it works

::how-it-works
### [Define the fields](/docs/content/configure#drafts-in-progress)

A draft can be incomplete. Publish checks every field.

```ts [server/content.ts] {4-7} fragment
collections: {
  posts: documents({
    path: 'posts/**/*.md',
    fields: {
      title: z.string(),
      date: z.coerce.date(),
    },
  }),
},
```

| Post without a `date` | Result |
| --- | --- |
| Save | Draft stored, 1 field issue |
| Publish | `CONTENT_INVALID`, nothing is published |

### [Publish without a build](/docs/content/get-started#publish-without-a-build)

Visitors read only published posts. The server does not restart.

```sh [Terminal] {1} fragment
pnpm vitehub content publish --collection posts --id hello-world
```

| `GET /api/content/get/posts/hello-world` | Body |
| --- | --- |
| Before publish | `null` |
| After publish | The post as JSON, title `Hello world` |
::

## Use it when

| You need | Use |
| --- | --- |
| Editable Markdown collections with drafts and search | Content |
| Ready-made CMS stores and editor roles | [CMS](/docs/cms) |
| Read-only files and paged routes | [Source](/docs/source) |

## Hosts

::support-matrix{rows="content"}
::

The default store uses Database and Blob. The [GitHub store](/docs/cms/configure#github-store) replaces Blob but keeps editor sessions and leases in Database.

## Limits

- Content caches up to 32 MB of file text per runtime. `updatedAt` returns `null` past 5,000 revisions.
- Preview tokens last 60 seconds to 24 hours (default: 1 hour). Production needs a 32-byte `VITEHUB_CONTENT_KEY`.
- Presence lasts 45 seconds. Edit leases last 5 minutes per renewal and stop blocking after 15 minutes idle.

See [Limits and errors](/docs/content/limits-and-errors).

## Next

- [Write and publish a document](/docs/content/get-started)
- [Read the server API](/docs/content/server-api)

::agent-only
Use Content to store, edit, publish, query, search, and serve Markdown and data documents through Comark. Add it with `vitehub add content`, which writes `server/content.ts` using `defineContent()` from `vite-hub/content` and `documents()` from `vite-hub/content/collections`. Start with `collections` for runtime drafts and publishing; add `sources` for read-only repository files. Only one `server/content.ts` may exist (`SOURCE_B0007`), and it must use `export default defineContent({ ... })` (`SOURCE_B0008`).

Use the Content CLI (`vitehub content list|show|status|diff|edit|publish|schedule --json`) against a running Vite + Nitro dev server, or pass `--url` for a deployed app with Console on. `edit` respects edit leases unless `--override-lease` is passed.

Keep Source access explicit (`authorize` or `access: 'public'`) and validate frontmatter schemas. Prove one local `content.get()` query, one filtered or searched query, a rejected invalid publish (`CONTENT_INVALID`), and missing content handling.
::
