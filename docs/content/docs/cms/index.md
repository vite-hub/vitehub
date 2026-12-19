---
title: CMS
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Store editable Markdown, JSON, and YAML documents from one file, edit them in the Console, and publish them to your site or to a pull request.
navigation.order: 1
icon: i-lucide-newspaper
---

::product-hero{install="vitehub add content"}
  ## Write Markdown together and publish from ViteHub.

  Edit a draft in the [CMS demo](/cms). Store your own drafts in Blob or GitHub.

  :landing-demo{name="cms"}
::

## Use it when

| You need | Use |
| --- | --- |
| Ready-made draft storage and editor roles | CMS |
| Read-only Sources or a custom Workspace | [Content](/docs/content) |
| SQL tables with Drizzle migrations | [Database](/docs/database) |

## Hosts

::support-matrix{rows="content"}
::

[Compare CMS hosts](/docs/cms/hosts).

## What you get

- [Automatic storage wiring](/docs/cms/configure#what-the-store-adds): both stores use Workspace and a Database for editor sessions. Run `vitehub database generate` once.
- [Blob and Database store](/docs/cms/get-started#keep-the-default-store): keeps drafts, revisions, and schedules.
- [GitHub store](/docs/cms/configure#github-store): commits drafts to `vitehub/content` and publishes to `main`.
- [Pull request publishing](/docs/cms/configure#pull-request-mode): set `publish: 'pr'` for review before publication.
- [Editor roles](/docs/cms/access): control who can edit and publish with `cmsContentAuthorize` and Better Auth `admin()`.
- [Tenants](/docs/cms/tenants): keep separate content for each site of one app, with a role per tenant and a tenant picker in the Console.

## Limits

- `store` in `server/content.ts` must use literal values; dynamic objects fail with `CONTENT_B0001`.
- GitHub store rejects schedules with `CONTENT_R0016`, caches branch heads for 5 seconds, and scans up to 100 draft ancestors.
- About 600 unpublished documents fit the 64 KiB metadata limit. Pre-creation pull request reservations expire after 5 minutes.

See [Limits and errors](/docs/cms/limits-and-errors).

## Next

- [Choose where CMS keeps documents](/docs/cms/get-started)
- [Write components in Markdown](/docs/cms/markdown-components)
- [Read the server API](/docs/cms/server-api)

::agent-only
CMS (`@vite-hub/cms`) provides the storage backend and role policies for Content document collections. Install it with `vitehub add content`. When `server/content.ts` defines `collections` without `workspace`, ViteHub wires Workspace and a Database for editor sessions for both stores. The default store also adds Blob and Database history tables. Run `vitehub database generate` once to write migrations.

Keep `store` in `server/content.ts` as an object of static literals (`CONTENT_B0001`). Do not reuse a Workspace name from `server/workspaces/` (`WORKSPACE_B0003`). For GitHub storage, set `store: { repo: 'owner/name' }` and `VITEHUB_GITHUB_TOKEN`, enable KV on serverless hosts to cache trees, and set `publish: 'pr'` for pull request publishing. GitHub store does not support `content.schedule()` (`CONTENT_R0016`).

Import `cmsAccess`, `cmsContentAuthorize`, `cmsCommentsAuthorize`, and `cmsConsoleAuthorize` from `vite-hub/cms/access` to pair with Better Auth `admin()`. Without `authorize`, `content.can()` denies every action. On a two-sided GitHub conflict (`WORKSPACE_CONFLICT`), [read the published version and reapply your edit](/docs/cms/limits-and-errors#changed-on-both-sides) before saving with `ifPublishedDigest` and `ifDigest`.

For a Markdown body, read [the component contract](/docs/cms/markdown-components) before editing a fence. Keep references and unknown blocks intact.

Prove the CMS by saving a draft, verifying an invalid draft fails `publish()` with `CONTENT_INVALID`, and publishing a valid draft via `vitehub content publish`.
::
