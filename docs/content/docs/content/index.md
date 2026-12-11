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

## Use it when

| You need | Use |
| --- | --- |
| Editable Markdown collections with drafts and search | Content |
| Ready-made CMS stores and editor roles | [CMS](/docs/cms) |
| Raw read-only file loaders and paged routes | [Source](/docs/source) |

## Hosts

::support-matrix{rows="content"}
::

Editable collections use Database plus Blob, or GitHub.

## What you get

- [Draft and publish](/docs/content/configure#document-collections): save drafts in the default store or a Workspace. `publish()` rejects invalid fields.
- [Read, list, and search](/docs/content/server-api#runtime-api): call `content.get()`, `navigation()`, and `search()`, or `/api/content` on Nitro 3.
- [Preview and edit leases](/docs/content/editing-together): sign draft preview tokens and guard edits on SQLite, libSQL, D1, and Postgres.
- [Scheduling and SEO](/docs/content/scheduling): schedule publishes on Blob plus Database and build sitemaps and head tags.
- [CLI and Agent Capability](/docs/content/agent-capability): edit and publish via `vitehub content` or grant Agents scoped tools.

## Limits

- Content caches 32 MB of file text per runtime. `updatedAt` stops after 5,000 revisions.
- Preview tokens live 60 seconds to 24 hours, default 1 hour, needing a 32-byte `VITEHUB_CONTENT_KEY` in production.
- Presence lasts 45 seconds; edit leases last 5 minutes and clear after 15 minutes idle. Generated routes need Nitro 3.

See [Limits and errors](/docs/content/limits-and-errors).

## Next

- [Write and publish a document](/docs/content/get-started)
- [Read the server API](/docs/content/server-api)

::agent-only
Use Content to store, edit, publish, query, search, and serve Markdown and data documents through Comark. Add it with `vitehub add content`, which writes `server/content.ts` using `defineContent()` from `vite-hub/content` and `documents()` from `vite-hub/content/collections`. Start with `collections` for runtime drafts and publishing; add `sources` for read-only repository files. Only one `server/content.ts` may exist (`SOURCE_B0007`), and it must export `content` or a default export (`SOURCE_B0008`, `CONTENT_UNDEFINED`).

Use the Content CLI (`vitehub content list|show|status|diff|edit|publish|schedule --json`) against a running Vite + Nitro dev server, or pass `--url` for a deployed app with Console on. `edit` respects edit leases unless `--override-lease` is passed.

Keep Source access explicit (`authorize` or `access: 'public'`) and validate frontmatter schemas. Prove one local `content.get()` query, one filtered or searched query, a rejected invalid publish (`CONTENT_INVALID`), and missing content handling.
::
