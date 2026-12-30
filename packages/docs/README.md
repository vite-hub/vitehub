# @vite-hub/docs

[![npm version](https://img.shields.io/npm/v/@vite-hub/docs)](https://npmx.dev/package/@vite-hub/docs)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs/docs-site)

`@vite-hub/docs` turns a folder of Markdown files into a documentation site. It is a Nuxt module. It gives you the docs shell, page layouts, search, a Markdown copy of each page for agents, llms.txt, an MCP server, and an optional docs assistant. [vitehub.dev](https://vitehub.dev) runs on it.

## Install

```sh
pnpm add @vite-hub/docs nuxt nitro comark @comark/vue @comark/html comark-ui
```

The docs server needs Nitro 3. Nuxt 4.7 builds the server with Nitro 3 when the app's `package.json` lists `nitro`; without it, setup stops with `DOCS_NITRO_3_MISSING`. Nuxt 5 always runs Nitro 3.

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    site: { name: "Acme", url: "https://docs.acme.dev" },
  },
})
```

Apps that use `vite-hub` add `vite-hub/docs/nuxt` to `modules` and import from `vite-hub/docs` and `vite-hub/docs/assistant`.

## User reference

- [Add docs to a Nuxt app](https://vitehub.dev/docs/docs-site/nuxt-app) for mounting docs at `/docs` alongside app pages without replacing `app.vue` or layouts.
- [Configure a docs site](https://vitehub.dev/docs/docs-site/configure) for sections, categories, groups, panels, `seo.index: false`, redirects, `sources`, layouts (`article`, `tutorial`, `landing`, `home`, `playground`, `learn`), site options, icons, component overrides, Markdown blocks, Comark parser options, agent resources, search, Comments, and Console CMS editing (`docsCollection()`).
- [Docs site server API](https://vitehub.dev/docs/docs-site/server-api) for imports, every module option, frontmatter field, `.navigation.yml` field, routes, app aliases, `linkChecker` options, and `.nuxt/docs/` outputs.
- [Add the docs assistant](https://vitehub.dev/docs/docs-site/assistant) for `docsAssistant`, `docsRateLimit()`, ChatGPT plan setup, Worker builds, and limits.
- [Docs site limits and errors](https://vitehub.dev/docs/docs-site/limits-and-errors) for limits and `DOCS_*` errors.

## Workspace pages and runnable fixtures

See [Workspace pages](https://vitehub.dev/docs/docs-site/configure#workspace-pages) for basic `layout: playground` and `layout: learn` frontmatter. Additional workspace options, build contracts, and runnable fixture settings:

- **`examples` fields**: `{ id, label, group, description, dir, open, preview, readonly, include }`. `readonly` marks text files of `dir` the reader cannot edit (a path that is not a text file fails with `DOCS_WORKSPACE_READONLY_MISSING`; `useWorkspace().setFile` in a tab component can still change them). `include` lists `devDependencies` of `dir` to keep in the WebContainer snapshot (fails the build if missing from `devDependencies`). Non-UTF-8 files in `dir` are binary assets carried as base64, hidden from the tree/editor, and exposed to `render` via `example.assets` (and mounted in WebContainers). Issues with `file` and `line` open that file on click.
- **Playground frontmatter**: `start: false` skips the multi-example start screen and boots immediately (not with `render`). `connect` allows `anthropic`, `github`, `netlify`, `openai`, or `vercel` (any other name such as `cloudflare` fails with `DOCS_CONTENT_INVALID`). `env` sets static dev server environment variables (`A-Z`, digits, `_`) for non-`render` playgrounds (every reader gets them, so never put a secret here; Connect tokens override them; `/_tutorials/projects` excludes them).
- **Workspace build errors**: Missing `vite-hub/nuxt` or `@vite-hub/web-container` fails with `DOCS_WORKSPACE_VITEHUB_MISSING`; missing `dir`/`fixture`/`render` fails with `DOCS_WORKSPACE_DIR_MISSING` or `DOCS_WORKSPACE_RENDER_MISSING`; missing tab component fails with `DOCS_WORKSPACE_TAB_MISSING`; two pages producing the same workspace id (such as `/docs/a/b` and `/docs/a-b`) fail with `DOCS_WORKSPACE_ID_COLLISION`. `layout: learn` and `playground` examples read text files of a fixture only, and `lesson` adds a canonical link to the source page.
- **`runnable` module options**:
  - `fixtures` (default `fixtures`): folder of apps after the last step, relative to the app root. Every file code block of a `::tutorial-step` must equal the fixture file.
  - `start`: URL of a docs page whose code blocks seed files before the step that writes them.
  - `pnpmWorkspace`: folder of `pnpm-workspace.yaml` to rewrite `catalog:`/`workspace:` specifiers to npm versions and pack matched workspace packages into snapshots.
  - `initialPreviews`: map from fixture directory to trusted Vue component path within that fixture loaded on the client while the unedited example starts.
- **Snapshots and generated project files**: `#build/learn-facts.mjs` exports `learnFacts` (step count and reading time for `tutorial` and `learn` pages); types and `tutorialStepFiles()` come from `@vite-hub/docs/runnable`. `nuxt build` writes `/_tutorials/projects/<page slug>--<example id>.json` and `/_tutorials/projects/<page slug>.json` for `vitehub init --from <page url>` (the CLI refuses private files such as `.env`), and writes `node_modules` snapshots of fixture `dependencies` (the `dev` script tool such as `vite` must be in `dependencies`) to `/_tutorials/snapshots/<slug>.<hash>.<part>.bin`. `<fixture>.package-lock.json` pins the install; the build writes it when missing or stale (commit it). `nuxi prepare` never builds snapshots; `nuxt dev` reuses matching snapshots unless `TUTORIAL_SNAPSHOTS=1`; `TUTORIAL_SNAPSHOTS=0` skips snapshots in a build so the workspace runs `npm install`.

## Extra Markdown blocks and parser contracts

- **`::example`, `::examples`, `::correct`, `::incorrect`**: `docs.examples` (default `examples` inside `app/`) sets the folder for `::example{name="ButtonExample"}` Vue previews (`height` in rem, `flush`, `reset`, `play`). `::correct` and `::incorrect` fill `#title` (`title` renames them). Unparseable Markdown shows its source alone. A custom site parser can pass a plugin named `docs-examples` or supply its own `example-preview` node.
- **`::code-tree`, `::page-list`, `::mcp-install`**: `::code-tree` accepts `default-value`. `::page-list` lists the pages of its section, or of the panel on a panel Overview. It accepts `section`, `group="Runtime errors"` for one group, `exclude="Start"` to leave groups out, and `compact` for one line per page without icons (put a plain Markdown list/table inside it so agents read it while the site hides it). `::mcp-install` takes `:::mcp-client{label icon method}` steps, `install="cursor"|"vscode"`, and `note`; the Prompt, MCP URL, and Command tabs come from `docs.mcp`.
- **`components` module option**: Exports a default map of Comark tags to Vue components; props passed to `DocsMarkdown` override it, and both override `components/content/` app blocks, which override built-in Comark blocks and load on demand.
- **Comark and images**: Annotated screenshots, diffs, quizzes, and comments render server-side as HTML in a `comark-html` node (tag in `block`). When `docs.github` is set, `github.references.repo` defaults to its repository so `#123` links to its issues. Custom Vega schemes must move from `vega.scheme()` to [`configureVega()` in comark-charts](https://github.com/onmax/comark-ui/blob/v0.14.6/packages/charts/docs/index.md#custom-vega-schemes-and-locales) because `comark-charts` bundles its own Vega runtime. Images from `public/` have `width` and `height` measured at build time (restart dev after adding one): the build measures the `public/` folders of the app and its layers, and a side that the page sets, such as `{width=640}`, stays while the other follows the picture's ratio. Pass `defineContent({ markdown: docsMarkdown(options) })` from `@vite-hub/docs/server` to parse docs pages in `server/content.ts` with the same output as the page route.

## Contributor contracts and runtime internals

- **Prefetching**: The module turns off Nuxt's idle prefetch of lazy chunks in the whole app; links prefetch on hover/focus unless the app sets `experimental.defaults.nuxtLink.prefetchOn`.
- **Dev watching and bundling**: Body edits, new/removed pages, titles, and order reload on the next load without restart; adding/removing `content/docs/`, adding pages outside `/docs`, adding any page with `app.baseURL`, or running with `experimental.nitroViteEnvironment: false` restarts the app. Builds copy remote sources into `.nuxt/docs/sources/docs-<index>/` and pack Markdown and rewritten agent copies into one gzip module to stay under Cloudflare's module limit.
- **Shell overrides and internal UI entry**: Replacement docs layouts or sidebars keep the site header unless rendering `<DocsSidebars panel head />` or opting in with `data-docs-sidebar-head` (supplying brand, badge tooltip, search, and `<DocsAsideFooter />`). `DocsHeaderActions` is empty; replace it to add items to the site header or the desktop sidebar footer. The header owns one instance and moves it into the mounted footer on wide screens. `<DocsFooterLinks>` accepts `socials`, `github` (or `null`), and `stacked` to override the docs config, `<DocsArticle :response>` takes a `DocsPageResponse`, and `<DocsOutline :links>` takes the `toc` of a document. `@vite-hub/docs/primitive-rail` exports `PrimitiveRail`, `PrimitiveRailGroup`, `PrimitiveRailItem`, and `PrimitiveIcon` (drawing [`@vite-hub/icons`](../icons/README.md) inline); these are internal for the docs rail and Console and can change in any release.
- **Design and upgrade**: Docs uses ViteHub UI controls, UI SDK, kit Tailwind utilities, and `runtime/theme/vitehub.css`. Docs no longer installs Nuxt UI, reads `app.config.ts` UI slots, or exports `DocsThemeScope`; move docs overrides to CSS on `.vh-docs-root`, and remove the old provider and module from a standalone site. Font provider failures report and continue unless `fonts.throwOnError: true` is set.
- **Link checks and SEO**: Routes excluded by `routeRules` (`prerender: false`) or `nitro.prerender.ignore` do not need output files (existing files still have fragments checked, and more specific `prerender: true` rules stay checked). Standalone HTML link checks call `checkDocsLinks({ dir, siteUrl, appBase?, excludeLinks?, excludePages?, ignoreFragments?, redirect?, isRuntimePath? })` from `@vite-hub/docs/server`. SEO uses `nuxt-site-config`, `nuxt-schema-org` (`WebSite`, `WebPage`, `TechArticle`, breadcrumb), and `nuxt-og-image` (custom template `components/OgImage/Docs.takumi.vue`); app pages call `useDocsSeo({ title, description })`.
- **Agent copies, assistant, and manifest**: Product landing components serialize to plain Markdown while keeping component syntax inside code examples literal. With `llms.report`, `/raw/<page>.md` ends with where to report a problem. `docsCollection({ path?, label? })` with `store.repo` commits saves to a draft branch and opens a pull request on publish (leave out the Content `seo` option so `.md` copies do not compete). The docs assistant reads source Markdown (frontmatter adapters affect site metadata only); missing `vite-hub/nuxt` with `agent: true` fails with `DOCS_ASSISTANT_AGENTS_MISSING`. The server reads `.nuxt/docs/manifest.mjs`, while components read `.nuxt/docs/app-manifest.mjs` (`DocsAppPage` fields only). `createDocsContent()` builds one Content Source (`docs_<index>`) per docs source.

See the [docs site documentation](https://vitehub.dev/docs/docs-site).
