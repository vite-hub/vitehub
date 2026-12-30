---
title: Docs site
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Turn a folder of Markdown files into a documentation site with navigation, search, tutorials, agent resources, and a docs assistant.
navigation.order: 1
icon: i-lucide-library
---

::product-hero{install="pnpm add vite-hub @vite-hub/docs" headline="Turn Markdown folders into a Nuxt docs site." tagline="Add `vite-hub/docs/nuxt` in `nuxt.config.ts` for navigation, browser search, `/raw` copies, `llms.txt`, and `/mcp`."}
  :landing-demo{name="docs-site"}
::

## How it works

::how-it-works
### [Add a page](/docs/docs-site/configure#organize-the-content)

The folder sets the URL and the section.

```md [content/docs/guide/install.md] {2} fragment
---
title: Install Lumen
description: Install the lumen binary with pnpm.
---
```

| URL | Section | Sidebar |
| --- | --- | --- |
| `/docs/guide/install` | Guide | Install Lumen |

### [Serve it to agents](/docs/docs-site/configure#agent-resources)

The module adds these routes. They read the same Markdown files.

```ts [nuxt.config.ts] {1} fragment
modules: ['vite-hub/docs/nuxt'],
docs: {
  site: { name: 'Lumen', url: 'https://lumen.example.com' },
},
```

| Route | Answer |
| --- | --- |
| `/raw/docs/guide/install.md` | Markdown that starts with `# Install Lumen` |
| `/llms.txt` | Page index that starts with `# Lumen` |
| `/mcp` | Tools `list-pages` and `get-page` |
::

## Use it when

| You need | Use |
| --- | --- |
| A Nuxt docs shell with search, tutorials, and agent endpoints | Docs site |
| Editable Markdown collections or non-Nuxt Vite apps | [Content](/docs/content) |
| Custom app tools for external coding agents | [MCP server](/docs/mcp) |

## Hosts

| Host | Docs site support |
| --- | --- |
| [Node](/docs/hosts/node-self-hosted) | Nuxt, with or without `vite-hub` |
| [Cloudflare](/docs/hosts/cloudflare) | Nuxt, with or without `vite-hub` |

## Limits

- Requires Nuxt 4.7 (with `nitro`) or Nuxt 5.
- Manifests and routes are generated at build time; remote Sources like `github()` are not live-watched.
- No default `/docs` page without `content/docs/index.md`. Comments and the assistant require `vite-hub/nuxt`.

See [Limits and errors](/docs/docs-site/limits-and-errors).

## Next

- [Build your first docs site](/docs/docs-site/get-started)
- [Use without ViteHub](/docs/docs-site/nuxt-app#use-without-vitehub)
- [Read the server API](/docs/docs-site/server-api)

::agent-only
`@vite-hub/docs` is a Nuxt module for documentation sites (used by vitehub.dev). Add `vite-hub/docs/nuxt` in `nuxt.config.ts` inside a ViteHub app, or `@vite-hub/docs/nuxt` standalone without `vite-hub` (import helpers like `createDocsManifest()` from `@vite-hub/docs/server`). Without `vite-hub/nuxt`, Comments and the docs assistant are unavailable.

Install `@vite-hub/docs`, `comark`, `@comark/vue`, `@comark/html`, and `comark-ui` (plus `nitro` on Nuxt 4.7). Each folder in `content/docs/` is a section configured by `.navigation.yml`. Put agent-only instructions inside `::agent-only` blocks; they are omitted from HTML and included in `/raw/<page>.md`, `/llms-full.txt`, and page responses from `/mcp`. `/llms.txt` lists the pages.

Prove the site by loading a docs route in HTML, fetching `/raw/docs/<section>/<page>.md`, and checking `/llms.txt` and `DOCS_*` build diagnostics.
::
