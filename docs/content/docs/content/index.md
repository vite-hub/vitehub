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
| Read-only files and paged routes | [Source](/docs/source) |

## Hosts

::support-matrix{rows="content"}
::

The default store uses Database and Blob. The [GitHub store](/docs/cms/configure#github-store) replaces Blob but keeps editor sessions and leases in Database.

## What you get

- [Draft and publish](/docs/content/configure#document-collections): save drafts and validate fields at publish time.
- [Read and list](/docs/content/server-api#runtime-api): query from server code or Nitro 3 routes. Full-text `content.search()` requires the [`sqlite-full-text-search` plugin](/docs/content/configure#providers).
- [Preview and edit leases](/docs/content/editing-together): preview drafts and prevent conflicting edits.
- [Scheduling](/docs/content/scheduling): queue publishes with Database and Blob. [SEO](/docs/content/seo): generate sitemaps and head tags.
- [CLI](/docs/content/cli) and [Agent Capability](/docs/content/agent-capability): script edits and publishes, or grant Agents scoped tools.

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
