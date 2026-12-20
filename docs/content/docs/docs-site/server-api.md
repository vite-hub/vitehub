---
title: Docs site server API
description: The imports of @vite-hub/docs, every module option and frontmatter field, the routes and files that the module adds, and how to inspect them.
navigation.title: Server API
navigation.order: 6
icon: i-lucide-code-2
---

## Imports

| Import | Use |
| --- | --- |
| `vite-hub/docs/nuxt` | The Nuxt module for `modules`. Types: `DocsModuleOptions`, `DocsSiteOptions`, `DocsStartOptions`, `DocsCommentsOptions`, and `DocsPublicConfig`. |
| `vite-hub/docs` | The frontmatter schema, the manifest types, and the navigation helpers. |
| `@vite-hub/docs/navigation` | Only the navigation helpers. `vite-hub/docs` exports them too. |
| `vite-hub/docs/server` | Read a content folder without Nuxt: `createDocsManifest()`, `createDocsParser()`, `docsSearchSections()`, `toRawMarkdown()`, and `docsPageResponse()`. `checkDocsLinks()` runs the built-HTML link check on an output folder. |
| `vite-hub/docs/assistant` | `docsAssistant`, `docsRateLimit()`, `docsPageFromBody()`, and `docsPageContextKey`. It needs `@vite-hub/agent`. |

Each `vite-hub/docs/*` path re-exports the same path of `@vite-hub/docs`. A site without `vite-hub` imports `@vite-hub/docs/*`, as [Use without ViteHub](/docs/docs-site/nuxt-app#use-without-vitehub) shows.

## Module options

Set these under `docs` in `nuxt.config.ts`. All are optional.

| Option | Type | Default | Use |
| --- | --- | --- | --- |
| `dir` | `string` | `'content'` | Folder of Markdown pages, relative to the app root. |
| `sources` | `Array<string \| Source \| { source, mount?, exclude?, frontmatter? }>` | None | Pages from more than one place, in place of `dir`: folders relative to the app root, or Sources such as `glob()` and `github()` from `vite-hub/source`. See [Pages from other places](/docs/docs-site/configure#pages-from-other-places). |
| `base` | `string` | `'/docs'`, or `'/'` without a `docs/` folder in `dir` | URL prefix whose folders are sections. With `sources`, the default is always `'/docs'`. If all pages are outside the default base, setup warns with [`DOCS_BASE_EMPTY`](/docs/docs-site/diagnostics/docs_base_empty). Set `base: '/docs'` to keep them standalone without the warning. |
| `site.name` | `string` | `'Docs'` | Name in titles, the rail, llms.txt, and the MCP server. |
| `site.url` | `string` | `''` | Canonical origin, such as `https://lumen.example.com`, for canonical links, raw Markdown links, llms.txt, and the sitemap. |
| `site.description` | `string` | `''` | llms.txt description. |
| `site.logo` | `string \| { light: string, dark?: string }` | None | A string is a one-color SVG mask. The object shows images in their original colors, with `dark` in dark mode when set. |
| `site.badge` | `{ label, tooltip? }` | None | A short label after the name, such as `beta`. |
| `categories` | `string[]` | `[]` | Order of section categories in the rail and the catalog. |
| `railExclude` | `string[]` | `[]` | Categories that the catalog lists but the rail leaves out. |
| `groups` | `DocsGroup[]` | `[]` | Rail items that hold several sections. A `DocsGroup` is `{ title, icon?, sections? }`. `sections` lists section ids; a section can also join with `group` in its `.navigation.yml`. See [Groups](/docs/docs-site/configure#groups). |
| `start` | `{ section, links? }` | None | The section new readers open first, plus site pages listed at its top. The header and error page link to them. |
| `embed` | `{ header?, rail?, search? }` | `{ header: false, rail: false, search: 'host' }` | What the docs draw in an app with its own `app.vue`: the header, the section rail, and the search dialog (`'own'` or `'host'`). Ignored when the docs own the app. See [Put the docs in your own shell](/docs/docs-site/nuxt-app#put-the-docs-in-your-own-shell). |
| `socials` | `DocsLink[]` | `[]` | Community links at the foot of the docs sidebar, in the header of other pages, or in its menu on narrow screens. A `DocsLink` is `{ label, to, icon? }`. |
| `footer` | `DocsLink[]` | `[]` | Site pages linked at the end of every docs page, such as About and Privacy, so each one has a link to it. |
| `builtWith` | `boolean` | `true` | A "Built with ViteHub Docs" line at the end of every docs page. `false` removes it. |
| `banner` | `string` | None | One line above every docs page. |
| `sitemap` | `string[]` | `[]` | More paths for `/sitemap.xml`. Every docs page is in it already. |
| `github` | `{ repo, branch?, dir? }` or `false` | `false` | The repository of the site. The shell links to `https://github.com/<repo>`. `branch` (default `main`) and `dir` (default the `dir` option) are in `useDocsConfig().github` for your own components. |
| `icons` | `Partial<DocsIcons>` | Lucide fallbacks | Icons of the rail and the sidebar: `rail`, `sections`, `pages`, `aliases`, `family`, `page`, and `section`. See [Icons](/docs/docs-site/configure#icons). |
| `mcp` | `{ name?, guide? }` or `false` | On, named after `site.name` | The MCP server at `/mcp`. `guide` is a page that explains how to connect it. |
| `llms` | `{ details?, sections?, report? }` | None | More text for `/llms.txt`: `details` under the site description, and `sections` of links, `[{ title, description?, links }]`, before the page sections. `report` is on when `github` is set: `/llms.txt`, `/llms-full.txt`, and each `/raw/<page>.md` tell agents to draft an issue for the user at `https://github.com/<repo>/issues` when something does not work as written. `{ url }` names another tracker, and `false` turns it off. |
| `linkChecker` | `false` or `{ excludeLinks?, excludePages?, ignoreFragments?, redirect? }` | On | First, `vitehub content check` checks links in Markdown, including pages that are not prerendered, and reports broken links by file and line. Then `nuxt-link-checker` checks the prerendered pages. Finally, `checkDocsLinks()` checks same-site `href` and `src` targets in the built HTML. A target needs an output file or a known runtime route. Fragments targeting built HTML must match an `id` or `name`, including on other pages. A link with a trailing slash, such as `/docs/kv/`, fails when the page is `/docs/kv`, because the site and static hosts redirect it. The Markdown and built-HTML checks stop the build with [`DOCS_LINKS_BROKEN`](/docs/docs-site/diagnostics/docs_links_broken). |
| `seoAudit` | `"warn" \| "error" \| boolean` | `"warn"` | Checks every prerendered page as a site audit does. `"warn"` reports one hint for each kind of problem, such as [`DOCS_SEO_TITLE_INVALID`](/docs/docs-site/diagnostics/docs_seo_title_invalid), in the build output and in `.vitehub/hints.json`. `"error"` or `true` stops the build with [`DOCS_SEO_FAILED`](/docs/docs-site/diagnostics/docs_seo_failed), and `false` turns the check off. Pages with `noindex` or a canonical link to another page are left out of the page checks. A `layout: playground` page needs no words, because its content is the editor. Every page must stay below 2 MB of HTML and must not link to a redirect page or to `/mcp`. |
| `ogImage` | `false \| { component? }` | On | Share images, rendered with `nuxt-og-image` while the build prerenders. `component` names the app's own template in `components/OgImage/`, which gets `title`, `description`, `site`, `section`, `logo`, and `host`. `false` turns them off. |
| `assistant` | `boolean` or `{ agent? }` | `false` | The [docs assistant](/docs/docs-site/assistant). `true` uses the Agent named `docs`. |
| `comments` | `boolean` or `{ database?, dialect?, overlay? }` | On with `vite-hub/nuxt` | [Comments](/docs/docs-site/configure#comments) on every page. The object goes to the `comments` option of `vite-hub/nuxt`. `false` sets `comments: false` there. |
| `rawMarkdown` | `(markdown, page) => string` | None | Rewrites a page before its agent copy is written. It can be async. |
| `markdownPages` | `boolean` | `true` | A Markdown copy of each app page that is not a docs page, converted from its HTML, at its URL plus `.md` and for `Accept: text/markdown`. See [Agent resources](/docs/docs-site/configure#agent-resources). |
| `parser` | `string` | None | Path of a module whose default export is `DocsParserOptions`: `{ comarkUi, examples, plugins }`. The page route, search, and Console drafts parse with it. See [Configure the parser](/docs/docs-site/configure#configure-the-parser). |

The module also configures the modules it installs: `llms` from `site`, and `agentDiscovery` with the page routes and MCP server card. Your own `llms` and `agentDiscovery` options win.

### Link checker options

`docs.linkChecker.excludeLinks` and the app's top-level `linkChecker.excludeLinks` are combined for all three checks. Use paths or regular expressions for exclusions that apply to all three; glob patterns such as `/assets/*.svg` work in the Markdown and built-HTML checks but not in `nuxt-link-checker`. The other top-level `linkChecker` options affect only `nuxt-link-checker`, which does not fetch remote URLs by default.

Under `docs.linkChecker`, `excludePages`, `ignoreFragments`, and `redirect` apply only to the built-HTML check. `excludePages` skips pages matching paths, globs, or regular expressions. `ignoreFragments` skips fragment validation for target paths where fragments represent app state. If `redirect(url)` returns a destination, links to that URL fail the check.

Separately, when link checking is on, Nitro validates exact redirect rules during initialization, even if no page links to them. Invalid rules stop the build with [`DOCS_REDIRECTS_BROKEN`](/docs/docs-site/diagnostics/docs_redirects_broken). See [Moved pages](/docs/docs-site/configure#moved-pages) for which targets are allowed.

## Frontmatter

| Field | Type | Default | Use |
| --- | --- | --- | --- |
| `title` | `string` | Required | Page heading, browser title, and search title. |
| `description` | `string` | None | Text under the heading, the meta description, and the llms.txt entry. |
| `tagline` | `string` | `description` | Text under the heading when it must differ from the meta description. `description` keeps its other uses. |
| `eyebrow` | `string` | none | Short label above the title, such as the documented package. |
| `credits` | `string` | None | Inline Markdown at the page end, such as projects the page builds on. The page route returns it parsed as `credits`. |
| `keywords` | `string` or `string[]` | None | Extra search words. One string splits at commas. Search ranks them like headings, below the title. |
| `icon` | `string` | `icons.page` | Sidebar icon, as an Iconify name. |
| `layout` | `'article'`, `'tutorial'`, `'landing'`, `'home'`, `'playground'`, or `'learn'` | `'article'` | See [Layouts](/docs/docs-site/configure#layouts). |
| `tutorial` | `'project'` or `'quickstart'` | None | Stored in the manifest for your tutorials catalog. |
| `codePanel` | `boolean` | `false` | Tutorials only. Shows the current step's files beside the text. |
| `sidebar` | `boolean \| "collapsed"` | `true`, `"collapsed"` on `playground` and `learn` | `false` hides the left navigation on this page. `"collapsed"` starts it as a narrow column that the reader opens. |
| `toc` | `boolean` | `true`, `false` on `landing`, `home`, `playground`, and `learn` | `false` hides the "On this page" outline. |
| `navigation` | `false` or `{ title?, order?, group?, kind?, panel? }` | Listed | `false` keeps the page out of the sidebar. `title` is the sidebar label, `order` sorts the pages, and `group` is a sidebar heading. `kind` is stored in the manifest. `panel: true` on the `index.md` of a folder inside a section makes the folder a [panel](/docs/docs-site/configure#panels). |
| `examples` | `{ id, label, group?, description?, dir, open?, preview? }[]` | Required on `playground` | The apps of a playground, in menu order. `dir` is relative to the app root. See [Workspace pages](/docs/docs-site/configure#workspace-pages). |
| `tabs` | `{ value, label }[]` | None | `playground` only. More output tabs. `messages` renders `app/components/playground/PlaygroundTabMessages.vue`. |
| `render` | `string` | None | `playground` only. A module whose default export renders the files to HTML in the page, instead of a WebContainer. |
| `port` | `number` | `3000` | `playground` without `render`, and `learn`. The port of the dev server. |
| `fixture` | `string` | Required on `learn` | The folder of the app after the last step, in the `runnable.fixtures` folder. |
| `guide` | `'side'` or `'top'` | `'side'` | `learn` only. Where the step text goes. |
| `lesson` | `string` | This page | `learn` only. The URL of the docs page whose `::tutorial-step` blocks are the steps. |
| `preview` | `string` | `/` | `learn` only. The path that the preview opens. |
| `seo` | `{ title?, description?, image?, index? }` | None | Title and description for search engines, shares, and the search dialog, when they must differ from the page. `image` is the share image, a path in `public/` or a URL, or `false` for none; without it the build renders one. `index: false` marks the page `noindex` and leaves it out of the prerender, `sitemap.xml`, llms.txt, and the share images. See [Pages that search engines skip](/docs/docs-site/configure#pages-that-search-engines-skip). |

Dotted keys, such as `navigation.order: 2`, equal nested keys. `navigation: false` hides the page even when dotted keys set other navigation fields.

`docsPageSchema` validates these fields, and `docsPageFields` holds one Standard Schema per field.

### Section file

A `.navigation.yml` in a section folder, validated by `docsSectionSchema`.

| Field | Type | Default | Use |
| --- | --- | --- | --- |
| `title` | `string` | `index.md` title, then folder name | Section name in the rail, the sidebar, and the catalog. |
| `icon` | `string` | `index.md` icon, then `icons.section` | Section icon. |
| `order` | `number` | The folder position | Rail position. Lower comes first. |
| `category` | `string` | None | Rail group and catalog group. |
| `group` | `string` | None | Title of the section's [group](/docs/docs-site/configure#groups). A `groups` entry that lists the section wins. |
| `fold` | `boolean` | `false` | Folds each sidebar page group. See [Fold page groups](/docs/docs-site/configure#fold-page-groups). |
| `related` | `string[]` | `[]` | Section ids under Related in the sidebar. |

## Routes

| Route | From | Content |
| --- | --- | --- |
| Every page path | The catch-all page | The rendered page. Skipped when an app catch-all page, such as `pages/[...slug].vue`, answers every docs page. |
| `/api/_docs/page/<page>.json` | The module | The parsed page, its section, and the previous and next pages. `/api/_docs/page/index.json` is the home page. |
| `/api/_docs/search.json` | The module | The search index: one entry per `h2` and `h3`. |
| `/raw/<page>.md` | Content | The agent copy of a page. `/raw/index.md` is the home page. `<page>.md` and `Accept: text/markdown` return it too. |
| `/sitemap.xml` | Content | Every indexed page and the `sitemap` paths. |
| `/llms.txt`, `/llms-full.txt`, `/sitemap.md` | Content | The page index, every page in one file, and the Markdown sitemap. |
| `/.well-known/api-catalog`, `/robots.txt` | `nuxt-agent-discovery` | The API catalog and the AI crawler policy. |
| `/.well-known/skills/index.json`, `/.well-known/skills/<name>/SKILL.md` | `nuxt-agent-discovery` | Agent Skills from the `skills/` folder, if the app has one. |
| `/mcp` | Content | The MCP server with `list-pages` and `get-page`. Not added with `mcp: false`. |
| `/.well-known/mcp/server-card.json` | `nuxt-agent-discovery` | The MCP server card. Not added with `mcp: false`. |
| `/_vitehub/agents/<agent>/chat` | `vite-hub/nuxt` | The assistant chat, with `assistant` on. |
| `/_vitehub/comments/**`, `/_vitehub/page/tools` | `vite-hub/nuxt` | The Comments API and the page tools session, unless `comments: false`. |

A production build prerenders every page, its page JSON and agent copy, the search index, `/sitemap.xml`, `/sitemap.md`, `/llms.txt`, and `/llms-full.txt`, and follows links between pages.

## App aliases

| Alias | Content |
| --- | --- |
| `#docs/manifest` | The manifest. App and server import the same file. |
| `#docs/navigation` | The navigation helpers. |
| `#docs/components` | The Markdown block components, by name. |

## Inspect

The module writes its output to the Nuxt build folder:

| File | Content |
| --- | --- |
| `.nuxt/docs/manifest.mjs` | Every section and page, with the resolved title, path, file, layout, order, group, and flags. |
| `.nuxt/docs/raw/` | The agent copy of each page, as `/raw` serves it. |
| `.nuxt/docs/components.mjs` | The Markdown blocks that pages can use, and their files. |

To read the manifest without Nuxt, for example in a test, call `createDocsManifest()`. Like the build, it lists the pages and `.navigation.yml` files through ViteHub Content, and it rejects with `DOCS_CONTENT_INVALID` on the first invalid file:

```ts [scripts/docs-pages.ts]
import { createDocsManifest } from 'vite-hub/docs/server'

const manifest = await createDocsManifest({ dir: 'content', base: '/docs' })
for (const section of manifest.sections) {
  console.log(section.id, section.pages.map(page => page.path))
}
```

## Assistant exports

| Export | Use |
| --- | --- |
| `docsAssistant` | The Agent preset. Extend it with `defineAgent({ extends: docsAssistant })`. See [What the preset sets](/docs/docs-site/assistant#what-the-preset-sets). |
| `docsRateLimit(options?)` | The question limit, id `docs-rate-limit`. Options: `limit` (default `30`), `window` (default `'1h'`), `identity` (default: the whole site), and `trustedIpHeaders` (only with `identity: 'ip'` or `'auto'`). Counters live in process memory. |
| `docsPageFromBody(body)` | The open page path from a chat request body, or `''` if missing or not a plain path. |
| `docsPageContextKey` | The Agent run context key for the open page path: `'docsPage'`. |
