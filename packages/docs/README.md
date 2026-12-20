# @vite-hub/docs

[![npm version](https://img.shields.io/npm/v/@vite-hub/docs)](https://www.npmjs.com/package/@vite-hub/docs)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs/docs-site)

`@vite-hub/docs` turns a folder of Markdown files into a documentation site. It is a Nuxt module. It gives you the docs shell, four page layouts, search, a Markdown copy of each page for agents, llms.txt, an MCP server, and an optional docs assistant. [vitehub.dev](https://vitehub.dev) runs on it.

You write Markdown. The defaults give you a complete site. When a default does not fit, you change one option, one frontmatter field, or one component.

## Install

```sh
pnpm add @vite-hub/docs nuxt nitro comark @comark/vue @comark/html comark-ui
```

The docs server needs Nitro 3. Nuxt 4.7 builds the server with Nitro 3 when the app's `package.json` lists `nitro`. Without it, setup stops with `DOCS_NITRO_3_MISSING`. Nuxt 5 always runs Nitro 3, so there you can leave `nitro` out.

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    site: { name: "Acme", url: "https://docs.acme.dev" },
  },
})
```

The module installs ViteHub UI, Nuxt Icon, color mode, fonts, agent discovery, and the link checker. Content serves the agent files: `/raw/<page>.md`, `llms.txt`, `llms-full.txt`, `sitemap.md`, `sitemap.xml`, and the MCP server. Set `site.url` to the public origin: llms.txt, canonical links, and the raw Markdown links use it.

The module turns off Nuxt's idle prefetch of lazy chunks in the whole app, such as the editor and the comark blocks. A page loads the chunks that it renders. A link loads its page and payload when the reader points at it or focuses it, unless the app sets `experimental.defaults.nuxtLink.prefetchOn`.

The shell uses Lucide, Simple Icons, and VS Code Icons. Install `@iconify-json/lucide`, `@iconify-json/simple-icons`, and `@iconify-json/vscode-icons` to serve them from your app. Without them, `@nuxt/icon` gets them from the Iconify API.

Apps that use `vite-hub` add `vite-hub/docs/nuxt` to `modules` in place of `@vite-hub/docs/nuxt`, and import the root and the assistant from `vite-hub/docs` and `vite-hub/docs/assistant`.

### Add docs to an existing app

Put the pages in `content/docs/`. The module serves them at `/docs`, and the rest of the site stays the app's:

```txt
content/docs/
  index.md        → /docs
  guide/
    index.md      → /docs/guide
    install.md    → /docs/guide/install
```

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: { site: { name: "Acme", url: "https://acme.dev" } },
})
```

- The docs page answers only below `/docs`. The app keeps its own pages, its layouts, and its error page, also next to its own `pages/[...slug].vue`.
- The app keeps its `app.vue`. The docs layouts draw the sidebar and the page head on docs pages only. Wrap `<NuxtPage />` in `<NuxtLayout>` to use these layouts.
- The host draws its own header, section rail, and search. Set `embed: { header: true, rail: true, search: "own" }` to bring any of them back. The mobile menu is part of the header, so a host without it needs its own button for the sidebar.
- With `search: "host"`, the docs search button sets the `docs:search` state, and the host opens its own search from it. Without the header, `--ui-header-height` is `0px`.
- The build prerenders every docs page and crawls nothing else, so the app's own pages stay server-rendered.
- The docs theme applies to the docs pages only. The rest of the app keeps its theme. See [Theme](#theme).

## Content

```txt
content/
  index.md                    → /
  about.md                    → /about
  docs/
    index.md                  → /docs
    guide/
      .navigation.yml         section title, icon, order, category, group, fold
      index.md                → /docs/guide
      install.md              → /docs/guide/install
```

A page's URL is its path in the folder. With a `content/docs/` folder, the docs are at `/docs`. Without one, the docs are the whole site: `content/index.md` is `/`, and each folder in `content/` is a section. `content/docs/index.md` is the page at `/docs`. Without it, `/docs` is not found, and the Docs links open the first section. Each folder under `content/docs/` is a section: one entry in the rail and its own sidebar. A site with three sections or fewer, or with no section icons, has no rail: the sidebar lists every section with its pages. Pages outside `content/docs/`, such as `about.md`, render as plain articles under the site header. `dir` changes the content folder, and `base` sets the URL prefix of the sections when the default does not fit.

The module reads the folder at build time. In development it watches the folder. A body edit, a new or removed page, a title, or an order shows on the next page load without a restart, and the server code reloads once. The app restarts when adding or removing `content/docs/` changes the inferred base, or when a new page changes a route that the module adds at startup: the first page outside `/docs`, a page outside `/docs`, or any new page of an app with an `app.baseURL`, whose Markdown routes list each page. It also restarts for a new page when Nitro does not run in Vite (`experimental.nitroViteEnvironment: false`).

### Multiple sources and Markdown components

Read pages from more than one place with `sources`. It replaces `dir`. Each entry is a folder relative to the app root, a Source from `vite-hub/source`, such as `glob()` or `github()`, or `{ source, mount?, exclude?, frontmatter? }` with one of them. `mount` is the public path of the pages, `exclude` leaves out file globs, and `frontmatter` adapts metadata before schema validation.

The module reads `.md` and `.navigation.yml` files from every source through ViteHub Content at build time. In development, Nitro server assets read local folders while the module watches them. Builds copy remote sources into `.nuxt/docs/sources/docs-<index>/`, so a `github()` Source reflects its build-time branch. Production builds pack Markdown and rewritten agent copies into one gzip module to stay under Cloudflare's module limit. `glob()` Sources include dotfiles only when listed in `include` (such as `**/.navigation.yml`) and never read outside the app root.

`sources` configures the site pages, search, Markdown resources, and the pages that the docs assistant reads.

A page that the build generates, such as a list of the skills in a repository, is a `files()` Source. Its loader runs when the build reads the pages, so nothing writes the page into the content folder first:

```ts
import { readdir } from "node:fs/promises"
import { files } from "vite-hub/source"

async function skillCatalog() {
  const skills = await readdir("../skills")
  return ["---", "title: All skills", "---", ...skills.map(name => `- \`${name}\``)].join("\n")
}

export default defineNuxtConfig({
  docs: {
    base: "/",
    sources: ["content", { source: files({ "catalog.md": skillCatalog }), mount: "/skills" }],
  },
})
```

```ts
import { github, glob } from "vite-hub/source"

export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    base: "/",
    sources: [
      { source: "pages", exclude: ["partials/**"] },
      { source: "../packages/zoom/docs", mount: "/zoom" },
      { source: glob({ cwd: "guides", include: ["**/*.md", "**/.navigation.yml"] }), mount: "/guides" },
      { source: github({ repo: "acme/api", root: "docs" }), mount: "/api" },
    ],
    sections: { zoom: { category: "Packages", order: 1 } },
    components: "./markdown-components.ts",
  },
})
```

`sections` overrides `.navigation.yml` fields by section id. A source's synchronous `frontmatter(data, { file, path, markdown })` callback can supply generated titles or adjust fields. Its return value still passes the full docs schema. `file` stays relative to the source; `path` is the public page path.

The `components` module exports a default map of Comark tags to Vue components. Components passed directly to `DocsMarkdown` override that map. Both maps override app blocks in `components/content/`, which override the built-in Comark blocks and load on demand.

### Frontmatter

| Field | Default | Use |
| --- | --- | --- |
| `title` | Required | Page heading and browser title. |
| `description` | None | Text under the heading, the meta description, and the llms.txt entry. |
| `tagline` | `description` | Text under the heading, when it must differ from the meta description. |
| `eyebrow` | none | A short label above the title, such as the package that the page documents. |
| `credits` | None | Inline Markdown at the end of the page, such as `Icons from [Lucide](https://lucide.dev).` |
| `keywords` | None | Words that find the page in search besides its own text: a list, or one string with commas. They rank below the page title and with headings. |
| `icon` | `i-lucide-file-text` | Sidebar icon, as an Iconify name. |
| `layout` | `article` | `article`, `tutorial`, `landing`, `home`, `playground`, or `learn`. See [Workspace pages](#workspace-pages). |
| `sidebar` | `true`, `collapsed` on `playground` and `learn` | `false` hides the left navigation on this page. `collapsed` starts it as a narrow column that the reader opens. |
| `toc` | `true`, `false` on `landing`, `home`, `playground`, and `learn` | `false` hides the "On this page" outline. |
| `codePanel` | `false` | Tutorials only. Shows the files of the current step beside the prose. |
| `tutorial` | None | Tutorials only. `project` or `quickstart`, for your own tutorial catalog. |
| `navigation` | Listed | `false` keeps the page out of the sidebar. Or `{ title, order, group, kind, panel }`. See [Panels](#panels). |
| `examples`, `tabs`, `render`, `connect`, `env`, `port` | None | `layout: playground` only. See [Workspace pages](#workspace-pages). |
| `fixture`, `guide`, `lesson`, `preview`, `port` | None | `layout: learn` only. See [Workspace pages](#workspace-pages). |
| `seo` | None | `{ title, description, image, index }` for search results and shares when they must differ from the page. `image` is a path in `public/` or a URL, or `false` for no share image. `index: false` asks search engines not to index the page. See [Pages that search engines skip](#pages-that-search-engines-skip). |

Dotted keys work too, such as `navigation.order: 2`. A wrong field stops the build with `DOCS_CONTENT_INVALID`. In development, the terminal shows the error and the site keeps the last valid pages until you fix the file.

`.navigation.yml` in a section folder:

| Field | Use |
| --- | --- |
| `title` | Section name. Defaults to the title of `index.md`, then to the folder name. |
| `icon` | Section icon. |
| `order` | Position in the rail. Lower comes first. |
| `category` | Rail group and catalog group. List the categories in the `categories` option to order them. |
| `group` | Title of the group of the section. See `groups`. |
| `fold` | `true` folds each page group of the sidebar. The group of the current page opens itself. |
| `related` | Section ids listed under Related in the sidebar. |

### Panels

A long list of pages, such as one page for each error code, would bury the other pages of a section. Set `navigation.panel: true` on the `index.md` of a folder inside the section, and the folder becomes a panel:

- The section sidebar shows one link to the panel, with the number of its pages, after the section pages.
- On a page of the panel, the sidebar lists only the panel: a link back to the section, the panel Overview, and its pages by `navigation.group`. Each group folds. A page title that is a code, such as `QUEUE_DISABLED`, shows in monospace on one line. Search finds the panel pages by title, so the panel has no filter of its own.
- The rail keeps the reader in the panel. On `/docs/queue/diagnostics/queue_disabled`, the KV item opens `/docs/kv/diagnostics` when that folder is a panel too, and `/docs/kv` when it is not.
- Previous and next stay inside the panel.

```md [content/docs/queue/diagnostics/index.md]
---
title: Queue diagnostics
navigation.title: Diagnostics
navigation.panel: true
---
```

### Pages that search engines skip

`seo.index: false` adds `<meta name="robots" content="noindex, follow">` and leaves the page out of `sitemap.xml`, llms.txt, `llms-full.txt`, and the share images. The site search lists it by its title and description only. The build does not prerender the page: the server renders it on request, so a site with thousands of generated pages builds as fast as before. Links to the page stay valid for the link checker, and its raw Markdown copy stays at `/raw/...`. Use it for long tails of thin pages, such as one page for each error code, and keep the page that lists them indexed.

## Layouts and rails

- `article` is prose with the outline on the right.
- `tutorial` numbers each `::tutorial-step` block. With `codePanel: true`, a sticky panel on wide screens shows the file tree and the file that the reader is on. Code blocks named `commands/...` or `output/...`, and shell blocks, stay in the prose.
- `landing` is a wide Overview page without the outline. A section Overview ends with the catalog of every section.
- `playground` and `learn` fill the page with a code workspace. See [Workspace pages](#workspace-pages).
- `home` is a product home page under the site header, with no title, actions, sidebar, or outline. Your `components/content/` blocks, such as a `::product-hero`, take the full width. The Markdown between them, such as a heading, a list, or a code group, gets the prose styles and the width of a docs page. The page keeps its search entry, Markdown copy, and share image.

The left navigation (the section rail and the page sidebar) and the right outline show on every docs page. Turn them off for one page with `sidebar: false` or `toc: false`. A page that needs the width, such as a playground, sets `sidebar: collapsed`: wide screens show a narrow column with the logo, a button that opens the navigation, search, and the site links, or the rail on a site that has one. An app page in the docs layout sets it with `definePageMeta({ layout: "docs", sidebar: "collapsed" })`. That page fills the viewport under the header and the window does not scroll: the root element of the page is exactly as tall as the viewport, so `height: 100%` inside it fills the screen, and content that is taller scrolls inside the page. A code panel tutorial starts collapsed too.

````md
---
title: Build a CLI
layout: tutorial
codePanel: true
---

::tutorial-step{title="Create the project"}
## Create the project

```ts [src/cli.ts]
console.log("hello")
```
::
````

### Workspace pages

Two layouts fill the page with a code workspace: an editor, a file tree, a preview, and a terminal. The frontmatter of the page sets the workspace, so you add no app page and no config. On a phone or in a browser without WebContainer support, the page shows its own text instead.

`layout: playground` opens the apps of `examples`. Each example is a folder of the app, relative to the app root. Without `render`, the examples run in a WebContainer: it runs `npm install`, then `npm run dev`, and the preview shows the server on `port`.

```md [content/docs/try/playground.md]
---
title: Playground
layout: playground
examples:
  - { id: hello, label: Hello, group: Servers, dir: examples/hello, open: message.txt }
  - { id: clock, label: Clock, group: Servers, dir: examples/clock, open: server.mjs }
tabs:
  - { value: messages, label: Messages }
---

The text of the page shows when the workspace cannot run.
```

| Field | Default | Use |
| --- | --- | --- |
| `examples` | Required | `{ id, label, group, description, dir, open, preview, readonly, include }`, in menu order. `id` is the `?example=` value. `group` is the heading in the examples menu. `open` is the file that the editor opens first. `preview` is the path that the preview opens. `readonly` lists text files of `dir` that the reader cannot edit. `include` lists `devDependencies` of `dir` to keep in the WebContainer snapshot (fails the build if a named package is missing from `devDependencies`). With more than one example and no `?example=`, the page opens on a start screen. |
| `tabs` | None | `{ value, label }`: more output tabs. The tab `messages` renders `app/components/playground/PlaygroundTabMessages.vue`, which reads the workspace with `useWorkspace()` from `@vite-hub/ui/workspace`. A missing component fails the build with `DOCS_WORKSPACE_TAB_MISSING`. |
| `start` | `true` with more than one example | `true` shows the start screen before the app boots. `false` boots the open example at once, so the page is a live demo with the code on the left and the app on the right. Not with `render`. |
| `render` | None | A module relative to the app root, such as `app/playground/render.ts`. The page runs its default export on the files 200 ms after each edit, and shows the HTML in an Output tab. No WebContainer starts, so the page works on every device. |
| `connect` | None | Accounts that the reader can connect in a Connect tab: `anthropic`, `github`, `netlify`, `openai`, or `vercel`. Each one takes a token in the tab. Any other name, such as `cloudflare`, which needs a relay, fails the build with `DOCS_CONTENT_INVALID`. A token stays in the browser tab, and the app gets it as an environment variable of the dev server, such as `GITHUB_TOKEN`. Not with `render`. |
| `env` | None | Static environment variables of the dev server, such as `{ VITEHUB_ADMIN_CLAIM: "sha256:..." }` for a demo setup code. Names use `A-Z`, digits, and `_`. Every reader gets these values with the page, so never put a secret here. A Connect token with the same name overrides a value. Projects in `/_tutorials/projects` do not get them. Not with `render`. |
| `port` | `3000` | The port of the dev server. Not with `render`. |

```ts [app/playground/render.ts]
import type { DocsRenderFunction } from "@vite-hub/docs/runnable"

const render: DocsRenderFunction = (files) => {
  const html = files["index.html"]
  if (html === undefined) return { html: "", issues: [{ message: "Create index.html." }] }
  return { html }
}

export default render
```

#### Read-only files, binary files, and issues

`readonly` marks files of an example that the reader can read but not edit, such as a model that a build trained. The editor refuses typing in them and shows "Read-only". `useWorkspace().setFile` in a tab component can still change them. A path that is not a text file of `dir` fails the build with `DOCS_WORKSPACE_READONLY_MISSING`.

```md [content/docs/try/models.md]
---
title: Models
layout: playground
render: app/playground/render.ts
examples:
  - { id: recipes, label: Recipes, dir: examples/recipes, open: input.txt, readonly: [recipes.model.ts] }
---
```

A file of `dir` that is not valid UTF-8, such as `weights.bin`, is a binary asset. It needs no frontmatter. The tree and the editor never show it. The page module carries it as base64 and turns it back into bytes when it loads. A `render` function reads it from `example.assets`, and a WebContainer example mounts it next to the files. An issue with `file` shows `file:line`, and a click opens that file.

```ts [app/playground/render.ts]
import type { DocsRenderFunction } from "@vite-hub/docs/runnable"

const render: DocsRenderFunction = (files, { example }) => {
  const weights = example.assets?.["weights.bin"]
  if (!weights) return { html: "", issues: [{ message: "Train the model first.", file: "recipes.model.ts", line: 1 }] }
  return { html: `<p>${files["input.txt"] ?? ""}: ${weights.byteLength} bytes of weights</p>` }
}

export default render
```

`layout: learn` and the `playground` examples read the text files of a fixture only.

`layout: learn` is a lesson. Its `::tutorial-step` blocks become the steps of the workspace, and the guide shows the text of the current step. `fixture` is a folder in the `runnable.fixtures` folder (`fixtures` by default) with the app after the last step, as for [runnable lessons](#runnable-lessons-and-examples). Each step loads the files of the fixture that its code blocks name. A file name in inline code, such as `` `greeting.mjs` ``, opens the file. A file code block gets "Show in editor", and a `curl` block gets "Run in workspace". `?step=2` opens step 2, and Solve writes the files of the step.

````md [content/docs/try/first-server.md]
---
title: Your first server
layout: learn
fixture: first-server
---

::tutorial-step{title="Write a greeting"}
## Write a greeting

```js [greeting.mjs]
export default () => "Hello."
```
::
````

| Field | Default | Use |
| --- | --- | --- |
| `fixture` | Required | The folder of the app after the last step. |
| `guide` | `side` | `side` puts the step text in a column beside the code, `top` puts it over the code. |
| `lesson` | This page | The URL of another docs page whose `::tutorial-step` blocks are the steps, such as a get started guide, so the prose has one source. The page then has a canonical link to that page. |
| `preview` | `/` | The path that the preview opens. |
| `port` | `3000` | The port of the dev server. |

A WebContainer runs only in a cross-origin isolated page. The module lists every `learn` page and every `playground` page without `render`, and passes them to `vite-hub/nuxt` as `webContainer.routes`, in either module order. The app needs `vite-hub/nuxt` and `@vite-hub/web-container`; without them, the build fails with `DOCS_WORKSPACE_VITEHUB_MISSING`. A `render` page stays a plain page. A missing `dir`, `fixture`, or `render` file fails the build with `DOCS_WORKSPACE_DIR_MISSING` or `DOCS_WORKSPACE_RENDER_MISSING`, and a `readonly` path that is not a text file of its `dir` with `DOCS_WORKSPACE_READONLY_MISSING`. Each workspace page gets an id from its path, such as `learn-first-agent` for `/learn/first-agent`, and the id names its snapshots, its examples, and its zip. Two pages with one id, such as `/docs/a/b` and `/docs/a-b`, fail the build with `DOCS_WORKSPACE_ID_COLLISION`.

The frontmatter is the one source of truth for workspace pages. Both use one snapshot build: an example with the dependencies of a lesson mounts the snapshot of that lesson, and `nuxt build` writes the snapshots of workspace pages.

### Runnable lessons and examples

`runnable` runs lessons and starting apps in the reader's browser, in a WebContainer. Each one is an app in the fixtures folder. The page stays the lesson text, and the fixture is the app after the last step: every file code block of a `::tutorial-step` must equal the fixture file.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    runnable: {
      fixtures: "fixtures",
    },
  },
})
```

| Option | Default | Description |
| --- | --- | --- |
| `fixtures` | `fixtures` | The folder of the apps, relative to the app root. |
| `start` | None | The URL of a docs page whose code blocks give a file before the step that writes it, such as an Installation page. Without it, that file does not exist before its step. |
| `pnpmWorkspace` | None | The folder of `pnpm-workspace.yaml`, relative to the app root. Set it when fixtures use `catalog:` or `workspace:` specifiers: the build rewrites them to npm versions, and packs the workspace packages that a fixture uses into its snapshot. The packages are the folders that its `packages` patterns match, as pnpm finds them. |
| `initialPreviews` | None | A map from fixture directory to Vue component path within that fixture, such as `{ "playground-notes": "src/App.vue" }`. Only use trusted files. The docs app loads the component on the client while the unedited example starts. |

The build writes one module that app pages import, and does not add pages:

- `#build/learn-facts.mjs` exports `learnFacts`: the step count and reading time of each `layout: tutorial` and `layout: learn` page, by URL.

Its type and the browser helpers, such as `tutorialStepFiles()`, come from `@vite-hub/docs/runnable`.

`nuxt build` also writes the static project of each playground example to `/_tutorials/projects/<page slug>--<example id>.json` (the `files`, and base64 `assets`), and the list of a page to `/_tutorials/projects/<page slug>.json`. `vitehub init --from <page url>` reads them, so a reader can move any example to a local folder. The CLI refuses private files such as `.env` when it reads a manifest.

`nuxt build` also writes a `node_modules` snapshot of each fixture to `/_tutorials/snapshots/<slug>.<hash>.<part>.bin` under the app base, so the workspace skips `npm install`. The snapshot holds the `dependencies` of the fixture, so the package that its `dev` script runs, such as `vite`, must be in `dependencies`. An example with the dependencies of a lesson uses the snapshot of that lesson. The npm lockfile `<fixture>.package-lock.json` beside each fixture pins the install. The build writes it when it is missing or no longer matches the dependencies: commit it. `nuxi prepare` never builds snapshots. `nuxt dev` reuses the last ones while the dependencies match, and builds them with `TUTORIAL_SNAPSHOTS=1`. `TUTORIAL_SNAPSHOTS=0` skips them in a build, and the workspace runs `npm install`. An app page that boots a WebContainer needs cross-origin isolation: list its routes in `vitehub.webContainer.routes`. Workspace pages get theirs from the module.

## Customize

Most changes are options in `nuxt.config.ts`:

| Option | Default | Use |
| --- | --- | --- |
| `dir` | `content` | Folder of Markdown pages. |
| `base` | `/docs`, or `/` without a `docs/` folder in `dir` | URL prefix whose folders are sections. With `sources`, the default is always `/docs`. If all pages are outside the default base, setup warns with `DOCS_BASE_EMPTY`. Set `base: '/docs'` to keep them standalone without the warning. |
| `site` | `{ name: "Docs" }` | `name`, `url` (canonical origin), `description`, `logo`, `badge` (`{ label, tooltip, to }`). A `logo` path is a one-color SVG that the theme fills with the text color. `{ light, dark }` shows a colored logo as it is, with `dark` in dark mode. |
| `categories` | `[]` | Order of section categories in the rail and the catalog. |
| `railExclude` | `[]` | Categories that the catalog lists but the rail leaves out. |
| `groups` | `[]` | `[{ title, icon, sections }]`: rail items that hold several sections, such as every component package of a library. The sidebar of a member lists every section of its group, one row per section. A section also joins with `group` in its `.navigation.yml`. |
| `start` | None | `{ section, links }`: the section that new readers open first, and site pages listed at its top. |
| `socials` | `[]` | Community links at the foot of the docs sidebar and in the header of other pages, or in its menu on narrow screens. |
| `footer` | `[]` | Site pages linked at the end of every docs page, such as About and Privacy. |
| `builtWith` | `true` | A "Built with ViteHub Docs" line at the end of every docs page. `false` removes it. |
| `banner` | None | One line above every docs page. |
| `github` | `false` | `{ repo, branch, dir }`. Adds a GitHub link beside the socials, with the star count when available. |
| `icons` | Lucide fallbacks | Icon maps of the rail and the sidebar. |
| `sitemap` | `[]` | More paths for `/sitemap.xml`. Every docs page is listed already. |
| `mcp` | On | `{ name, guide }`, or `false` to turn off the MCP server. |
| `llms` | None | `{ details, sections, report }`. Text under the description of `/llms.txt`, and sections of links before the page sections. `report` is on when `github` is set: agents that find a problem draft an issue for the user at the issues of the repository. `{ url }` names another tracker, `false` turns it off. |
| `linkChecker` | On | `false` turns off the link checks. The build first runs `vitehub content check` on the Markdown of every page, also the pages it does not prerender, and stops with `DOCS_LINKS_BROKEN` on a link to a missing page, named by file and line. Then `nuxt-link-checker` fails the build on detected link errors in prerendered pages, such as links in the navigation and app pages. Fragments on other pages are checked against the final built HTML. Remote URLs are not fetched. A link to an exact `redirect` route rule passes, and the build checks that the rule leads to a docs page instead. Set the app's own `linkChecker` options to change it. |
| `seoAudit` | `"warn"` | The search check of prerendered pages. `"warn"` reports one hint for each kind of problem, such as `DOCS_SEO_TITLE_INVALID`, in the build output and in `.vitehub/hints.json`. `"error"` or `true` stops the build with `DOCS_SEO_FAILED`, and `false` turns it off. The audit checks the rendered title and description, including duplicates across indexed pages. When the rendered title or description has the same problem in `vitehub content check`, the audit includes the frontmatter file and line. It also checks sitemap URLs, `h1` and heading order, word count, inbound links, Open Graph tags, HTML over 2 MB, and links to redirects or `/mcp`. A `layout: playground` page needs no words, because its content is the editor. A page without a share image (`seo.image: false`, or `ogImage: false`) needs no `og:image`, and a site without `site.url` needs no `og:url`. |
| `ogImage` | On | Share images. `{ component }` renders the app's own template from `components/OgImage/`, or `false` turns them off. See [Search and share](#search-and-share). |
| `assistant` | `false` | `true`, or `{ agent }`. See [Docs assistant](#docs-assistant). |
| `comments` | On with `vite-hub/nuxt` | `false` turns Comments off, or `{ database, dialect, overlay }`. See [Comments](#comments). |
| `rawMarkdown` | None | `(markdown, page) => string`. Rewrites a page before agents read it. |
| `markdownPages` | `true` | A Markdown copy of each app page that is not a docs page, converted from its HTML, at its URL plus `.md` and for `Accept: text/markdown`. `false` turns it off. |
| `parser` | None | Path of a module whose default export is the parser options: `{ comarkUi, examples, plugins }`. See [Comark plugins](#comark-plugins). |
| `examples` | `examples` | Folder, inside `app/`, of the Vue files that `::example{name}` shows. See [Examples](#examples). |

### Components

The shell is a set of Nuxt components. Create a component with the same name in your app, and it replaces the default. For example, `app/components/DocsPageHeaderLinks.vue` replaces the page actions.

| Component | Part |
| --- | --- |
| `AppHeader` | Site header, with search, GitHub, social links, and the color mode button. On wide screens it hides beside the docs sidebar. |
| `AppSearch` | The search dialog. |
| `DocsRail`, `DocsSidebars`, `DocsAsideLeftTop`, `DocsAsideLeftBody`, `DocsAsideFooter` | The section rail, the page sidebar with its brand, search, and title, and the row of links at its foot. |
| `DocsPage`, `DocsArticle`, `DocsLanding`, `DocsMarkdown` | The page and its layouts. |
| `DocsFooterLinks`, `DocsOutline` | The GitHub star count and social icons, and the "On this page" list. |
| `DocsHeaderActions` | Empty. Replace it to add items to the site header or the desktop sidebar footer. |
| `DocsPageHeaderLinks` | Copy page, View as Markdown, Open in ChatGPT or Claude, and the MCP links. |
| `DocsCatalogFooter` | The catalog at the end of an Overview. |
| `DocsCodePanel`, `DocsCodePre` | The tutorial code panel and code blocks. |

Markdown blocks are components in `components/content/`. The package has `::tutorial-step`, `::product-features` with `:::product-feature-item`, `::example` and `::examples`, `::correct` and `::incorrect`, `::code-tree`, `::page-list`, `::mcp-install` with `:::mcp-client`, `::copy-prompt`, and `::agent-only`. `::copy-prompt` shows its text with a Copy prompt button for a coding agent, and raw Markdown keeps the text as a plain paragraph. Add your own in `app/components/content/`, for example `ProductHero.vue` for `::product-hero`. An app `app.vue`, `error.vue`, `layouts/docs.vue`, or `layouts/default.vue` also replaces the package one. In an app with its own `app.vue`, the plain articles outside the sections use the `docs-article` layout, so the app's `default` layout stays on its own pages. A catch-all page replaces the docs page only at the docs prefix: `pages/[...slug].vue` for docs at `/`, and `pages/docs/[...slug].vue` for docs at `/docs`. One at another prefix, such as `pages/blog/[...slug].vue`, does not.

A replacement docs layout or sidebar keeps the site header. Render `<DocsSidebars panel head />` to supply the sidebar controls and hide the desktop header. A replacement `DocsSidebars` can opt in with `data-docs-sidebar-head` on its root after it supplies the brand, badge tooltip, search, and `<DocsAsideFooter />`. The header owns one `DocsHeaderActions` instance and moves it into the mounted footer on wide screens.

`DocsFooterLinks`, `DocsArticle`, and `DocsOutline` are public, so a host app can place them in its own shell. `<DocsFooterLinks />` reads `socials` and `github` from the docs config. Pass `socials`, `github` (or `null`), or `stacked` to override them. `<DocsArticle :response>` takes a `DocsPageResponse`, and `<DocsOutline :links>` takes the `toc` of a document.

Components read the site with auto-imported composables: `useDocsConfig()`, `useDocsManifest()`, `useDocsPage()`, `useDocsSection()`, `useDocsIcons()`, `useDocsAssistant()`, and `useDocsSearchResults()`.

A Vue entry holds the parts that docs pages share with other ViteHub surfaces. Their styles are in `@vite-hub/ui/styles.css`, which the module loads.

| Entry | Parts |
| --- | --- |
| `@vite-hub/docs/primitive-rail` | `PrimitiveRail`, `PrimitiveRailGroup`, `PrimitiveRailItem`, and `PrimitiveIcon`, which draws a [`@vite-hub/icons`](../icons/README.md) icon inline so its rail item can move it on hover. The docs rail and the Console use them. They are internal and can change in any release. |

### Examples

`::example` shows a preview and its source, with a Preview and Code switch. Around an `md`, `markdown`, `mdc`, or `comark` code block, the preview is that Markdown, rendered with the same plugins as the page:

`````md
::example
````md
Some **bold** text.
````
::
`````

With `name`, the preview is a Vue file in `app/examples/`, and Code shows its source. `::example{name="ButtonExample"}` renders `app/examples/ButtonExample.vue`. `height` keeps that many rem for it before its module loads, `flush` shows it edge to edge at that height, and `reset` adds a control that mounts it again. `play` links the example to a playground that opens it.

`::examples` puts several `:::example` blocks in underlined tabs named by their `label`. The examples share one view, so a reader who picks Code keeps reading code from tab to tab. A site that renders the preview itself, as comark-ui does to write `play`, passes a parser plugin named `docs-examples`.

`::correct` and `::incorrect` are examples titled Correct and Incorrect, as on a lint rule's page. Any example takes a `#title` slot that leads its bar, and these two fill it; `title` renames them. Markdown that doesn't parse, such as broken frontmatter on purpose, shows its source alone.

### Code trees and page lists

`::code-tree` shows its code blocks as a project: file tabs beside the open file, or above it in a narrow panel. Each block names its file, such as ```` ```ts [server/api/kv.ts] ````, and `default-value` picks the file that opens first.

`::page-list` lists the pages of the page's section under their sidebar groups, with their icons and descriptions, for an Overview. On a panel Overview it lists the pages of the panel. `section` lists another section, `group="Runtime errors"` lists one group, and `exclude="Start"` leaves groups out. `compact` shows one line for each page, without icons: use it for long lists, such as one page per error code, because a Markdown table of a thousand rows is more HTML than crawlers read. Put a plain Markdown list or table inside it: the site doesn't show it, and agents read it in the Markdown copy.

`::mcp-install` connects a reader's agent to the site's MCP server at `/mcp`. Its Client tab shows each `:::mcp-client{label icon method}` as a logo, and the steps of the client that the reader picks. The pick is kept for the next visit. Write the steps as a numbered list. `install="cursor"` or `install="vscode"` adds a one-click install button, and `note` adds a footer line. The Prompt, MCP URL, and Command tabs come from the `mcp` option, so they always name the real server. Agents get every client's steps under its name in the Markdown copy.

### Comark plugins

The server parses each page with Comark, and the browser renders the nodes with [comark-ui](https://comark-ui.onmax.me)'s blocks: GitHub callouts (`> [!NOTE]`, and `::note`, `::tip`, `::warning`, `::caution`, `::important`), tabs and code groups, steps, code with a copy bar, zoomable images, charts, diagrams, file trees, cards, and the rest. comark-ui's typeset is off, since the design styles the prose. Chips are off too: they turn every web link into a chip and fetch its favicon. Annotated screenshots, diffs, quizzes, and comments have no Vue components, so the server draws them as HTML in a `comark-html` node, with the block's tag in `block`.

If your site registers custom Vega schemes with `vega.scheme()`, move that registration to [`configureVega()` in comark-charts](https://github.com/onmax/comark-ui/blob/v0.14.6/packages/charts/docs/index.md#custom-vega-schemes-and-locales). comark-charts bundles its own Vega runtime, so registrations on a separate Vega instance no longer reach the chart renderer.

An image from `public/`, such as `![Console](/screenshots/console.png)`, gets its `width` and `height` from the file, so the page does not move when the picture loads. The build measures the pictures in the `public/` folders of the app and its layers. A side that the page sets, such as `{width=640}`, stays, and the other follows the picture's ratio. Restart the development server to measure a picture added while it runs.

`::examples` and `:::example{label play}` show rendered Markdown next to its source, with underlined tabs, a Preview and Code switch, and an optional link to a playground. The parser renders the example's first fenced block as its preview, with the page's plugins. An example whose Markdown doesn't parse shows its source alone. A site's parser can still supply its own `example-preview` node. Content without a preview node stays visible.

Parser options go in a module that `parser` names, since Comark plugins are functions:

```ts
// docs.parser.ts
import type { DocsParserOptions } from "@vite-hub/docs/server"
import emoji from "comark/plugins/emoji"

export default {
  plugins: [emoji()],
  comarkUi: { chips: true },
  examples: { play: source => `/play#md=${encodeURIComponent(source)}` },
} satisfies DocsParserOptions
```

Set `docs: { parser: "./docs.parser.ts" }`. The page route, search, and Console drafts parse with these options. The page route reads each page with `content.get()` from a Content runtime over the bundled pages, so Content caches the parsed page. To parse docs pages in your own `server/content.ts`, pass `defineContent({ markdown: docsMarkdown(options) })` from `@vite-hub/docs/server`. It turns off Content's own comark-ui preset, so the output is the same as the page route's.

| Option | Default | Use |
| --- | --- | --- |
| `comarkUi` | `{ typeset: false, chips: false, badge: { download: false } }` | Options of comark-ui's preset, merged over the defaults, such as `{ chips: true }`. Without `diagrams`, D2, PlantUML, and Graphviz fences stay code and nothing leaves the process. `mermaid` fences render as SVG on the server with no network request. `diagrams: true` draws D2, PlantUML, and Graphviz fences through kroki.io, which receives their source; `diagrams: { server }` uses your own Kroki server. When `docs.github` is set, `github.references.repo` defaults to its repository, so `#123` links to its issues. |
| `examples.tags` | `["example", "correct", "incorrect"]` | Tags of the blocks that get a preview of their first fenced block, such as `["example", "correct", "incorrect"]`. |
| `examples.play` | None | `(source, tag) => url`: a playground URL for the block's Markdown, written as its `play`. Return `undefined` for no link. |
| `plugins` | `[]` | More Comark plugins, after the built-in ones. A plugin with a built-in name, such as `alert` or `comark-tabs`, replaces it. A plugin that adds a tag that comark-ui doesn't render needs a component for it in `app/components/content/`. |

### Design

The site uses ViteHub UI controls and UI SDK for menus, search, tabs and dialogs. The module loads the kit's Tailwind utilities and `runtime/theme/vitehub.css`. Set CSS variables in your stylesheet to change the reading width (`--vh-content-width`), table of contents (`--vh-toc-width`), panel width (`--vh-panel-width`), or font (`--font-sans`).

**Upgrading an existing site**. Docs no longer installs Nuxt UI or reads `app.config.ts` UI slots. Move docs overrides to CSS on `.vh-docs-root`. Remove the old provider and module from a standalone site. If other pages use them, keep them in the host. The module no longer exports `DocsThemeScope`.

If a font provider fails, the build reports the error and continues. The browser can use the fallback fonts. To fail the build instead, set `fonts.throwOnError: true` in `nuxt.config.ts`.

In an app with its own `app.vue`, the theme stays on the docs pages:

- The theme's CSS applies below the `vh-docs` class. The docs layouts put it on `<html>` on docs pages only.
- The kit colors apply inside `.vh-docs-root`. Your host retains its own app config and components.

### Link checks

The build also checks cross-page fragments in the final HTML output. Routes excluded by `routeRules` with `prerender: false` or `nitro.prerender.ignore`, including the enabled ViteHub Console, do not need output files: the server can answer them at request time. Files that do exist still have their fragments checked. More specific `prerender: true` rules remain checked.

`docs.linkChecker` accepts `excludeLinks` for intentionally unchecked URLs, `excludePages` for embedded documents, `ignoreFragments` for pages that use the hash as application state, and `redirect(url)` for application redirects. Lists accept exact public paths, globs such as `/blog/**`, or regular expressions; include `app.baseURL` when it is not `/`. The app's `linkChecker.excludeLinks` and `docs.linkChecker.excludeLinks` are combined. `linkChecker: false` disables both checks. For a standalone output check, use `checkDocsLinks({ dir, siteUrl, appBase?, excludeLinks?, excludePages?, ignoreFragments?, redirect?, isRuntimePath? })` from `@vite-hub/docs/server`; `isRuntimePath(pathname)` identifies server routes whose output files may be absent.

## Agent resources

Every page has a Markdown copy for coding agents. You get these routes with no setup:

| Route | Content |
| --- | --- |
| `/raw/<page>.md` | The page as Markdown, with absolute links. `::agent-only` blocks stay in it. It ends with the pages of its section, the next page, a link to `/llms.txt`, and, with `llms.report`, where to report a problem. |
| `/llms.txt`, `/llms-full.txt` | An index of every page, and every page in one file without the section links. |
| `/sitemap.md`, `/sitemap.xml` | Every page, for agents and for search engines. |
| `/mcp` | An MCP server with the `list-pages` and `get-page` tools. |
| `/.well-known/skills/<name>/SKILL.md` | Agent Skills from the `skills/` folder of the app, when it has one. |
| `/<page>.md` | Any other app page, such as `/index.md` for the home page, converted from its HTML by Content. `markdownPages: false` turns it off. |

Product landing components become plain Markdown, with the hero tagline, hosts, channels, linked feature titles, and descriptions. Component syntax inside code examples stays literal.

`::agent-only` content shows only to agents. The site renders nothing for it, and search skips it. Use `rawMarkdown` to expand your own components into plain Markdown in the agent copy. Each page header links to its Markdown copy and opens it in ChatGPT or Claude.

## Search and share

Every page gets its title, description, canonical link, Open Graph and Twitter tags, Schema.org (`WebSite`, `WebPage`, `TechArticle`, and a breadcrumb), and a share image, from its frontmatter and the `site` options. [Nuxt SEO](https://nuxtseo.com) does the work: `nuxt-site-config` takes `site`, `nuxt-schema-org` writes the graph, and `nuxt-og-image` renders each image while the build prerenders, so the server carries no renderer and a Worker stays small. The default image shows the site, the section, the page title, and the description. A page sets `seo.image` to share a file of its own. For another design, add `components/OgImage/Docs.takumi.vue` with the props `title`, `description`, `site`, `section`, `logo`, and `host`, and set `ogImage: { component: "Docs" }`. An app page, such as a playground, calls `useDocsSeo({ title, description })` to get the same tags and image.

Search shows matching pages from the navigation while the full index loads. In development the server checks the Markdown on each request and only parses pages that changed. `⌘K` opens it. Page titles rank first, then headings, then text, and a typo still finds the page. A production page loads the index from `/api/_docs/search.json` when a reader hovers or focuses a search button, or when the dialog first opens. With Save-Data on, and in development, the index loads only when the dialog first opens. `::agent-only` content is not indexed.

An app with its own search, such as a global `⌘K`, queries the same index with `const search = useDocsSearchResults()`. `await search(query, limit = 10)` returns `{ title, path, section, snippet }` for each hit, and an empty list for an empty query or an index that did not load. `path` is a router path, with `#heading` when the hit is a heading, so `navigateTo(path)` opens it.

## Comments

A docs site on `vite-hub/nuxt` has ViteHub Comments on every page. The team pins comments, replies, mentions people with `@`, and resolves threads. Install `@vite-hub/comments` beside `vite-hub`:

```sh
pnpm add @vite-hub/comments
```

The module sets the `comments` option of `vite-hub/nuxt`, which turns on the Database. Run `vitehub database generate` and `vitehub database migrate` once. No `server/comments.ts` is needed; add one to set `authorize` or `people`.

- A thread belongs to the page path, such as `/docs/kv`, so it stays on its page across deploys.
- Readers see nothing. The overlay loads only with `?vitehub` or the `vitehub-tools` cookie, for people that `authorize` lets read. Without `authorize`, a production build admits the people of the Console's Comments section and people signed in with GitHub who can push to the repository.
- `@` suggests the users of ViteHub Auth when the app has Auth, else the people who wrote in the threads.
- The Console's Comments section lists the threads.

Turn it off with `docs: { comments: false }`. The `comments` option of `vite-hub/nuxt` wins: when it turns Comments on, setup warns with `DOCS_COMMENTS_OFF_IGNORED`. An object goes to the `comments` option of `vite-hub/nuxt`, such as `{ database: "docs" }` or `{ overlay: false }`. A site without `vite-hub/nuxt` has no Comments; `comments: true` there fails the build with `DOCS_COMMENTS_VITEHUB_MISSING`.

## Docs assistant

The docs assistant answers reader questions from your pages and links the pages that it used. It is a ViteHub Agent preset, `docsAssistant`. By default it runs on your ChatGPT plan, so you need no API key: with Codex on Node.js, and with a model-backed Driver in a Cloudflare Worker build.

```sh
pnpm add vite-hub @vite-hub/agent @vite-hub/workflow @vite-hub/connections @vite-hub/database drizzle-orm@1.0.0-rc.6 @openai/codex
```

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: [
    ["vite-hub/nuxt", { host: "node", agent: true, connections: true, database: true }],
    "@vite-hub/docs/nuxt",
  ],
  docs: { assistant: true },
})
```

```ts
// server/agents/docs.ts
// server/agents/docs/agent.ts. `workspace: {}` says that this Agent owns the pages Workspace of the preset.
import { docsAssistant } from "@vite-hub/docs/assistant"
import { defineAgent } from "vite-hub/agent"

export default defineAgent({ extends: docsAssistant, workspace: {} })
```

```ts
// server/connections/chatgpt.ts
import { defineConnection } from "vite-hub/connections"
import { chatgpt } from "vite-hub/connections/chatgpt"

export default defineConnection({
  provider: chatgpt({ appName: "Acme docs", appVersion: "1.0.0" }),
  access: { "agent:docs": { read: true } },
})
```

```ts
// server/databases/default.ts: Connections keeps the grant in the app Database. Skip it when the app has one.
import { defineDatabase } from "vite-hub/database"

export default defineDatabase({ schema: {} })
```

The Agent and the Connection are app files on purpose. ViteHub discovers Agents and Connections from `server/`, so the ViteHub CLI and the Console show them like every other Agent and Connection. The Connection grants the Agent use of your ChatGPT plan, and a grant of that kind stays in your code, where you can read it. `docs.assistant` only adds the panel and checks this setup.

Set `VITEHUB_CONNECTIONS_KEY` to 32 random bytes in `.env`, start the app, and sign in once with `pnpm vitehub connections connect chatgpt --url http://localhost:3000`. Every page then shows an **Ask** button. `⌘I` (`Ctrl+I` on Windows and Linux) opens and closes the panel, and `Esc` closes it. On wide screens the panel is a column beside the page that you resize from its left edge. On narrow screens it is a sheet. `useDocsAssistant().toggle()` opens the panel from your own control.

The preset reads the site's pages from a read-only Workspace, answers in the `web` Chat Channel at `/_vitehub/agents/docs/chat`, and gets the path of the open page. It allows 30 questions per hour for the whole site, 2 answers at a time, and 8 waiting. Change any part with `defineAgent({ extends: docsAssistant, ... })`, for example `driver: { instructions }`, `driver: { gateway: openai(), model }` for an API key, or `docsRateLimit({ limit, identity })`. Set `docs: { assistant: { agent: "support" } }` to use an Agent with another name.

The Workspace has every page of the site in its `pages` folder, at its URL path: `/docs/guide/setup` is `pages/docs/guide/setup.md`. It reads the same pages as the site, from `docs.dir` or `docs.sources`, for each question. In development a new page shows at once, and a Worker reads the pages that the docs build packed. The assistant reads the source Markdown, so frontmatter adapters change only the site metadata. To read other files, override the Source: `workspace: { sources: { pages: glob({ cwd, include: ["**/*.md"], keyCache: false }) } }` with `glob` from `@vite-hub/workspace`.

Limits:

- **Worker builds.** Under the `workerd` and `worker` conditions, `docsAssistant` uses `driver: { model: "gpt-6.1-sol", gateway: chatgpt() }`, because a Worker cannot start Codex. The model reads the pages with the read-only Workspace shell. Change the model with `driver: { model }`, from `vitehub connections models chatgpt`. An Agent that sets `codexDriver()` itself fails a Worker build with `AGENT_B0019`.
- **Plan use.** OpenAI allows plan usage for open-source projects, personal apps that run locally, and selected private apps. Paid or remotely hosted apps must join OpenAI's waitlist first.
- **Shell access.** Codex reads the pages with shell commands in a temporary copy. It cannot write outside that copy or use the network, but it can read other files that the server user can read, and a reader can ask for them. Run a public assistant as a user that can read only the app.
- **Rate limit and budget.** The default limit is in process memory. It resets on restart, does not span processes, and one reader can use the whole hour. The token budget records an answer over 200,000 tokens; it does not stop it.

The [assistant guide](https://vitehub.dev/docs/docs-site/assistant) has every default and option.

## Edit in the Console

The ViteHub Console edits, previews, and publishes pages through the CMS. Add `vite-hub/nuxt` and one file:

```ts
// server/content.ts
import { defineContent } from "vite-hub/content"
import { cmsContentAuthorize } from "vite-hub/cms/access"
import { docsCollection } from "@vite-hub/docs"

export default defineContent({
  store: { repo: "owner/name", publish: "pr" },
  authorize: cmsContentAuthorize,
  collections: { docs: docsCollection() },
})
```

`docsCollection({ path?, label? })` is a `documents()` collection over `content/**/*.md` with the page frontmatter as fields, and each document URL is its page URL. With `store.repo`, a save commits to a draft branch and a publish opens a pull request, so the site shows the change after it merges and builds. In the Console preview pane the page route renders the draft, uncached. Leave out the Content `seo` option: the docs module serves the sitemap and the Markdown copies, and Content's `.md` copies would compete with them in another format. See [Edit in the Console](https://vitehub.dev/docs/docs-site/configure#edit-in-the-console).

## Errors

| Code | When | Fix |
| --- | --- | --- |
| `DOCS_CONTENT_INVALID` | A page frontmatter or a `.navigation.yml` file does not match the schema. The message names the file and the field. | Fix the field. The schema is `docsPageSchema` and `docsSectionSchema` from `@vite-hub/docs`. |
| `DOCS_REDIRECTS_BROKEN` | A production build with the link checker on finds a redirect route rule into the docs that no page or server route answers, or one that hides a docs page. | Point the rule to a page, or remove it. |
| `DOCS_ASSISTANT_AGENTS_MISSING` | `assistant` is on, and `vite-hub/nuxt` with `agent: true` is missing. | Add `vite-hub/nuxt` with `agent: true` and `connections: true`, or turn `assistant` off. |

## Inspect

- The manifest, every section and page with its resolved title, order, layout, and flags, is in `.nuxt/docs/manifest.mjs`. The server reads it. Components read the copy in `.nuxt/docs/app-manifest.mjs` with `useDocsManifest()`: each page has only its `DocsAppPage` fields, such as `title`, `description`, `icon`, and `layout`. The page route returns the other fields of a page, such as `seo`, `tagline`, and `credits`. The build lists the pages and `.navigation.yml` files through ViteHub Content: `createDocsContent()` gives one Content Source per docs source, named `docs_<index>`: a `glob()` Source for a folder, or the Source that `sources` names. A script reads the whole manifest with `await createDocsManifest({ dir, base })`, or `{ dir, base, sources, rootDir }`, from `@vite-hub/docs/server`.
- The agent copy of each page is in `.nuxt/docs/raw/`.
- The Markdown blocks that pages can use are in `.nuxt/docs/components.mjs`.
- A running site serves the parsed page at `/api/_docs/page/<page>.json` and the search index at `/api/_docs/search.json`.

See the [docs site documentation](https://vitehub.dev/docs/docs-site).
