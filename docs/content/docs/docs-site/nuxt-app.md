---
title: Add docs to a Nuxt app
description: Add a /docs section to the Nuxt app that you have. The app keeps its pages, its app.vue, its layouts, and its theme.
layout: tutorial
codePanel: true
navigation.title: Add to a Nuxt app
navigation.order: 3
icon: i-lucide-square-plus
---

Add docs to Acme, a Nuxt app that has a home page and a pricing page. At the end, `/docs` is a docs site with navigation, search, and Markdown copies for coding agents. `/` and `/pricing` are the same as before.

You need a Nuxt 4.7 app with the `nitro` package and ViteHub 0.5.1 or newer, or a Nuxt 5 app. See [Install the module](/docs/frameworks/nuxt#install-the-module). For a site that is only docs, start with [Build your first docs site](/docs/docs-site/get-started).

::tutorial-step{title="Install the module"}
## Install the module

```bash [commands/install]
pnpm add vite-hub @vite-hub/docs
```

Register the module and give the docs a name. Turn on the docs header, section rail, and search for this tutorial.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/docs/nuxt'],
  docs: {
    site: { name: 'Acme', url: 'https://acme.dev' },
    embed: { header: true, rail: true, search: 'own' },
  },
})
```

`url` is the public origin. llms.txt, canonical links, and the Markdown copies use it.

::

::tutorial-step{title="Check app.vue"}
## Check `app.vue`

The app keeps its own `app.vue`. Wrap `<NuxtPage />` in `<NuxtLayout>` to render the docs navigation.

```vue [app/app.vue]
<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
```

The development server warns when the layout is missing. Keep any providers your own pages use.

::

::tutorial-step{title="Write the docs"}
## Write the docs

Put the pages in `content/docs/`. A page's URL is its path in the folder, so `content/docs/guide/install.md` is `/docs/guide/install`. Each folder is a section.

```md [content/docs/index.md]
---
title: Acme docs
description: Set up Acme and ship your first project.
---

Start with [Install](/docs/guide/install).
```

````md [content/docs/guide/install.md]
---
title: Install
description: Install the acme package.
---

```sh
pnpm add acme
```
````

::

::tutorial-step{title="Read the docs"}
## Read the docs

```bash [commands/dev]
pnpm dev
```

Open `http://localhost:3000/docs/guide/install`. The page has the docs sidebar, the outline, and search on `⌘K`. Open `http://localhost:3000/`: the home page of the app has its own layout and its own colors.

Read the page as a coding agent:

```bash [commands/agent-copy]
curl http://localhost:3000/raw/docs/guide/install.md
```

::

::tutorial-step{title="Build"}
## Build

```bash [commands/build]
pnpm build
```

The build prerenders each docs page and its page data. It does not crawl the links on these pages, so `/` and `/pricing` stay server-rendered as before.

::

## What the module changes in your app

The module adds the docs and leaves the rest of the app as it is:

| Part | Docs pages | The app's own pages |
| --- | --- | --- |
| Routes | A catch-all page at `/docs/**`. | Unchanged. A static page, such as `pages/docs/faq.vue`, wins over the docs page. `pages/[...slug].vue` keeps every path outside `/docs`. |
| `app.vue`, layouts, error page | The `docs` and `docs-article` layouts draw the docs header, sidebar, and search. | Unchanged. A missing docs page shows the app's error page. |
| Design | The docs design. Its CSS applies below the `vh-docs` class, which the docs layouts set on `<html>`. | Unchanged. `app.config.ts` stays as written. |
| Head | Title template, canonical link, and share tags. | Unchanged. |
| Prerender | Every docs page. | Not crawled. |

It also adds these routes at the root of the app: `/raw/**` for the Markdown copies, `/llms.txt`, `/llms-full.txt`, `/sitemap.md`, `/sitemap.xml`, `/mcp`, and `/api/_docs/**`. `docs: { mcp: false }` removes `/mcp`. See [Agent resources](/docs/docs-site/configure#agent-resources).

To serve the docs at another prefix, rename the folder and set `base`: `content/help/` with `docs: { base: '/help' }` is at `/help`. To make the docs the whole site, leave out `content/docs/` and write the sections in `content/`. See [Organize the content](/docs/docs-site/configure#organize-the-content).

## Put the docs in your own shell

A host app that has its own header, section links, and `⌘K` search can keep them. In an app with its own `app.vue`, the docs draw only the sidebar and the page. Remove `embed` from the tutorial configuration or set it to these defaults in `nuxt.config.ts`:

```ts [host/nuxt.config.ts] fragment
export default defineNuxtConfig({
  modules: ['vite-hub/docs/nuxt'],
  docs: {
    site: { name: 'Acme', url: 'https://acme.dev' },
    embed: { header: false, rail: false, search: 'host' },
  },
})
```

| Option | Default | What it does |
| --- | --- | --- |
| `header` | `false` | Draws the docs header. Off, `--ui-header-height` is `0px`. |
| `rail` | `false` | Draws the rail of sections. Off, the sidebar lists every section. |
| `search` | `'host'` | `'own'` keeps the docs search dialog. `'host'` leaves it to the app. |

The mobile menu is part of the docs header. Without the header, narrow screens have no docs menu, so the app adds its own button for the sidebar.

With `search: 'host'`, the docs search button sets the `docs:search` state. Set the same state to `true` in your app’s `⌘K` handler. Mount `<HostSearch />` in `app.vue` and fill it with `useDocsSearchResults()`. It queries the index of the docs dialog. Each hit has a `title`, a `section`, a `snippet`, and a `path` for `navigateTo()`. An empty query gives an empty list:

```vue [app/components/HostSearch.vue] fragment
<script setup lang="ts">
const open = useState('docs:search', () => false)
const query = ref('')
const search = useDocsSearchResults()
const results = ref<Awaited<ReturnType<typeof search>>>([])
watch(query, async value => { results.value = await search(value) })
</script>

<template>
  <dialog :open="open">
    <button type="button" @click="open = false">Close</button>
    <input v-model="query" placeholder="Search" />
    <ul>
      <li v-for="hit in results" :key="hit.path">
        <NuxtLink :to="hit.path" @click="open = false">{{ hit.title }}</NuxtLink>
        <p>{{ hit.snippet }}</p>
      </li>
    </ul>
  </dialog>
</template>
```

Place the GitHub star count and the social icons in your own footer with `<DocsFooterLinks />`. It reads `socials` and `github` from the docs config. `DocsArticle` and `DocsOutline` are public too, for an app that draws docs pages in its own layout.

## Use without ViteHub

Before configuring the module, install any missing peers from `comark`, `@comark/vue`, `@comark/html`, and `comark-ui`. On Nuxt 4.7, install `nitro` too. Without it, setup stops with [`DOCS_NITRO_3_MISSING`](/docs/docs-site/diagnostics/docs_nitro_3_missing).

The module also works in a Nuxt app without `vite-hub`. Install `@vite-hub/docs` and replace `vite-hub/docs/nuxt` with `@vite-hub/docs/nuxt` in `modules`, keeping your app's other modules and styles:

```bash pm [commands/install-alone]
pnpm add @vite-hub/docs
```

```ts [standalone/nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['@vite-hub/docs/nuxt'],
  docs: { site: { name: 'Lumen' } },
})
```

Import the other paths from `@vite-hub/docs` too, such as `createDocsManifest()` from `@vite-hub/docs/server`. Without `vite-hub/nuxt`, the site has no [Comments](/docs/docs-site/configure#comments) and no [assistant](/docs/docs-site/assistant).
