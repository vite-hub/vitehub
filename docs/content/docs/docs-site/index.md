---
title: Docs site
layout: landing
navigation.title: Overview
description: Turn a folder of Markdown files into a documentation site with navigation, search, tutorials, agent resources, and a docs assistant.
navigation.order: 1
icon: i-lucide-library
---

::product-hero{headline="Turn Markdown folders into a Nuxt docs site." tagline="Add `vite-hub/docs/nuxt` for navigation, browser search, `/raw` copies, `llms.txt`, and `/mcp`." hosts="Node, Cloudflare"}
  :landing-demo{name="docs-site"}
::

::code-tree
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/docs/nuxt'],
  docs: {
    // Name in titles, the rail, and llms.txt
    site: { name: 'Lumen', url: 'https://lumen.example.com' },
  },
})
```

````md [content/docs/guide/install.md]
---
title: Install Lumen
description: Install the lumen binary with pnpm.
---

Install the binary globally:

```sh
pnpm add -g lumen-cli
```
````

```yaml [content/docs/guide/.navigation.yml]
title: Guide
icon: i-lucide-book-open
```
::

`@vite-hub/docs` is a Nuxt module. Each folder in `content/docs/` is a section, and each Markdown file in it is a page. The module adds a shell, search, and a Markdown copy of each page for coding agents. [vitehub.dev](https://vitehub.dev) uses it.

## Pick it when

Pick Docs site for a Nuxt docs shell. Pick Content for custom pages or non-Nuxt Vite apps.

::product-features
  :::product-feature-item{title="Run inside a Nuxt app" icon="i-lucide-square-plus" to="/docs/docs-site/nuxt-app"}
  Serve `content/docs/` at `/docs` and keep your pages. Needs Nuxt UI. Pages are read at build time.
  :::

  :::product-feature-item{title="Serve Markdown to coding agents" icon="i-lucide-bot" to="/docs/docs-site/configure#agent-resources"}
  Get `/raw` Markdown copies, `llms.txt`, `sitemap.xml`, and `/mcp` with no setup.
  :::

  :::product-feature-item{title="Pick layouts and shell parts" icon="i-lucide-layout-template" to="/docs/docs-site/configure#layouts"}
  Use layouts such as `article`, `tutorial`, or `landing`, or add a same-named component to replace shell parts.
  :::

  :::product-feature-item{title="Add comments, CMS, or assistant" icon="i-lucide-message-square" to="/docs/docs-site/assistant"}
  With `vite-hub/nuxt`, add Comments, CMS edits through a pull request, or an assistant on your ChatGPT plan.
  :::
::

## Next

- [Start a docs site](/docs/docs-site/get-started)
- [Configure the docs site](/docs/docs-site/configure)
- [Read docs site limits](/docs/docs-site/limits-and-errors)

## Defaults first

The design follows the comark-ui site: Geist, neutral grays, small radii, hairline rings, and a faint grain. Every option has a default, so a site name is enough to start. To change a default, edit one option in `nuxt.config.ts`, one frontmatter field, or one component. See [Configure](/docs/docs-site/configure).

## Reference and limits

The [Server API](/docs/docs-site/server-api) lists every module option, frontmatter field, export, and route. [Limits and errors](/docs/docs-site/limits-and-errors) lists what the module does not do yet and how to fix each error.

## Use without ViteHub

The module also works in a Nuxt app without `vite-hub`. Install `@vite-hub/docs` and add `@vite-hub/docs/nuxt` to `modules`:

```bash pm [commands/install-alone]
pnpm add @vite-hub/docs
```

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['@vite-hub/docs/nuxt'],
  docs: { site: { name: 'Lumen' } },
})
```

Import the other paths from `@vite-hub/docs` too, such as `createDocsManifest()` from `@vite-hub/docs/server`. Without `vite-hub/nuxt`, the site has no [Comments](/docs/docs-site/configure#comments) and no [assistant](/docs/docs-site/assistant).
