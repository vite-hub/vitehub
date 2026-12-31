import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { ownModule } from "@vite-hub/internal/build/paths"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { reportViteHubHint, startViteHubHints } from "@vite-hub/internal/hints"
import { dirname, join, posix, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

import {
  addComponent,
  addComponentsDir,
  addImportsDir,
  addPlugin,
  addRouteMiddleware,
  addServerHandler,
  addTemplate,
  addTypeTemplate,
  createResolver,
  defineNuxtModule,
  extendPages,
  updateTemplates,
  useLogger,
} from "@nuxt/kit"
import { findContentEntry } from "@vite-hub/source/vite"
import { defu } from "defu"
import { formatDiagnostic } from "nostics"
import { addRoute, createRouter, findAllRoutes, routeToRegExp } from "rou3"

import { setupDocsAssistant } from "./assistant-nuxt.ts"
import { docsCommentsDependencies, type DocsCommentsOptions } from "./comments-nuxt.ts"
import { webContainerRoutes, workspacePages } from "./runnable/workspaces.ts"
import { docsWebContainerDefaults } from "./workspace-nuxt.ts"
import { readModuleOptions } from "./module-options.ts"
import { setupDocsRunnable, type DocsRunnableOptions } from "./runnable/nuxt.ts"
import { setDocsCloudflareWorkerFirst, type DocsCloudflareNitroOptions } from "./cloudflare-assets.ts"
import { checkDocsLinks, docsLinkError, docsLinkExclusion, docsOutputFile, type DocsLinkCheckOptions, type DocsLinkDocument } from "./check-links.ts"
import { checkDocsContent, docsAppPageLinks, docsContentLinkProblems, docsContentSeoLocation } from "./content-check.ts"
import { docsDevFilesModule, docsFilesModule } from "./files.ts"
import { docsAppManifest, docsAppManifestSource, docsAppPanelSource, readDocsContent, resolveDocsSources } from "./manifest.ts"
import { docsAppPath, docsIndexedPages, docsManifestPages, docsPageIcon, docsPageIndexed, docsRailIcon, docsRawPath, docsSectionIcon, isDocsPath, isDocsWorkspaceLayout, normalizeDocsBase, normalizeDocsPath, type DocsGroup, type DocsIcons, type DocsLink } from "./navigation.ts"
import { docsContentSource, docsReportDetails, docsReportUrl } from "./agent-copy.ts"
import { docsMount, replacesDocsPage } from "./page.ts"
import { docsRedirectError, docsRedirectProblems, docsRedirects, docsServerRoutes, type DocsRouteRule, type DocsServerRoute } from "./redirects.ts"
import { comarkStylesheets, createDocsContentClassesExtractor, kitStylesheet } from "./docs-styles.ts"
import { stylesheet } from "./package-stylesheet.ts"
import { publicImageSizes } from "./public-image-sizes.ts"
import { docsErrorDiagnostics } from "./error-diagnostics.ts"
import { docsSeoError, docsSeoHints, docsSeoProblems, docsSitemapPaths, readDocsSeoAndLinks, readDocsSeoPage, type DocsSeoPage } from "./seo-audit.ts"
import { docsThemeCss } from "./theme-css.ts"

import type { ContentCheckResult, ContentLlmsSection } from "@vite-hub/content"
import type { Nuxt, PublicRuntimeConfig } from "nuxt/schema"

import type { DocsContentSnapshot, DocsManifestOptions, DocsSourceInput } from "./manifest.ts"
import type { DocsSectionFile } from "./schema.ts"
import type { DocsManifest, DocsPage } from "./types.ts"

export type { DocsCommentsOptions } from "./comments-nuxt.ts"
export type { DocsRunnableOptions } from "./runnable/nuxt.ts"

export interface DocsSiteOptions {
  /** Name in titles, the rail, and llms.txt. */
  name?: string
  /** Canonical origin, such as `https://vitehub.dev`. Raw Markdown links, canonical links, and the sitemap use it. */
  url?: string
  description?: string
  /**
   * The mark beside the name. A path is a one-color SVG that the theme fills with the text color, so it follows light and
   * dark mode. `{ light, dark? }` shows images as they are, such as a colored logo, with `dark` in dark mode.
   */
  logo?: string | { light: string, dark?: string }
  /** A short label after the name, such as `v0.11.0`, with an optional tooltip and link target. */
  badge?: { label: string, tooltip?: string, to?: string }
}

export interface DocsStartOptions {
  /** Id of the section that new readers open first, such as `getting-started`. */
  section: string
  /**
   * Site pages listed at the top of the start section, such as a tutorials catalog. They open inside the start section,
   * and the header and the error page link to them. A link to the docs base reads "All docs" there.
   */
  links?: DocsLink[]
}

/** Which parts of the docs shell an app with its own `app.vue` draws. The docs shell is whole when the docs own the app. */
export interface DocsEmbedOptions {
  /** The site header. Defaults to `false`: the host draws its own, and the mobile menu goes with the header. */
  header?: boolean
  /** The rail of sections beside the sidebar. Defaults to `false`: the sidebar then lists every section. */
  rail?: boolean
  /** `"own"` keeps the docs search dialog. `"host"`, the default, leaves the dialog to the host, which opens it with the `docs:search` state. */
  search?: "own" | "host"
}

export interface DocsModuleOptions {
  /** Folder of Markdown pages, relative to the app root. Defaults to `content`. A page's URL is its path in the folder. */
  dir?: string
  /**
   * Pages from folders and Content Sources, replacing `dir`: a folder relative to the app root, a Source such as
   * `github({ repo, root })` from `vite-hub/source`, or `{ source, mount?, exclude?, frontmatter? }`. The docs assistant
   * reads the same pages.
   */
  sources?: DocsSourceInput[]
  /** Section metadata overrides, keyed by section id. */
  sections?: Record<string, DocsSectionFile>
  /** Module exporting a default component map for Markdown tags. */
  components?: string
  /**
   * URL prefix whose folders are sections in the rail. Defaults to `/docs` when the content folder has a `docs/` folder,
   * and to `/` when it has none, so the docs are the whole site. With `sources`, the default is always `/docs`.
   * If the site has pages but none are at or below the default base, setup warns with `DOCS_BASE_EMPTY`.
   * Set `base: '/docs'` to keep those pages standalone without the warning.
   */
  base?: string
  site?: DocsSiteOptions
  /** Order of section categories in the rail and the catalog. Sections of other categories come after them in the rail. */
  categories?: string[]
  /** Categories that the catalog lists but the rail leaves out, such as shared reference topics. */
  railExclude?: string[]
  /**
   * Rail items that hold several sections. The rail shows one item per group, and the sidebar of a member section
   * lists every section of the group. A section joins a group here or with `group` in its `.navigation.yml`.
   */
  groups?: DocsGroup[]
  start?: DocsStartOptions
  /** What the docs draw when the app has its own `app.vue`. Ignored when the docs own the app. */
  embed?: DocsEmbedOptions
  /** Community links in the header on every page, such as a chat server. GitHub comes from `github`. */
  socials?: DocsLink[]
  /** Site pages linked at the end of every docs page, such as About and Privacy, so each one has a link to it. */
  footer?: DocsLink[]
  /** A "Built with ViteHub Docs" line at the end of every docs page. `false` removes it. */
  builtWith?: boolean
  /** One line above every docs page, such as a release status. */
  banner?: string
  /** More paths for `/sitemap.xml`, such as app pages outside the content folder. Every docs page is listed already. */
  sitemap?: string[]
  /** The repository of the site. `dir` is the content folder inside the repository. */
  github?: { repo: string, branch?: string, dir?: string } | false
  /** Icon maps of the rail and the sidebar. */
  icons?: Partial<DocsIcons>
  /**
   * The docs MCP server at `/mcp`, with the `list-pages` and `get-page` tools of Content. `name` is the server name that
   * page actions suggest, and `guide` is the page that explains how to connect it. `false` turns it off.
   */
  mcp?: { name?: string, guide?: string } | false
  /**
   * More text for `/llms.txt`. `details` goes under the site description, such as rules for agents. `sections` adds
   * sections of links, `[{ title, description?, links: [{ title, href, description? }] }]`, before the sections of pages.
   * `report` tells agents to draft an issue for the user when something does not work as written. It is on when `github`
   * is set and points at its issues. `{ url }` names another tracker, and `false` turns it off.
   */
  llms?: DocsLlmsOptions
  /**
   * Checks links on prerendered pages with `nuxt-link-checker` and fails the build on detected errors.
   * Also checks cross-page fragments against the final HTML output.
   * Remote URLs are not fetched. Routes excluded by Nitro's prerender policy may be served at request time. A link to
   * an exact `redirect` route rule passes, and the build checks instead that the rule leads to a docs page and hides
   * none. Exclusion lists accept public paths, globs, or regular expressions. `false` turns the check off.
   */
  linkChecker?: false | Pick<DocsLinkCheckOptions, "excludeLinks" | "excludePages" | "ignoreFragments" | "redirect">
  /**
   * Checks every prerendered page as a site audit does: a sitemap URL that is not a prerendered page, a missing or
   * duplicate title or description, a title outside 10 to 60 characters or a description outside 70 to 160, not exactly
   * one `h1`, a skipped heading level, fewer than 150 words, or a page that no other page links to. Pages with `noindex`
   * or a canonical link to another page are left out, and a `layout: playground` page needs no words. `"warn"`, the
   * default, reports one hint for each kind of problem, such as `DOCS_SEO_TITLE_INVALID`, in the build output and in
   * `.vitehub/hints.json`. `"error"` or `true` stops the build with `DOCS_SEO_FAILED`. `false` turns the check off.
   */
  seoAudit?: "warn" | "error" | boolean
  /** The docs assistant: an Agent that answers from these pages. `true` uses the Agent named `docs`. */
  assistant?: boolean | { agent?: string }
  /**
   * ViteHub Comments on every page, through `vite-hub/nuxt`. On by default when the app installs `vite-hub/nuxt`: the
   * module sets its `comments` option to `true`, or to these options. Threads belong to the page path, and the Console
   * lists them. `false` turns Comments off.
   */
  comments?: boolean | DocsCommentsOptions
  /**
   * Rewrites a page's Markdown before it becomes the copy that agents read at `/raw/<page>.md`, for example to expand
   * a component into plain Markdown. The built-in rewrites run after it. Runs at build time, and the server keeps the
   * pages that it changed.
   */
  rawMarkdown?: (markdown: string, page: DocsPage) => string | Promise<string>
  /**
   * A Markdown copy of every app page that is not a docs page, such as the home page, at its URL plus `.md` and for
   * `Accept: text/markdown`. Content converts the HTML that the app renders for the same request. Docs pages keep their
   * exact copy. `false` turns it off.
   */
  markdownPages?: boolean
  /**
   * The share image of every page, rendered by `nuxt-og-image` while the build prerenders. By default it shows the
   * site, the page title and description, and the section. `component` names the app's own template in
   * `components/OgImage/`, such as `Docs` for `OgImage/Docs.takumi.vue`; it gets the same props. A page sets
   * `seo.image` to use a file of its own, or `false` for none. `false` here turns the images off.
   */
  ogImage?: false | { component?: string }
  /**
   * Path of a module, relative to the app root, whose default export is the parser options: `{ comarkUi, examples,
   * plugins }`. Comark plugins and `examples.play` are functions, so they reach the server through a file and not
   * through this config. The page route, search, and Console drafts parse with it.
   */
  parser?: string
  /**
   * The folder, relative to the app's source folder, of the Vue files that `::example{name}` shows. Defaults to
   * `examples`, so `::example{name="ButtonExample"}` renders `app/examples/ButtonExample.vue` beside its source.
   */
  examples?: string
  /**
   * Lessons and playground examples that run in the reader's browser, in a WebContainer. Each one runs an app from the
   * fixtures folder. The build writes `#build/learn-facts.mjs` and a `node_modules` snapshot of each app at `/_tutorials/snapshots/` under the app base.
   * Each lesson names its page by URL, so the page can come from `dir` or from `sources`.
   */
  runnable?: DocsRunnableOptions
}

/** `llms` of the docs module options. */
export interface DocsLlmsOptions {
  details?: string
  sections?: ContentLlmsSection[]
  report?: { url: string } | false
}

/** The site mark: `mask` fills `src` with the text color, else `src` shows as it is, and `dark` in dark mode. */
export interface DocsLogo {
  src: string
  dark: string | null
  mask: boolean
}

/** Options as the client and the server read them from `runtimeConfig.public.docs`. */
export interface DocsPublicConfig {
  appBase: string
  base: string
  site: { name: string, url: string, description: string, logo: DocsLogo | null, badge: { label: string, tooltip: string | null, to: string | null } | null }
  categories: string[]
  railExclude: string[]
  groups: DocsGroup[]
  /** Absent without a `start` option. Nuxt turns a `null` in runtime config into an empty string. */
  start?: { section: string, links: DocsLink[] }
  socials: DocsLink[]
  footer: DocsLink[]
  builtWith: boolean
  banner: string | null
  sitemap: string[]
  /** `stars` is the repository's star count when the build could read it, else `null`. */
  github: { repo: string, branch: string, dir: string, url: string, stars: number | null } | false
  icons: DocsIcons
  mcp: { name: string, url: string, guide: string | null } | false
  /** Whether app pages that are not docs pages get a converted Markdown copy. */
  markdownPages: boolean
  assistant: { agent: string } | false
  ogImage: { component: string } | false
}

declare module "nuxt/schema" {
  interface PublicRuntimeConfig { docs: DocsPublicConfig }
}
declare module "nitro/types" {
  interface NitroRuntimeConfig { public: PublicRuntimeConfig }
}

interface DiscoveryLink {
  href: string
  anchor?: string
}

interface DiscoveryRuntime {
  agentDiscovery?: { links: DiscoveryLink[] }
  public?: { agentDiscovery?: { resources: DiscoveryLink[] } }
}

interface PrerenderRoute {
  route: string
  contents?: string
  contentType?: string
  fileName?: string
  error?: Error
}

interface PrerenderResult {
  prerendered: PrerenderRoute[]
  failed: PrerenderRoute[]
}

interface NitroInstance {
  options: NitroOptions & { output?: { publicDir: string } }
  routing?: { routes: { routes: DocsServerRoute[] } }
  hooks?: {
    hook(name: "compiled" | "prerender:done", handler: () => void | Promise<void>): void
    hook(name: "prerender:generate", handler: (route: PrerenderRoute) => void): void
  }
}

interface DocsViteServer {
  watcher: { emit: (event: "change", file: string) => unknown }
  environments?: Record<string, {
    moduleGraph: {
      getModuleById(id: string): object | undefined
      getModulesByFile(file: string): Set<object> | undefined
      invalidateModule(module: object): void
    }
  } | undefined>
}

interface NitroOptions extends Omit<DocsCloudflareNitroOptions, "handlers" | "publicAssets"> {
  devServer?: { runner?: string }
  hooks?: { "prerender:done"?: (result: PrerenderResult) => void | Promise<void> }
  runtimeConfig?: DiscoveryRuntime
  routeRules?: Record<string, DocsRouteRule & { headers?: Record<string, string>, prerender?: boolean }>
  alias?: Record<string, string>
  handlers?: Array<{ route: string, method?: string, handler: string }>
  virtual?: Record<string, string | (() => string | Promise<string>)>
  rollupConfig?: { plugins?: unknown }
  rolldownConfig?: { output?: { minifyInternalExports?: boolean } }
  publicAssets?: Array<{ baseURL?: string, dir: string, fallthrough?: boolean, maxAge?: number }>
  prerender?: { concurrency?: number, crawlLinks?: boolean, autoSubfolderIndex?: boolean, routes?: string[], ignore?: Array<string | RegExp | ((path: string) => boolean | null | undefined)> }
}

interface AgentDiscoveryOptions {
  errors?: boolean
  siteUrl?: string
  source?: string | false
  siteName?: string
  routes?: Array<string | { path: string, raw?: string }>
  discovery?: { links?: Array<{ href: string, rel: string, type?: string, title?: string, anchor?: string, header?: boolean }>, mcpServerCard?: false | { endpoint: string, name?: string } }
}

interface DocsNuxtOptions {
  rootDir: string
  runtimeConfig: { public: { mdc?: unknown } }
  agentDiscovery?: AgentDiscoveryOptions
  linkChecker?: { excludeLinks?: Array<string | RegExp> }
  fonts?: { families?: Array<{ name: string, global?: boolean, weights?: Array<string | number>, styles?: Array<"normal" | "italic" | "oblique">, subsets?: string[] }> }
}

export interface DocsNuxtModule {
  (inlineOptions: DocsModuleOptions, nuxt: never): unknown
  getMeta?: () => Promise<Record<string, unknown>>
}

function docsContentOf(options: DocsModuleOptions, rootDir: string) {
  const contentDir = resolve(rootDir, options.dir ?? "content")
  const sources = options.sources && resolveDocsSources(options.sources, rootDir)
  const resolveBase = () => normalizeDocsBase(options.base ?? (sources || existsSync(join(contentDir, "docs")) ? "/docs" : "/"))
  const base = resolveBase()
  return { contentDir, sources, resolveBase, base, manifestOptions: { dir: contentDir, base, sources: options.sources, rootDir, sections: options.sections } }
}

const initialDocsContent = new WeakMap<object, { options: DocsManifestOptions, snapshot: DocsContentSnapshot }>()
const sameSourceInput = (left: DocsSourceInput, right: DocsSourceInput): boolean => left === right || (typeof left === "object" && typeof right === "object" && !("getKeys" in left) && !("getKeys" in right) && left.source === right.source && left.mount === right.mount && left.frontmatter === right.frontmatter && JSON.stringify(left.exclude ?? null) === JSON.stringify(right.exclude ?? null))
const sameManifestOptions = (left: DocsManifestOptions, right: DocsManifestOptions): boolean => left.dir === right.dir && left.base === right.base && left.rootDir === right.rootDir && left.sources?.length === right.sources?.length && (!left.sources || left.sources.every((source, index) => sameSourceInput(source, right.sources![index]!))) && JSON.stringify(left.sections ?? null) === JSON.stringify(right.sections ?? null)

const docsNuxtModule: DocsNuxtModule = defineNuxtModule<DocsModuleOptions>({
  meta: { configKey: "docs", name: "@vite-hub/docs" },
  defaults: {},
  moduleDependencies: async (nuxt) => {
    // SAFETY: the `docs` key and the inline entry options of this module are its options.
    const docs = (await readModuleOptions(nuxt, ["@vite-hub/docs", "@vite-hub/docs/nuxt", "vite-hub/docs/nuxt"], "docs") ?? {}) as DocsModuleOptions
    const fontsPath = dependency("@nuxt/fonts")
    nuxt.options.alias["@nuxt/fonts"] = fontsPath
    const comments = await docsCommentsDependencies(nuxt, docs.comments)
    const { manifestOptions } = docsContentOf(docs, nuxt.options.rootDir)
    const initial = await readDocsContent(manifestOptions)
    initialDocsContent.set(nuxt, { options: manifestOptions, snapshot: initial })
    const webContainer = await docsWebContainerDefaults(nuxt, webContainerRoutes(docsManifestPages(initial.manifest)))
    const vitehubDefaults = { ...comments["vite-hub/nuxt"]?.defaults, ...webContainer }
    return {
      ...Object.keys(vitehubDefaults).length > 0 ? { "vite-hub/nuxt": { optional: true, defaults: vitehubDefaults } } : {},
      "@nuxt/fonts": { defaults: { throwOnError: false } },
      [dependency("@nuxt/icon")]: {},
      [dependency("@nuxtjs/color-mode")]: { defaults: { classSuffix: "" } },
      [dependency("@vite-hub/ui/nuxt")]: {},
      [dependency("nuxt-agent-discovery")]: {},
      [dependency("nuxt-site-config")]: { defaults: { name: docs.site?.name ?? "Docs", url: docs.site?.url, description: docs.site?.description, defaultLocale: "en" } },
      [dependency("nuxt-og-image")]: {
        defaults: {
          enabled: docs.ogImage !== false,
          zeroRuntime: true,
          runtimeCacheStorage: false,
          compatibility: { dev: { takumi: "node" }, prerender: { takumi: "node" } },
          defaults: { width: 1200, height: 630 },
        },
      },
      [dependency("nuxt-schema-org")]: {},
      ...docs.linkChecker === false ? {} : {
        [fileURLToPath(new URL("./link-checker-redirects.js", import.meta.url))]: {},
        [dependency("nuxt-link-checker")]: { defaults: { failOnError: true, fetchRemoteUrls: false, showLiveInspections: false } },
      },
    }
  },
  async setup(options, nuxt) {
    if (nuxt.options._nitroMajor === 2) throw docsErrorDiagnostics.DOCS_NITRO_3_MISSING()
    const resolver = createResolver(import.meta.url)
    const runtime = resolver.resolve("./runtime")
    const packageRoot = resolver.resolve("..")
    nuxt.options.build.transpile.push(packageRoot)
    nuxt.options.build.transpile.push(/^(?:@comark\/|comark(?:-[\w-]+)?(?:\/|$))/, "@vueuse/core")
    const transform = nuxt.options.imports.transform ??= {}
    transform.include ??= []
    transform.include.push(new RegExp(`^${packageRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`))
    const { contentDir, sources, resolveBase, base, manifestOptions } = docsContentOf(options, nuxt.options.rootDir)
    const sourcesDir = join(nuxt.options.buildDir, "docs/sources")
    /** The folder that the server reads each source's pages from, by page `source` name. */
    const sourceDirs = sources?.map((source, index) => source.dir ?? join(sourcesDir, `docs-${index}`))
    const contentDirsToWatch = sources ? sources.flatMap(source => source.dir ?? []) : [contentDir]
    const agentDir = join(nuxt.options.buildDir, "docs/agent")
    const config = publicConfig(options, base, nuxt.options.app.baseURL)
    const ownsApp = !hasAppComponent(nuxt.options._layers.map(layer => layer.config.srcDir), nuxt.options.extensions)
    nuxt.hook("prepare:types", ({ tsConfig, sharedTsConfig, serverTsConfig }) => {
      const templates = new Set(nuxt.options.build.templates.map(template => template.dst))
      for (const paths of [tsConfig, sharedTsConfig, serverTsConfig].map(config => config?.compilerOptions?.paths)) {
        for (const [alias, target] of Object.entries(nuxt.options.alias)) {
          const declaration = target.replace(/\.mjs$/, ".d.mts")
          if (paths?.[alias] && alias.startsWith("#docs/") && templates.has(declaration)) paths[alias] = [declaration]
        }
      }
    })
    const articleLayout = ownsApp ? "default" : "docs-article"
    const embed = ownsApp
      ? { header: true, rail: true, search: "own" as const }
      : { header: options.embed?.header ?? false, rail: options.embed?.rail ?? false, search: options.embed?.search ?? "host" }
    nuxt.options.alias["#docs/shell"] = addTemplate({ filename: "docs/shell.mjs", write: true, getContents: () => `export const ownsApp = ${ownsApp}\nexport const articleLayout = ${JSON.stringify(articleLayout)}\nexport const embed = ${JSON.stringify(embed)}\n` }).dst
    addTemplate({ filename: "docs/shell.d.mts", write: true, getContents: () => `export declare const ownsApp: boolean\nexport declare const articleLayout: ${JSON.stringify(articleLayout)}\nexport declare const embed: { header: boolean, rail: boolean, search: "own" | "host" }\n` })
    nuxt.hook("vite:extend", async ({ config }) => {
      const { default: tailwind } = await import("@tailwindcss/vite")
      const plugins = config.plugins ??= []
      plugins.push(optionalKatexPlugin())
      if (!plugins.flat().some(plugin => plugin && "name" in plugin && plugin.name.startsWith("@tailwindcss/vite:"))) plugins.push(...tailwind())
    })
    const stylesDir = join(nuxt.options.buildDir, "docs/styles")
    const comarkCss = comarkStylesheets(import.meta.url)
    const kitCss = kitStylesheet(dependency("@vite-hub/kit/styles/default.scoped.css"))
    function writeDocsStyles() {
      rmSync(stylesDir, { force: true, recursive: true })
      mkdirSync(stylesDir, { recursive: true })
      if (comarkCss.base && comarkCss.extra) {
        writeFileSync(join(stylesDir, comarkCss.base.file), comarkCss.base.css)
        writeFileSync(join(stylesDir, comarkCss.extra.file), comarkCss.extra.css)
      }
      else {
        writeFileSync(join(stylesDir, comarkCss.file), comarkCss.css)
      }
      writeFileSync(join(stylesDir, kitCss.file), kitCss.css)
    }
    writeDocsStyles()
    nuxt.hook("build:before", writeDocsStyles)
    if (config.github && !nuxt.options.dev) config.github.stars = await githubStars(config.github.repo)
    nuxt.options.runtimeConfig.public.docs = config
    addTypeTemplate({ filename: "types/vite-hub-docs.d.ts", getContents: () => docsRuntimeConfigTypes })
    setupDocsAssistant(nuxt, config)
    addComponent({ name: "DocsAssistant", filePath: join(runtime, config.assistant ? "app/assistant/DocsAssistant.vue" : "app/assistant/DocsAssistantOff.vue") })
    if (config.assistant) addComponent({ name: "DocsAssistantPanel", filePath: join(runtime, "app/assistant/DocsAssistantPanel.vue") })
    const moduleOptions: DocsNuxtOptions = nuxt.options

    const cachedInitial = initialDocsContent.get(nuxt)
    initialDocsContent.delete(nuxt)
    let read = cachedInitial && sameManifestOptions(cachedInitial.options, manifestOptions) ? cachedInitial.snapshot : await readDocsContent(manifestOptions)
    let manifest = read.manifest
    if (sources && options.base === undefined) {
      const pages = docsManifestPages(manifest)
      const firstPage = pages[0]
      if (firstPage && !pages.some(page => isDocsPath(page.path, base))) {
        useLogger("@vite-hub/docs").warn(formatDiagnostic(docsErrorDiagnostics.DOCS_BASE_EMPTY({ base, path: firstPage.path })))
      }
    }
    /**
     * Resolves when development has read the content after a change. Nuxt generates the app again when a file is added
     * or removed, and the manifest templates wait for this read, so that run does not write the old pages.
     */
    let contentRead: Promise<void> = Promise.resolve()
    let contentReadDone: (() => void) | undefined
    const startContentRead = () => { if (!contentReadDone) contentRead = new Promise((done) => { contentReadDone = done }) }
    const endContentRead = () => { contentReadDone?.(); contentReadDone = undefined }
    const afterContentRead = (source: () => string | Promise<string>): string | Promise<string> => contentReadDone ? contentRead.then(source) : source()
    let sourcePages = new Map<string, string>()
    let sourcesCleared = false
    function writeSources(files: DocsContentSnapshot["files"]) {
      sourcePages = new Map(files.map(file => [`${file.source}/${file.file}`, file.markdown]))
      rmSync(sourcesDir, { force: true, recursive: true })
      for (const file of files) {
        const target = join(sourcesDir, file.source, file.file)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, file.markdown)
      }
    }
    writeSources(read.files)
    /** The Markdown of a page, from the content folder or from the copy of its Content Source. */
    const pageFile = (page: DocsPage): string => join(page.source ? sourceDirs![Number(page.source.slice(5))]! : contentDir, page.file)
    const readPage = (page: DocsPage): string => sourcePages.get(`${page.source}/${page.file}`) ?? readFileSync(pageFile(page), "utf8")
    const runnable = options.runnable || docsManifestPages(manifest).some(page => isDocsWorkspaceLayout(page.layout))
      ? await setupDocsRunnable(options.runnable ?? {}, {
        nuxt,
        content: {
          pages: () => docsManifestPages(manifest),
          read: (path) => {
            const page = docsManifestPages(manifest).find(page => page.path === normalizeDocsPath(path))
            return page && readPage(page)
          },
        },
      })
      : undefined
    nuxt.options.alias["#docs/workspaces"] = addTemplate({ filename: "docs/workspaces.mjs", write: true, getContents: () => runnable?.workspaces ?? "export default {}\n" }).dst
    addTemplate({
      filename: "docs/workspaces.d.mts",
      write: true,
      getContents: () => `declare const workspaces: Record<string, (() => Promise<{ default: import(${JSON.stringify(ownModule(import.meta.url, "runnable"))}).DocsWorkspaceData }>) | undefined>\nexport default workspaces\n`,
    })
    /**
     * Content renders the agent copy of each page on request. `rawMarkdown` is a function of the app's build, so it runs
     * here, and the server reads each page that it changed from `docs/agent/<source>/<file>`. `nuxi build` empties the
     * build folder after the modules load, so it runs before the build. It returns the paths of the copies.
     */
    async function writeAgentSources(snapshot = read): Promise<string[]> {
      if (!sourcesCleared || snapshot !== read) writeSources(snapshot.files)
      rmSync(agentDir, { force: true, recursive: true })
      mkdirSync(agentDir, { recursive: true })
      const rawMarkdown = options.rawMarkdown
      if (!rawMarkdown) return []
      const results = await mapWithLimit(docsManifestPages(snapshot.manifest), nuxt.options.dev ? 1 : 16, async (page) => {
        const source = readPage(page)
        const rewritten = await rawMarkdown(source, page)
        if (rewritten === source) return null
        const target = join(agentDir, docsContentSource(page), page.file)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, rewritten)
        return target
      })
      return results.filter((target): target is string => target !== null)
    }
    let agentCopies: string[] = []
    nuxt.hook("build:before", async () => {
      agentCopies = await writeAgentSources()
      if (!nuxt.options.dev) {
        sourcePages.clear()
        read = { manifest, files: [] }
        sourcesCleared = true
      }
    })
    const indexedPagePaths = docsManifestPages(manifest).filter(docsPageIndexed).map(page => docsAppPath(page.path, config.appBase))
    const indexedPageExclusions = new Set<string | RegExp>(indexedPagePaths)
    if (indexedPagePaths.length)
      indexedPageExclusions.add(new RegExp(`^(?:${indexedPagePaths.map(path => RegExp.escape(path)).join("|")})[?#]`))
    if (options.linkChecker !== false) {
      const linkChecker = (moduleOptions.linkChecker ??= {})
      linkChecker.excludeLinks = [
        ...linkChecker.excludeLinks ?? [],
        ...options.linkChecker?.excludeLinks ?? [],
        ...config.mcp ? [/^(?:cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install|vscode:mcp\/install)\?/] : [],
        ...docsManifestPages(manifest).map(page => docsAppPath(docsRawPath(page.path), config.appBase)),
        ...docsManifestPages(manifest).filter(page => !docsPageIndexed(page)).map(page => docsAppPath(page.path, config.appBase)),
        ...indexedPageExclusions,
      ]
    }

    moduleOptions.runtimeConfig.public.mdc ??= { headings: { anchorLinks: { h1: false, h2: true, h3: true, h4: true, h5: false, h6: false } } }
    const fonts = moduleOptions.fonts ??= {}
    const families = fonts.families ??= []
    for (const name of ["Geist", "Geist Mono"]) {
      if (!families.some(family => family.name === name)) {
        families.push({
          name,
          global: true,
          weights: ["100 900"],
          styles: ["normal"],
          subsets: ["latin"],
        })
      }
    }

    if (ownsApp) setDocsHead(nuxt.options.app.head, config.site.name)

    const discovery: AgentDiscoveryOptions = {
      source: false,
      siteName: config.site.name,
      siteUrl: config.site.url,
      discovery: {
        links: [
          { href: "/sitemap.md", rel: "sitemap", type: "text/markdown", title: "Sitemap (Markdown): every page on the site" },
          { href: "/llms.txt", rel: "describedby", type: "text/plain", title: "llms.txt: index of the documentation for LLMs" },
          { href: "/llms.txt", rel: "service-desc", type: "text/plain", anchor: "/", header: false },
          { href: "/llms-full.txt", rel: "describedby", type: "text/plain", title: "llms-full.txt: the full documentation as a single file" },
          { href: "/llms-full.txt", rel: "service-desc", type: "text/plain", anchor: "/", header: false },
          { href: config.appBase === "/" ? "/sitemap.xml" : `${config.site.url}${docsAppPath("/sitemap.xml", config.appBase)}`, rel: "sitemap", type: "application/xml", title: "Sitemap (XML)" },
        ],
        mcpServerCard: config.mcp ? { endpoint: `${config.site.url}${docsAppPath("/mcp", config.appBase)}`, name: config.mcp.name } : false,
      },
    }
    const agentDiscoveryOptions: AgentDiscoveryOptions = defu(moduleOptions.agentDiscovery, discovery)
    if (agentDiscoveryOptions.errors !== false) nuxt.options.experimental.inlineErrorRendering = false
    const discoveryRoutes = (pages: DocsManifest) => {
      const standalone = pages.pages.map(page => page.path).filter(path => path !== "/")
      return config.appBase === "/"
        ? [...new Set([...pages.root?.path === "/" || pages.pages.some(page => page.path === "/") ? ["/"] : [], config.base, `${config.base.replace(/\/+$/, "")}/**`, ...standalone])]
        : docsManifestPages(pages).flatMap(page => [...new Set([page.path, docsAppPath(page.path, config.appBase).replace(/(.)\/$/, "$1")])]
            .map(path => ({ path, raw: docsAppPath(docsRawPath(page.path), config.appBase) })))
    }
    const ownDiscoveryRoutes = Boolean(agentDiscoveryOptions.routes?.length)
    if (!ownDiscoveryRoutes) agentDiscoveryOptions.routes = discoveryRoutes(manifest)
    moduleOptions.agentDiscovery = agentDiscoveryOptions
    /**
     * What the module reads from the manifest only when Nuxt starts: the mount of the docs page route, the routes
     * that negotiate Markdown, and the workspace pages, whose modules and isolated routes are set up then. A content
     * change that moves them needs a restart. Any other change reloads the pages. `<base>/**` already covers a new page
     * below the base.
     */
    const startupShape = (pages: DocsManifest) => JSON.stringify([
      docsMount(pages),
      ownDiscoveryRoutes ? null : discoveryRoutes(pages).filter(route => typeof route !== "string" || route.endsWith("/**") || !isDocsPath(route, config.base)),
      workspacePages(docsManifestPages(pages)).map(page => [page.path, page.layout, page.workspace]),
    ])
    let packDevFiles = false

    const agentFile = addTemplate({
      filename: "docs/agent.mjs",
      write: true,
      getContents: () => {
        const report = docsReportUrl(options)
        const details = [options.llms?.details?.trim(), report ? docsReportDetails(report) : undefined].filter(Boolean).join("\n\n")
        return `export default ${JSON.stringify({ llms: { ...details ? { details } : {}, ...options.llms?.sections ? { sections: options.llms.sections } : {} }, report })}\n`
      },
    }).dst

    const manifestSource = () => `export default JSON.parse(${JSON.stringify(JSON.stringify(manifest))})\n`
    const manifestFile = addTemplate({ filename: "docs/manifest.mjs", getContents: () => afterContentRead(manifestSource), write: true }).dst
    addTemplate({ filename: "docs/manifest.d.ts", getContents: () => `import type { DocsManifest } from "@vite-hub/docs"\ndeclare const manifest: DocsManifest\nexport default manifest\n`, write: true })
    const builtApp = nuxt.options.dev ? undefined : docsAppManifest(manifest, { panels: true })
    const appManifest = () => builtApp?.manifest ?? docsAppManifest(manifest, { panels: false }).manifest
    nuxt.options.alias["#docs/manifest"] = addTemplate({ filename: "docs/app-manifest.mjs", getContents: () => afterContentRead(() => docsAppManifestSource(appManifest())), write: true }).dst
    const panelFiles = (builtApp?.panels ?? []).map((panel, index) => ({
      path: panel.path,
      file: addTemplate({ filename: `docs/panels/${index}.mjs`, getContents: () => docsAppPanelSource(panel), write: true }).dst,
    }))
    nuxt.options.alias["#docs/panels"] = addTemplate({
      filename: "docs/panels.mjs",
      write: true,
      getContents: () => `export default {\n${panelFiles.map(({ path, file }) => `  ${JSON.stringify(path)}: () => import(${JSON.stringify(file)}),\n`).join("")}}\n`,
    }).dst
    addTemplate({ filename: "docs/panels.d.mts", write: true, getContents: () => `import type { DocsPanelLoaders } from "@vite-hub/docs"\ndeclare const panels: DocsPanelLoaders\nexport default panels\n` })
    addTemplate({ filename: "docs/app-manifest.d.mts", getContents: () => `import type { DocsAppPage, DocsManifest } from "@vite-hub/docs"\ndeclare const manifest: DocsManifest<DocsAppPage>\nexport default manifest\n`, write: true })
    nuxt.options.alias["#docs/navigation"] = resolver.resolve("./navigation.js")
    nuxt.options.alias["#docs/runnable"] = resolver.resolve("./runnable.js")
    nuxt.options.alias["#docs/primitive-rail"] = resolver.resolve("./primitive-rail.js")
    nuxt.options.alias["#docs/comark-css"] = addTemplate({
      filename: "docs/comark-css.mjs",
      write: true,
      getContents: () => [
        `export default ${JSON.stringify(comarkCss.file)}`,
        `export const names = ${JSON.stringify(comarkCss.names)}`,
        `export const base = ${JSON.stringify(comarkCss.base ? { file: comarkCss.base.file, names: comarkCss.base.names } : null)}`,
        `export const extra = ${JSON.stringify(comarkCss.extra ? { file: comarkCss.extra.file, names: comarkCss.extra.names } : null)}`,
        "",
      ].join("\n"),
    }).dst
    addTemplate({
      filename: "docs/comark-css.d.mts",
      write: true,
      getContents: () => [
        "declare const file: string",
        "export default file",
        "export declare const names: string[]",
        "export declare const base: { file: string, names: string[] } | null",
        "export declare const extra: { file: string, names: string[] } | null",
        "",
      ].join("\n"),
    })
    nuxt.options.alias["#docs/kit-css"] = addTemplate({ filename: "docs/kit-css.mjs", write: true, getContents: () => `export default ${JSON.stringify(kitCss.file)}\n` }).dst
    addTemplate({ filename: "docs/kit-css.d.mts", write: true, getContents: () => "declare const file: string\nexport default file\n" })
    const contentEntry = await findContentEntry({ projectRoot: nuxt.options.rootDir, serverDirs: [nuxt.options.serverDir] })
    const contentFile = addTemplate({
      filename: "docs/content.mjs",
      write: true,
      getContents: () => contentEntry ? `export { default as content } from ${JSON.stringify(contentEntry)}\n` : "export const content = undefined\n",
    }).dst

    const parserEntry = options.parser ? resolve(nuxt.options.rootDir, options.parser) : null
    const parserFile = addTemplate({
      filename: "docs/parser.mjs",
      write: true,
      getContents: () => `${parserEntry ? `export { default } from ${JSON.stringify(parserEntry)}` : "export default {}"}\nexport const githubRepo = ${JSON.stringify(options.github ? options.github.repo : null)}\n`,
    }).dst

    const publicDirs = () => nuxt.options._layers.map(layer => resolve(layer.cwd, layer.config.dir?.public ?? "public"))
    const imageSizesFile = addTemplate({
      filename: "docs/image-sizes.mjs",
      write: true,
      getContents: async () => `export default ${JSON.stringify(await publicImageSizes(publicDirs()))}\n`,
    }).dst

    const componentsEntry = options.components ? resolve(nuxt.options.rootDir, options.components) : null
    nuxt.options.alias["#docs/custom-components"] = addTemplate({ filename: "docs/custom-components.mjs", write: true, getContents: () => componentsEntry ? `export { default } from ${JSON.stringify(componentsEntry)}\n` : "export default {}\n" }).dst
    addTemplate({ filename: "docs/custom-components.d.mts", write: true, getContents: () => `import type { Component } from "vue"\ndeclare const components: Record<string, Component>\nexport default components\n` })
    addTypeTemplate({
      filename: "types/docs-page-meta.d.ts",
      getContents: () => `declare module "#app" {\n  interface PageMeta {\n    /** \`false\` hides the docs sidebar. \`"collapsed"\` shows a narrow strip with a button that opens it. */\n    sidebar?: boolean | "collapsed"\n  }\n}\nexport {}\n`,
    })

    const examplesDir = resolve(nuxt.options.srcDir, options.examples ?? "examples")
    const exampleFiles = () => existsSync(examplesDir) ? readdirSync(examplesDir).filter(file => file.endsWith(".vue")).sort() : []
    nuxt.options.alias["#docs/examples"] = addTemplate({
      filename: "docs/examples.mjs",
      write: true,
      getContents: () => `export default {\n${exampleFiles().map(file => `  ${JSON.stringify(file.slice(0, -4))}: () => import(${JSON.stringify(join(examplesDir, file))}),`).join("\n")}\n}\n`,
    }).dst
    addTemplate({ filename: "docs/examples.d.mts", write: true, getContents: () => `import type { Component } from "vue"\ndeclare const examples: Record<string, (() => Promise<{ default: Component }>) | undefined>\nexport default examples\n` })
    const exampleSourcesFile = addTemplate({
      filename: "docs/example-sources.mjs",
      write: true,
      getContents: () => `export default ${JSON.stringify(Object.fromEntries(exampleFiles().map(file => [file.slice(0, -4), readFileSync(join(examplesDir, file), "utf8")])))}\n`,
    }).dst
    nuxt.hook("builder:watch", async (_event, path) => {
      if (resolve(nuxt.options.srcDir, path).startsWith(`${examplesDir}${sep}`)) await updateTemplates({ filter: template => template.filename.startsWith("docs/example") })
    })

    const extractContentClasses = createDocsContentClassesExtractor()
    const contentClassesSource = async () => `${(await extractContentClasses(docsManifestPages(manifest).map(page => [`${page.source ?? "docs"}\0${page.file}`, readPage(page)] as const))).join("\n")}\n`
    const contentClasses = addTemplate({ filename: "docs/content-classes.txt", write: true, getContents: () => afterContentRead(contentClassesSource) }).dst

    if (nuxt.options.dev) {
      nuxt.options.watch = [...new Set([...(nuxt.options.watch ?? []), examplesDir])]
      let timer: ReturnType<typeof setTimeout> | undefined
      let reading = Promise.resolve()
      let regeneration = Promise.resolve()
      let closed = false
      let viteServer: DocsViteServer | undefined
      nuxt.hook("vite:serverCreated", (server) => { viteServer = server })
      const shape = startupShape(manifest)
      const isContentFile = (file: string) => /(\.md|\.navigation\.yml)$/.test(file) && contentDirsToWatch.some(dir => resolve(file).startsWith(`${dir}${sep}`))
      nuxt.hook("vite:extend", ({ config }) => {
        (config.plugins ??= []).push({
          name: "vite-hub:docs-content",
          applyToEnvironment: environment => environment.name === "nitro",
          hotUpdate: {
            order: "pre",
            handler: ({ file }) => isContentFile(file) ? [] : undefined,
          },
        })
      })
      /**
       * Shows a content change without a restart. Content reads each page on request, so only the generated modules
       * change: the manifest of the app and the server, `#docs/files`, which lists the files, and the changed files.
       * Returns false when Nitro does not run in Vite, where the server must restart to see a new manifest.
       */
      async function reloadPages(change: { files: string[], manifest: boolean, list: boolean }): Promise<boolean> {
        const nitro = viteServer?.environments?.nitro
        if (!viteServer || !nitro) return false
        if (change.manifest) {
          await updateTemplates({ filter: template => template.filename === "docs/manifest.mjs" || template.filename === "docs/app-manifest.mjs" })
          const source = manifestSource()
          if (!existsSync(manifestFile) || readFileSync(manifestFile, "utf8") !== source) writeFileSync(manifestFile, source)
        }
        const nextClasses = await contentClassesSource()
        if (!existsSync(contentClasses) || readFileSync(contentClasses, "utf8") !== nextClasses) {
          writeFileSync(contentClasses, nextClasses)
          viteServer.watcher.emit("change", contentClasses)
        }
        const modules = [...change.files.flatMap(file => [...nitro.moduleGraph.getModulesByFile(file) ?? []]), ...change.list ? [nitro.moduleGraph.getModuleById("#docs/files")] : []]
        for (const module of modules) if (module) nitro.moduleGraph.invalidateModule(module)
        if (change.manifest || modules.length) viteServer.watcher.emit("change", manifestFile)
        return true
      }
      const logError = (error: unknown) => useLogger("@vite-hub/docs").error(error)
      const restart = () => { void Promise.resolve(nuxt.callHook("restart")).catch(logError) }
      /** The changed files since the last run, or null when a watcher did not name one. */
      let changed: Set<string> | null = new Set()
      let contentVersion = 0
      /** Reads the content again after a change of `file`, or of any file when the watcher did not name one. */
      function schedule(file: string | null) {
        if (file) changed?.add(file)
        else changed = null
        const version = ++contentVersion
        startContentRead()
        clearTimeout(timer)
        timer = setTimeout(() => {
          const files = changed
          changed = new Set()
          const result = reading.then(async () => {
            if (closed) return
            try {
              if (resolveBase() !== base) return "restart" as const
              const next = await readDocsContent(manifestOptions)
              const previous = JSON.stringify(manifest)
              const copies = await writeAgentSources(next)
              const copiesChanged = copies.join("\n") !== agentCopies.join("\n")
              agentCopies = copies
              read = next
              manifest = next.manifest
              const manifestChanged = JSON.stringify(manifest) !== previous
              return {
                files: [...files ?? docsManifestPages(manifest).map(pageFile), ...copies],
                copies,
                copiesChanged,
                manifestChanged,
                shapeChanged: manifestChanged && startupShape(manifest) !== shape,
                listChanged: manifestChanged || copiesChanged || files === null,
              }
            }
            catch (error) {
              logError(error)
            }
            finally {
              if (version === contentVersion) endContentRead()
            }
          })
          reading = result.then(() => {})
          regeneration = regeneration.then(async () => {
            const change = await result
            if (closed || !change) return
            if (change === "restart" || packDevFiles) return restart()
            const reloaded = !change.shapeChanged && await reloadPages({
              files: change.files,
              manifest: change.manifestChanged,
              list: change.listChanged,
            })
            if (reloaded) return
            for (const file of change.copies) viteServer?.watcher.emit("change", file)
            if (change.manifestChanged || change.copiesChanged) restart()
          }).catch(logError)
        }, 100)
      }
      nuxt.hook("builder:watch", (_event, path) => {
        const file = resolve(nuxt.options.srcDir, path)
        if (isContentFile(file)) schedule(file)
      })
      const watchers = contentDirsToWatch.map(contentDir => {
        let watchDir = contentDir
        while (!existsSync(watchDir) && dirname(watchDir) !== watchDir) watchDir = dirname(watchDir)
        return watch(watchDir, { recursive: true }, (event, file) => {
          if (file) {
            const changedPath = resolve(watchDir, file)
            if (changedPath !== contentDir && !changedPath.startsWith(`${contentDir}${sep}`) && !contentDir.startsWith(`${changedPath}${sep}`)) return
            if (event === "change" && !/(\.md|\.navigation\.yml)$/.test(file)) return
            schedule(changedPath)
          }
          else schedule(null)
        })
      })
      nuxt.hook("close", async () => {
        closed = true
        clearTimeout(timer)
        for (const watcher of watchers) watcher.close()
        endContentRead()
        await regeneration
      })
    }

    const cssSources = [join(runtime, "app"), contentClasses].map(source => `@source "${source}";`).join("\n")
    const sharedTheme = join(runtime, "theme/vitehub.css")
    const scopedTheme = ownsApp ? null : addTemplate({
      filename: "docs/theme.css",
      write: true,
      getContents: () => docsThemeCss(sharedTheme),
    })
    const docsCss = addTemplate({
      filename: "docs/docs.css",
      write: true,
      getContents: (): string => [
        `@layer theme, base, kit, comark, components, utilities;`,
        `@import "${stylesheet("tailwindcss")}";`,
        `@import "${dependency("@vite-hub/kit/styles/tailwind.css")}";`,
        `@import "${scopedTheme?.dst ?? sharedTheme}";`,
        `@import "${join(runtime, "theme/design.css")}";`,
        cssSources,
        "",
      ].join("\n"),
    })
    nuxt.options.css.unshift(docsCss.dst)

    Reflect.apply(nuxt.hook, nuxt, ["icon:clientBundleIcons", (icons: Set<string>) => {
      const { nitro, appConfig } = nuxt.options
      const iconConfig: unknown = appConfig.icon
      const provider = typeof iconConfig === "object" && iconConfig !== null && "provider" in iconConfig ? iconConfig.provider : undefined
      const bundleContent = nitro?.static || provider === "none"
        || (typeof provider === "object" && provider !== null && "client" in provider && provider.client === "none")
      const pages = bundleContent ? docsManifestPages(manifest) : []
      const names = [
        ...shellIcons,
        config.icons.page,
        config.icons.section,
        ...[...config.start?.links ?? [], ...config.socials].map(link => link.icon),
        ...manifest.sections.flatMap(section => [docsSectionIcon(config.icons, section), docsRailIcon(config.icons, section)]),
        ...config.groups.map(group => group.icon),
        ...pages.map(page => docsPageIcon(config.icons, page)),
        ...pages.flatMap(page => readPage(page).match(markdownIconName) ?? []),
      ]
      for (const name of names) {
        const icon = name && iconifyName(name)
        if (icon) icons.add(icon)
      }
    }])

    const contentDirs = [join(runtime, "app/components/content"), ...nuxt.options._layers.map(layer => join(layer.config.srcDir, "components/content")).filter(dir => existsSync(dir))]
    addComponentsDir({ path: contentDirs[0]!, pathPrefix: false, priority: -1 })
    addComponentsDir({ path: join(runtime, "app/components"), pathPrefix: false, priority: -1, ignore: ["content/**"] })
    nuxt.hook("components:dirs", (dirs) => {
      for (const path of contentDirs.slice(1)) dirs.unshift({ path, pathPrefix: false, prefix: "" })
    })
    let contentComponents: Array<{ kebabName: string, filePath: string }> = []
    nuxt.hook("components:extend", (components) => {
      contentComponents = components.filter(component => contentDirs.some(dir => component.filePath.startsWith(`${dir}/`)))
    })
    nuxt.options.alias["#docs/components"] = addTemplate({
      filename: "docs/components.mjs",
      write: true,
      getContents: () => [
        `export default {\n${contentComponents.map(component => `  ${JSON.stringify(component.kebabName)}: () => import(${JSON.stringify(component.filePath)}),`).join("\n")}\n}`,
        `export const pageBlocks = ${JSON.stringify(contentComponents.filter(component => !component.filePath.startsWith(`${contentDirs[0]}/`)).map(component => component.kebabName))}`,
        "",
      ].join("\n"),
    }).dst
    addTemplate({ filename: "docs/components.d.mts", write: true, getContents: () => `import type { Component } from "vue"\ndeclare const components: Record<string, (() => Promise<{ default: Component }>) | undefined>\nexport default components\nexport declare const pageBlocks: string[]\n` })
    addImportsDir([join(runtime, "app/composables"), join(runtime, "app/utils")])
    nuxt.hook("app:templates", (app) => {
      app.layouts.docs ??= { file: join(runtime, "app/layouts/docs.vue"), name: "docs" }
      app.layouts[articleLayout] ??= { file: join(runtime, "app/layouts/default.vue"), name: articleLayout }
    })
    if (!nuxt.options._layers.some(layer => layer.config.experimental?.defaults?.nuxtLink?.prefetchOn))
      nuxt.options.experimental.defaults.nuxtLink.prefetchOn = { visibility: false, interaction: true }
    nuxt.hook("build:manifest", (chunks) => {
      for (const chunk of Object.values(chunks)) chunk.prefetch = false
    })
    addPlugin({ src: join(runtime, "app/plugins/theme-color.ts"), mode: "all" })
    addPlugin({ src: join(runtime, "app/plugins/icon-stroke.ts"), mode: "all" })
    addRouteMiddleware({ name: "docs-layout", path: join(runtime, "app/middleware/docs-layout.ts"), global: true })
    /** Link patterns of the app's own pages, which the Content check of the docs links accepts. */
    let appPageLinks: string[] = []
    let appReplacesDocs = false
    extendPages((pages) => {
      appPageLinks = docsAppPageLinks(pages)
      const mount = docsMount(manifest)
      appReplacesDocs = replacesDocsPage(pages, mount)
      if (appReplacesDocs) return
      pages.push({ name: "docs-page", path: `${mount === "/" ? "" : mount}/:slug(.*)*`, file: join(runtime, "app/pages/docs-page.vue") })
    })
    const nuxtApp = [resolve(nuxt.options.appDir, "components/welcome.vue"), resolve(nuxt.options.appDir, "../pages/runtime/app.vue")]
    const nuxtErrorPage = resolve(nuxt.options.appDir, "components/nuxt-error-page.vue")
    nuxt.hook("app:resolve", (app) => {
      if (ownsApp && (!app.mainComponent || nuxtApp.includes(app.mainComponent))) app.mainComponent = join(runtime, "app/app.vue")
      if (ownsApp && (!app.errorComponent || app.errorComponent === nuxtErrorPage)) app.errorComponent = join(runtime, "app/error.vue")
      if (!ownsApp && app.mainComponent) warnAppComponent(app.mainComponent)
    })
    nuxt.hook("builder:watch", (event, path) => {
      if ((event === "add" || event === "unlink") && /(^|\/)app\.\w+$/i.test(path) && hasAppComponent(nuxt.options._layers.map(layer => layer.config.srcDir), nuxt.options.extensions) === ownsApp) {
        void Promise.resolve(nuxt.callHook("restart")).catch(error => useLogger("@vite-hub/docs").error(error))
      }
    })

    addServerHandler({ route: "/api/_docs/page/**", handler: resolver.resolve("./runtime/server/page.js") })
    addServerHandler({ route: "/api/_docs/search.json", handler: resolver.resolve("./runtime/server/search.js") })
    addServerHandler({ route: "/sitemap.xml", handler: resolver.resolve("./runtime/server/sitemap.js") })
    addServerHandler({ middleware: true, handler: resolver.resolve("./runtime/server/trailing-slash.js") })
    for (const method of ["get", "head"] as const) {
      for (const route of ["/llms.txt", "/llms-full.txt", "/sitemap.md"]) addServerHandler({ route, method, handler: resolver.resolve("./runtime/server/llms.js") })
    }
    if (config.mcp) addServerHandler({ route: "/mcp", handler: resolver.resolve("./runtime/server/mcp.js") })
    if (config.markdownPages) addServerHandler({ middleware: true, handler: resolver.resolve("./runtime/server/markdown.js") })

    /**
     * The routes that the build prerenders. Nuxt lets the client read `_payload.json` only when the Nitro config lists
     * prerender routes. Routes from the `prerender:routes` hook come too late: the prerendered HTML then has no page
     * data, and every static page hydrates to "Page not found".
     */
    function prerenderRoutes(): string[] {
      return [
        ...docsIndexedPages(manifest).flatMap(page => [
          page.path,
          `/api/_docs/page${page.path === "/" ? "/index" : page.path}.json`,
        ]),
        ...docsManifestPages(manifest).map(page => docsRawPath(page.path)),
        "/api/_docs/search.json",
        "/sitemap.xml",
        "/sitemap.md",
        "/llms.txt",
        "/llms-full.txt",
      ]
    }

    const nitroOptions = (nuxt.options.nitro ??= {})
    const prerenderOptions: { failOnError?: boolean, concurrency?: number } = (nitroOptions.prerender ??= {})
    prerenderOptions.concurrency ??= 4

    const buildingHints = () => !nuxt.options.dev && !Reflect.get(nuxt.options, "_prepare") && !Reflect.get(nuxt.options, "vitehubCliDiscovery")
    const hintsConfig = () => ({ root: nuxt.options.rootDir, command: "build" as const, logger: useLogger("@vite-hub/docs") })
    const startHints = () => {
      if (buildingHints()) startViteHubHints(hintsConfig(), nuxt)
    }
    nuxt.hook("build:before", startHints)
    Reflect.apply(nuxt.hook, nuxt, ["nitro:build:before", startHints])
    let checkSourceLinks: (() => Promise<void>) | undefined
    Reflect.apply(nuxt.hook, nuxt, ["nitro:init", (nitro: NitroInstance) => {
      packDevFiles = nuxt.options.dev && nuxt.options.experimental.nitroViteEnvironment !== true
        && (nitro.options.devServer?.runner || process.env.NITRO_DEV_RUNNER) === "miniflare"
      const building = !nuxt.options.dev && !Reflect.get(nuxt.options, "_prepare")
      if (building) setDocsCloudflareWorkerFirst(nitro.options)
      const seoAudit = options.seoAudit ?? "warn"
      const redirects = docsRedirects(nitro.options.routeRules ?? {})
      const settings = options.linkChecker || {}
      const runtimePath = () => docsRuntimePath(nitro.options, config.appBase, docsMount(manifest))
      const excludeLinks = [
        ...(moduleOptions.linkChecker?.excludeLinks ?? []).filter(link => !indexedPageExclusions.has(link)),
        ...settings.excludeLinks ?? [],
        ...redirects.map(redirect => docsAppPath(redirect.from, config.appBase)),
        ...config.mcp ? [docsAppPath("/mcp", config.appBase)] : [],
      ]
      const excluded = docsLinkExclusion(excludeLinks)
      const outputFile = nitro.options.output && docsOutputFile(nitro.options.output.publicDir, config.appBase)
      const appPage = (path: string) => appPageLinks.some(pattern => posix.matchesGlob(path, pattern))
      const base = config.appBase.replace(/\/+$/, "")
      let contentCheck: Promise<ContentCheckResult> | undefined
      const checkContent = () => contentCheck ??= (async () => {
        const isRuntimePath = runtimePath()
        return checkDocsContent(manifestOptions, manifest, config.appBase, {
          isLinkTarget: (url, href) => {
            const path = url.pathname
            if (base && path !== base && !path.startsWith(`${base}/`)) return true
            return excluded(url, href) || appPage(path.slice(base.length) || "/") || isRuntimePath(path) || Boolean(outputFile?.(path))
          },
          ...config.site.url ? { site: config.site.url } : {},
          titleTemplate: `%s · ${config.site.name}`,
        })
      })()
      const preparsedLinks = new Map<string, DocsLinkDocument | undefined>()
      if (options.linkChecker !== false && building) {
        const serverRoutes = docsServerRoutes(nitro.routing?.routes.routes ?? [], resolver.resolve("./runtime"))
        const problems = docsRedirectProblems(manifest, redirects, serverRoutes)
        if (problems.length) throw docsRedirectError(problems)
        let sourceLinks: Promise<void> | undefined
        const checkLinks = () => sourceLinks ??= (async () => {
          const checked = await checkContent()
          const broken = docsContentLinkProblems(checked)
          if (broken.length) throw docsLinkError(broken)
          useLogger("@vite-hub/docs").info?.(`Checked the links of ${checked.sources.reduce((pages, source) => pages + source.pages, 0)} Markdown pages with \`vitehub content check\``)
        })()
        checkSourceLinks = checkLinks
        nitro.hooks?.hook("compiled", async () => {
          if (!nitro.options.output) return
          try {
            await checkLinks()
            const result = checkDocsLinks({ dir: nitro.options.output.publicDir, siteUrl: config.site.url || "https://docs.local", appBase: config.appBase, ...settings, isRuntimePath: runtimePath(), excludeLinks, parsed: preparsedLinks.size ? preparsedLinks : undefined })
            useLogger("@vite-hub/docs").info?.(`Checked links and fragments of ${result.pages} pages`)
          } finally { preparsedLinks.clear() }
        })
      }
      if (seoAudit && building) {
        const origin = `${config.site.url || "http://docs.invalid"}${config.appBase.replace(/\/+$/, "")}`
        const pages: DocsSeoPage[] = []
        let sitemap: string[] = []
        nitro.hooks?.hook("prerender:generate", (route) => {
          if (route.error) return
          const isSitemap = route.route === "/sitemap.xml"
          const isHtml = !isSitemap && Boolean(route.fileName?.endsWith(".html") && route.contentType?.includes("text/html"))
          if (!isSitemap && !isHtml) return
          const contents = route.contents
          if (!contents) return
          if (isSitemap) sitemap = docsSitemapPaths(contents, origin)
          else if (options.linkChecker !== false && nitro.options.output && route.fileName) {
            const parsed = readDocsSeoAndLinks(route.route, contents, origin)
            pages.push(parsed.seo)
            const file = resolve(nitro.options.output.publicDir, route.fileName.replace(/^[/\\]+/, ""))
            preparsedLinks.set(file, preparsedLinks.has(file) ? undefined : parsed.links)
          }
          else pages.push(readDocsSeoPage(route.route, contents, origin))
        })
        const adapted = new Set((sources ?? []).flatMap((source, index) => source.frontmatter ? [`docs-${index}`] : []))
        nitro.hooks?.hook("prerender:done", async () => {
          const rendered = new Set(pages.map(page => page.path))
          const candidates = appReplacesDocs ? [] : docsManifestPages(manifest).filter(page => rendered.has(page.path) && !appPage(page.path) && !(page.source && adapted.has(page.source)))
          const problems = docsSeoProblems(pages, sitemap, {
            endpoints: config.mcp ? ["/mcp"] : [],
            playgrounds: docsManifestPages(manifest).filter(page => page.layout === "playground").map(page => page.path),
            siteUrl: Boolean(config.site.url),
            withSourceLocation: candidates.length ? docsContentSeoLocation(await checkContent(), new Map(candidates.map(page => [page.path, page])), config.appBase) : undefined,
          })
          pages.length = 0
          sitemap = []
          contentCheck = undefined
          if (!problems.length) return
          if (seoAudit === "error" || seoAudit === true) throw docsSeoError(problems)
          if (buildingHints()) for (const hint of docsSeoHints(problems)) reportViteHubHint(hintsConfig(), hint)
        })
      }
    }])
    Reflect.apply(nuxt.hook, nuxt, ["nitro:config", (nitro: NitroOptions) => {
      if (options.linkChecker !== false && !nuxt.options.dev && !Reflect.get(nuxt.options, "_prepare")) {
        const prerenderDone = nitro.hooks?.["prerender:done"]
        nitro.hooks = { ...nitro.hooks, "prerender:done": async (result) => {
          await checkSourceLinks?.()
          await prerenderDone?.(result)
        } }
      }
      if (config.appBase !== "/") {
        for (const link of [...nitro.runtimeConfig?.agentDiscovery?.links ?? [], ...nitro.runtimeConfig?.public?.agentDiscovery?.resources ?? []]) {
          link.href = docsAppPath(link.href, config.appBase)
          if (link.anchor) link.anchor = docsAppPath(link.anchor, config.appBase)
        }
        for (const rule of Object.values(nitro.routeRules ?? {})) {
          for (const key of Object.keys(rule.headers ?? {})) {
            if (key.toLowerCase() === "link") rule.headers![key] = rule.headers![key]!.replace(/<(\/[^>]+)>/g, (_match, path: string) => `<${docsAppPath(path, config.appBase)}>`)
          }
        }
      }
      nitro.handlers = [...nitro.handlers ?? [], ...(["get", "head"] as const).map(method => ({ route: "/raw/**", method, handler: resolver.resolve("./runtime/server/raw.js") }))]
      nitro.alias = {
        ...nitro.alias,
        "#docs/manifest": manifestFile, "#docs/content": contentFile, "#docs/parser": parserFile, "#docs/example-sources": exampleSourcesFile, "#docs/image-sizes": imageSizesFile, "#docs/agent": agentFile,
        "mocked-exports/proxy": mockedExportsProxy(),
      }
      const existingPlugins = nitro.rollupConfig?.plugins
      nitro.rollupConfig = {
        ...nitro.rollupConfig,
        plugins: [
          ...Array.isArray(existingPlugins) ? existingPlugins : existingPlugins ? [existingPlugins] : [],
          optionalKatexPlugin(),
        ],
      }
      nitro.rolldownConfig = defu(nitro.rolldownConfig, { output: { minifyInternalExports: true } })
      const stores = [...sourceDirs ? sourceDirs.map((dir, index) => ({ name: `docs-${index}`, dir })) : [{ name: "docs", dir: contentDir }], { name: "docs-agent", dir: agentDir }]
      const order = () => docsManifestPages(manifest).flatMap((page): Array<[string, string]> => [[page.source ?? "docs", page.file], ["docs-agent", `${docsContentSource(page)}/${page.file}`]])
      nitro.virtual = {
        ...nitro.virtual,
        "#docs/files": () => nuxt.options.dev && !packDevFiles
          ? docsDevFilesModule(stores, { nitroInVite: nuxt.options.experimental.nitroViteEnvironment === true })
          : docsFilesModule(stores, order()),
      }
      nitro.publicAssets = [...nitro.publicAssets ?? [], { baseURL: "/_docs", dir: stylesDir, maxAge: 31_536_000 }]
      nitro.prerender = defu(nitro.prerender, { crawlLinks: docsMount(manifest) === "/", autoSubfolderIndex: false, routes: nuxt.options.dev ? [] : prerenderRoutes() })
      const unindexed = new Set(docsManifestPages(manifest).filter(page => !docsPageIndexed(page)).flatMap(page => [page.path, `/api/_docs/page${page.path}.json`]))
      if (unindexed.size) {
        const prefix = config.appBase.replace(/\/+$/, "")
        nitro.prerender.ignore = [...nitro.prerender.ignore ?? [], (path: string) => {
          const route = path.split(/[?#]/)[0]!
          return unindexed.has(normalizeDocsPath(prefix && route.startsWith(`${prefix}/`) ? route.slice(prefix.length) : route))
        }]
      }
    }])
  },
})

function docsRuntimePath(nitro: NitroOptions, appBase: string, mount: string): (pathname: string) => boolean {
  const routes = createRouter<{ prerender?: boolean }>()
  for (const [path, rule] of Object.entries(nitro.routeRules ?? {})) addRoute(routes, undefined, path, rule)
  const ignored = (nitro.prerender?.ignore ?? []).map(pattern => typeof pattern === "string"
    ? /[*:]/.test(pattern) ? routeToRegExp(pattern) : (path: string) => path.startsWith(pattern)
    : pattern)
  const base = appBase.replace(/\/+$/, "")
  return (pathname) => {
    const appPath = pathname === base ? "/" : pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : undefined
    if ([...new Set([pathname, appPath])].some(path => path !== undefined && ignored.some(pattern => {
      if (typeof pattern === "function") return pattern(path) === true
      pattern.lastIndex = 0
      return pattern.test(path)
    }))) return true
    if (appPath === undefined) return false
    if (mount !== "/" && !isDocsPath(appPath, mount) && !appPath.startsWith("/raw/")) return true
    return findAllRoutes(routes, undefined, appPath).reverse().find(route => route.data.prerender !== undefined)?.data.prerender === false
  }
}

const shellIcons = [
  "i-lucide-file-text", "i-lucide-search-x", "i-lucide-menu", "i-lucide-moon", "i-lucide-sun", "i-lucide-corner-down-left",
  "i-lucide-panel-left-open", "i-lucide-panel-left-close", "i-lucide-circle-alert", "i-lucide-star", "i-lucide-refresh-cw",
  "i-lucide-arrow-left", "i-lucide-arrow-right", "i-lucide-book-open", "i-lucide-check", "i-lucide-chevron-down", "i-lucide-chevron-right", "i-lucide-copy", "i-lucide-file",
  "i-lucide-folder-open", "i-lucide-link", "i-lucide-panel-left", "i-lucide-plug", "i-lucide-search", "i-lucide-x",
  "i-simple-icons-anthropic", "i-simple-icons-claude", "i-simple-icons-cursor", "i-simple-icons-windsurf",
  "i-simple-icons-github", "i-simple-icons-markdown", "i-simple-icons-openai", "i-simple-icons-visualstudiocode",
  "i-vscode-icons-file-type-dotenv", "i-vscode-icons-file-type-js", "i-vscode-icons-file-type-js-official", "i-vscode-icons-file-type-json", "i-vscode-icons-file-type-markdown",
  "i-vscode-icons-file-type-nuxt", "i-vscode-icons-file-type-node", "i-vscode-icons-file-type-text", "i-vscode-icons-file-type-typescript",
  "i-vscode-icons-file-type-vue", "i-vscode-icons-file-type-yaml",
]

const markdownIconName = /(?<![\w-])i-[a-z0-9]+(?:-[a-z0-9]+)+/g

function iconifyName(icon: string): string | null {
  const match = /^i-([a-z0-9]+(?:-icons)?)-(.+)$/.exec(icon)
  return match ? `${match[1]}:${match[2]}` : icon.includes(":") ? icon : null
}

function setDocsHead(head: Nuxt["options"]["app"]["head"], siteName: string): void {
  const meta = head.meta ??= []
  const viewport = meta.find(tag => tag.name === "viewport")
  if (!viewport?.content || viewport.content === "width=device-width, initial-scale=1") {
    if (viewport) meta.splice(meta.indexOf(viewport), 1)
    meta.push({ name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" })
  }
  meta.push({ name: "color-scheme", content: "light dark" })
  head.htmlAttrs = { lang: "en", dir: "ltr", ...head.htmlAttrs, class: [head.htmlAttrs?.class, "vh-docs"].filter(Boolean).join(" ") }
  head.titleTemplate ??= `%s · ${siteName}`
}

function hasAppComponent(srcDirs: string[], extensions: string[]): boolean {
  return srcDirs.some(dir => ["app", "App"].some(name => extensions.some(extension => existsSync(join(dir, `${name}${extension}`)))))
}

function warnAppComponent(file: string): void {
  if (!existsSync(file)) return
  const source = readFileSync(file, "utf8")
  if (!/<(NuxtLayout|nuxt-layout)\b/.test(source)) useLogger("@vite-hub/docs").warn(`${file} has no NuxtLayout. Wrap NuxtPage in NuxtLayout for docs navigation, or remove app.vue to use the docs shell.`)
}

function dependency(name: string): string {
  return fileURLToPath(import.meta.resolve(name))
}

function mockedExportsProxy(): string {
  return createRequire(dependency("nuxt-og-image")).resolve("mocked-exports/proxy-mjs")
}

const missingKatexId = "\0vite-hub:docs-missing-katex"

function optionalKatexPlugin() {
  return {
    name: "vite-hub:docs-optional-katex",
    async resolveId(
      this: { resolve: (source: string, importer?: string, options?: { skipSelf?: boolean }) => Promise<{ id: string } | null> },
      source: string,
      importer?: string,
    ) {
      if (source !== "katex") return null
      return await this.resolve(source, importer, { skipSelf: true }) ?? missingKatexId
    },
    load(id: string) {
      if (id === missingKatexId) return "throw new Error(\"katex is not installed\")\n"
      return null
    },
  }
}

function docsLogo(logo: DocsSiteOptions["logo"], appBase: string): DocsLogo | null {
  if (!logo) return null
  if (typeof logo === "string") return { src: docsAppPath(logo, appBase), dark: null, mask: true }
  return { src: docsAppPath(logo.light, appBase), dark: logo.dark ? docsAppPath(logo.dark, appBase) : null, mask: false }
}

const docsRuntimeConfigTypes = `import type { DocsPublicConfig } from "@vite-hub/docs"

declare module "nuxt/schema" {
  interface PublicRuntimeConfig { docs: DocsPublicConfig }
  interface CustomAppConfig { icon?: { customize?: (content: string, name?: string, prefix?: string) => string } }
}
declare module "@nuxt/schema" {
  interface PublicRuntimeConfig { docs: DocsPublicConfig }
  interface CustomAppConfig { icon?: { customize?: (content: string, name?: string, prefix?: string) => string } }
}

export {}
`

function publicConfig(options: DocsModuleOptions, base: string, appBase: string): DocsPublicConfig {
  const site = options.site ?? {}
  const url = (site.url ?? "").replace(/\/+$/, "")
  const dir = options.dir ?? "content"
  return {
    appBase: docsAppPath("/", appBase),
    base,
    site: {
      name: site.name ?? "Docs",
      url,
      description: site.description ?? "",
      logo: docsLogo(site.logo, appBase),
      badge: site.badge ? { label: site.badge.label, tooltip: site.badge.tooltip ?? null, to: site.badge.to ?? null } : null,
    },
    categories: options.categories ?? [],
    railExclude: options.railExclude ?? [],
    groups: options.groups ?? [],
    start: options.start ? { section: options.start.section, links: options.start.links ?? [] } : undefined,
    socials: options.socials ?? [],
    footer: options.footer ?? [],
    builtWith: options.builtWith !== false,
    banner: options.banner ?? null,
    sitemap: options.sitemap ?? [],
    github: options.github ? { branch: "main", dir, ...options.github, url: `https://github.com/${options.github.repo}`, stars: null } : false,
    icons: { rail: {}, sections: {}, pages: {}, aliases: {}, family: "", page: "i-lucide-file-text", section: "i-lucide-folder", stroke: 1.5, ...options.icons },
    mcp: options.mcp === false ? false : { name: options.mcp?.name ?? (site.name ?? "docs").toLowerCase(), url: `${url}${docsAppPath("/mcp", appBase)}`, guide: options.mcp?.guide ?? null },
    markdownPages: options.markdownPages !== false,
    assistant: options.assistant ? { agent: options.assistant === true ? "docs" : options.assistant.agent ?? "docs" } : false,
    ogImage: options.ogImage === false ? false : { component: options.ogImage?.component ?? "DocsPage" },
  }
}

async function githubStars(repo: string): Promise<number | null> {
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    const stars = typeof body === "object" && body !== null && "stargazers_count" in body ? body.stargazers_count : null
    return typeof stars === "number" ? stars : null
  }
  catch {
    return null
  }
}

export default docsNuxtModule
