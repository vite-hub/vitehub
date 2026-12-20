import { execFile } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { promisify } from "node:util"

import { files, github } from "@vite-hub/source"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createFakeGitHub } from "../../workspace/test/fake-github.ts"

import type { DocsDevFiles, DocsPackedFiles } from "../src/files.ts"
import type { DocsModuleOptions, DocsPublicConfig } from "../src/nuxt.ts"
import { docsAgentCopy, docsReportDetails } from "../src/agent-copy.ts"
import { createDocsManifest } from "../src/manifest.ts"
import { docsMcpInstallLinks, findDocsPage } from "../src/navigation.ts"
import { checkDocsLinks } from "../src/check-links.ts"

type Hook = (...args: never[]) => unknown
const hooks = new Map<string, Hook[]>()
const templates = new Map<string, () => string>()
const handlers: Array<{ route?: string, method?: string, handler?: string, middleware?: boolean }> = []
let templateDir = "/build"
const updateTemplates = vi.hoisted(() => vi.fn<(options: { filter: (template: { filename: string }) => boolean }) => Promise<void>>())
const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }))
vi.mock("@nuxt/kit", () => ({
  defineNuxtModule: (definition: { setup: object, moduleDependencies: unknown }) => Object.assign(definition.setup, { moduleDependencies: definition.moduleDependencies }),
  createResolver: () => ({ resolve: (path: string) => resolve(import.meta.dirname, path === "./runtime" ? ".." : "../src", path) }),
  addTemplate: (template: { filename: string, getContents: () => string }) => {
    templates.set(template.filename, template.getContents)
    return { dst: join(templateDir, template.filename) }
  },
  addTypeTemplate: (template: { filename: string, getContents: () => string }) => {
    templates.set(template.filename, template.getContents)
    return { dst: `/build/${template.filename}` }
  },
  addServerHandler: (handler: typeof handlers[number]) => handlers.push(handler),
  addComponent: vi.fn(),
  addComponentsDir: vi.fn(),
  addImportsDir: vi.fn(),
  addPlugin: vi.fn(),
  addRouteMiddleware: vi.fn(),
  extendPages: vi.fn(),
  useLogger: () => logger,
  updateTemplates,
}))
const watchContent = vi.hoisted(() => vi.fn((_dir: string, _options: { recursive: boolean }, _listener: (event: string, file: string | null) => void) => ({ close: vi.fn() })))
vi.mock("node:fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:fs")>(),
  watch: watchContent,
}))
const comarkApp = vi.hoisted(() => ({ root: "" }))
vi.mock("node:module", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:module")>()
  return {
    ...original,
    createRequire: (from: string) => ({
      resolve: (id: string) => {
        if (comarkApp.root && String(from).endsWith("/src/nuxt.ts") && id.startsWith("comark-ui/")) {
          return original.createRequire(join(comarkApp.root, "app.js")).resolve(id)
        }
        if (id !== "@vite-hub/comments/package.json" && !id.startsWith("comark-ui/")) return original.createRequire(from).resolve(id)
        const file = join(dirname(from), "node_modules", id)
        if (existsSync(file)) return file
        throw new Error(`Cannot find module '${id}'`)
      },
    }),
  }
})
const { default: setup } = await import("../src/nuxt.ts")
const { extendPages } = await import("@nuxt/kit")
const moduleDependencies = (setup as unknown as { moduleDependencies: (nuxt: unknown) => Promise<Record<string, unknown>> }).moduleDependencies
const roots: string[] = []
const nuxtCallHook = vi.fn(async (_name: string) => {})

async function devFiles(nitro: { virtual?: Record<string, string | (() => string)> }, dir: string): Promise<DocsDevFiles> {
  const template = nitro.virtual?.["#docs/files"]
  if (typeof template !== "function") throw new Error("#docs/files is not generated in development")
  const file = join(dir, "docs-files.mjs")
  writeFileSync(file, template())
  return (await import(/* @vite-ignore */ file) as { default: DocsDevFiles }).default
}

function manifestTemplate(): unknown {
  const source = templates.get("docs/manifest.mjs")?.() ?? ""
  return JSON.parse(JSON.parse(source.replace(/^export default JSON\.parse\(/, "").replace(/\)\s*$/, "")))
}

afterEach(async () => {
  for (const hook of hooks.get("close") ?? []) await hook()
  vi.useRealTimers()
  watchContent.mockClear()
  nuxtCallHook.mockClear()
  updateTemplates.mockReset()
  hooks.clear()
  templates.clear()
  handlers.length = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setupDocs(docs: DocsModuleOptions, appBase = "/", dev = false, layers: Array<{ cwd?: string, config: Record<string, unknown> }> = [], iconOptions: Record<string, unknown> = {}) {
  const buildDir = mkdtempSync(join(tmpdir(), "docs-nuxt-"))
  templateDir = buildDir
  roots.push(buildDir)
  const options = {
    rootDir: resolve(import.meta.dirname, "fixtures"), buildDir, serverDir: "/missing-server",
    srcDir: "/app", appDir: "/node_modules/nuxt-nightly/dist/app", dev, build: { transpile: [] }, appConfig: {}, extensions: [".js", ".ts", ".vue"], _layers: layers,
    experimental: { defaults: { nuxtLink: { prefetchOn: { visibility: true } as Record<string, boolean> } }, nitroViteEnvironment: true },
    app: { baseURL: appBase, head: {} }, runtimeConfig: { public: {} }, alias: {} as Record<string, string>, css: [],
    imports: { dirs: [] }, watch: [] as string[], docs, ...iconOptions,
  }
  const nuxt = {
    options,
    callHook: nuxtCallHook,
    hook: (name: string, hook: Hook) => hooks.set(name, [...hooks.get(name) ?? [], hook]),
  }
  await setup(docs, nuxt as never)
  return options as typeof options & {
    runtimeConfig: { public: { docs: DocsPublicConfig } }
    agentDiscovery: { siteUrl: string, source: string | false, routes: Array<string | { path: string, raw: string }>, discovery: unknown }
  }
}

function appWithDocs(files: Record<string, string>, ownApp = false) {
  const root = mkdtempSync(join(tmpdir(), "docs-app-"))
  roots.push(root)
  for (const [file, title] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "content", file)), { recursive: true })
    writeFileSync(join(root, "content", file), `---\ntitle: ${title}\n---\n`)
  }
  mkdirSync(join(root, "app"))
  if (ownApp) writeFileSync(join(root, "app/app.vue"), "<template><NuxtLayout><NuxtPage /></NuxtLayout></template>\n")
  return { dir: join(root, "content"), srcDir: join(root, "app") }
}

async function callHook(name: string, ...args: unknown[]) {
  for (const hook of hooks.get(name) ?? []) await (hook as (...args: unknown[]) => unknown)(...args)
}

describe("docs in an existing app", () => {
  it("serves the content folder's docs/ folder at /docs, and a folder without one at the site root", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" })
    expect((await setupDocs({ dir: app.dir })).runtimeConfig.public.docs.base).toBe("/docs")
    const site = appWithDocs({ "index.md": "Home", "guide/index.md": "Guide" })
    expect((await setupDocs({ dir: site.dir })).runtimeConfig.public.docs.base).toBe("/")
    expect(JSON.parse(JSON.parse(/JSON\.parse\((".*")\)/s.exec(templates.get("docs/manifest.mjs")!())![1]!)).base).toBe("/")
    expect((await setupDocs({ dir: site.dir, base: "/docs" })).runtimeConfig.public.docs.base).toBe("/docs")
  })

  it("answers only below /docs, beside the app's own catch-all page", async () => {
    const app = appWithDocs({ "docs/index.md": "Docs", "docs/guide/index.md": "Guide" })
    await setupDocs({ dir: app.dir })
    const extend = vi.mocked(extendPages).mock.calls.at(-1)![0] as (pages: Array<{ path: string, name?: string }>) => void
    const pages = [{ path: "/" }, { path: "/:slug(.*)*" }]
    extend(pages)
    expect(pages.at(-1)).toMatchObject({ name: "docs-page", path: "/docs/:slug(.*)*" })
    const replaced = [{ path: "/docs/:slug(.*)*" }]
    extend(replaced)
    expect(replaced).toHaveLength(1)
  })

  it("answers every path when a page sits outside the docs base", async () => {
    await setupDocs({})
    const extend = vi.mocked(extendPages).mock.calls.at(-1)![0] as (pages: Array<{ path: string, name?: string }>) => void
    const pages: Array<{ path: string, name?: string }> = []
    extend(pages)
    expect(pages).toMatchObject([{ name: "docs-page", path: "/:slug(.*)*" }])
  })

  it.each([
    [{}, { header: false, rail: false, search: "host" }],
    [{ embed: { header: true, rail: true, search: "own" as const } }, { header: true, rail: true, search: "own" }],
    [{ embed: { rail: true } }, { header: false, rail: true, search: "host" }],
  ])("resolves embed options %j for an app with its own app.vue", async (embedOptions, expected) => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" }, true)
    await setupDocs({ dir: app.dir, ...embedOptions }, "/", false, [{ config: { srcDir: app.srcDir } }])
    expect(templates.get("docs/shell.mjs")?.()).toContain(`export const embed = ${JSON.stringify(expected)}\n`)
    expect(templates.get("docs/shell.d.mts")?.()).toContain("export declare const embed: { header: boolean, rail: boolean, search: \"own\" | \"host\" }\n")
  })

  it("keeps the whole shell when the docs own the app, whatever embed says", async () => {
    await setupDocs({ embed: { header: false, rail: false, search: "host" } })
    expect(templates.get("docs/shell.mjs")?.()).toContain(`export const embed = {"header":true,"rail":true,"search":"own"}\n`)
  })

  it("keeps the app's head, layouts, and home page when the app has its own app.vue", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" }, true)
    const options = await setupDocs({ dir: app.dir }, "/", false, [{ config: { srcDir: app.srcDir } }]) as Awaited<ReturnType<typeof setupDocs>> & { app: { head: Record<string, unknown> } }
    expect(options.app.head).toEqual({})
    expect(templates.get("docs/shell.mjs")?.()).toBe("export const ownsApp = false\nexport const articleLayout = \"docs-article\"\nexport const embed = {\"header\":false,\"rail\":false,\"search\":\"host\"}\n")
    expect(templates.get("docs/shell.d.mts")?.()).toContain("export declare const articleLayout: \"docs-article\"\n")
    expect(options.appConfig).toEqual({})
    expect(templates.has("docs/theme.mjs")).toBe(false)
    const css = templates.get("docs/theme.css")!()
    expect(templates.get("docs/docs.css")!()).toContain(`${options.buildDir}/docs/theme.css`)
    expect(css).toContain("html:where(.vh-docs)")
    expect(css).toContain(":root:where(.vh-docs).dark")
    expect(css).toContain(":where(.vh-docs) :focus-visible")
    expect(css).not.toContain("@theme")
    expect(css).not.toContain("--ui-primary:")
    const layouts: Record<string, { file: string }> = {}
    await callHook("app:templates", { layouts, templates: [] })
    expect(Object.keys(layouts).sort()).toEqual(["docs", "docs-article"])
    const appFile = join(app.srcDir, "app.vue")
    const resolved = { mainComponent: appFile, errorComponent: `${options.appDir}/components/nuxt-error-page.vue` }
    await callHook("app:resolve", resolved)
    expect(resolved.mainComponent).toBe(appFile)
    expect(resolved.errorComponent).toBe(`${options.appDir}/components/nuxt-error-page.vue`)
    expect(options.agentDiscovery.routes).not.toContain("/")
  })

  it("draws the site with the docs app.vue when the app has none", async () => {
    const options = await setupDocs({}) as Awaited<ReturnType<typeof setupDocs>> & { app: { head: { titleTemplate?: string, htmlAttrs?: { class?: string } } } }
    expect(options.app.head.titleTemplate).toBe("%s · Docs")
    expect(options.app.head.htmlAttrs?.class).toBe("vh-docs")
    expect(options.appConfig).toEqual({})
    expect(templates.has("docs/theme.mjs")).toBe(false)
    expect(templates.has("docs/theme.css")).toBe(false)
    expect(templates.get("docs/shell.mjs")?.()).toBe("export const ownsApp = true\nexport const articleLayout = \"default\"\nexport const embed = {\"header\":true,\"rail\":true,\"search\":\"own\"}\n")
    expect(templates.get("docs/shell.d.mts")?.()).toContain("export declare const articleLayout: \"default\"\n")
    const layouts: Record<string, { file: string }> = {}
    await callHook("app:templates", { layouts, templates: [] })
    expect(Object.keys(layouts).sort()).toEqual(["default", "docs"])
    const resolved = { mainComponent: resolve(options.appDir, "../pages/runtime/app.vue"), errorComponent: `${options.appDir}/components/nuxt-error-page.vue` }
    await callHook("app:resolve", resolved)
    expect(resolved.mainComponent).toMatch(/runtime\/app\/app\.vue$/)
    expect(resolved.errorComponent).toMatch(/runtime\/app\/error\.vue$/)
  })

  it.each([false, true])("builds docs classes without editing app styles, with mapped sources: %s", async (mapped) => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" })
    writeFileSync(join(app.dir, "docs/guide/index.md"), '---\ntitle: Guide\n---\nGuide with [vitehub:agent]\n\n<div class="h-[32rem] max-w-lg">Preview</div>\n')
    writeFileSync(join(app.srcDir, "main.css"), '@import "tailwindcss";\n')
    const options = await setupDocs(mapped ? { sources: [app.dir] } : { dir: app.dir }) as Awaited<ReturnType<typeof setupDocs>> & { css: string[], alias: Record<string, string> }
    const docsCss = templates.get("docs/docs.css")!
    expect(docsCss()).toMatch(/@import "\/.+\/tailwindcss\/index\.css";/)
    expect(docsCss()).not.toContain("default.scoped.css")
    options.alias["~"] = app.srcDir
    options.css.push("~/main.css")
    const contents = docsCss()
    expect(contents).toContain("theme/design.css")
    expect(contents).toContain("/styles/tailwind.css")
    expect(contents).not.toContain("/main.css")
    expect(contents).not.toContain(`@source "${app.dir}";`)
    expect(contents).toMatch(/@source ".*docs\/content-classes\.txt";/)
    expect(contents).toMatch(/@source ".*runtime\/app";/)
    expect(await templates.get("docs/content-classes.txt")?.()).toBe("h-[32rem]\nmax-w-lg\n")
  })

  it("keeps the docs Tailwind imports when regenerating its own stylesheet", async () => {
    const options = await setupDocs({})
    const docsCss = templates.get("docs/docs.css")!
    const file = options.css[0]!
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, docsCss())

    expect(docsCss()).toMatch(/@import "\/.+\/tailwindcss\/index\.css";/)
    expect(docsCss()).toMatch(/@import "\/.+\/kit\/dist\/styles\/tailwind\.css";/)
    expect(docsCss()).toMatch(/@layer theme, base, kit, comark, components, utilities;[\s\S]*@import "[^"]+\/tailwindcss\/index\.css";/)
    for (const [, file] of docsCss().matchAll(/@import "([^"]+(?:tailwindcss|kit\/dist)[^"]+)";/g)) expect(existsSync(file!)).toBe(true)
  })

  it("lets docs pages link to the app's own pages, which the build does not prerender", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" })
    const options = await setupDocs({ dir: app.dir })
    const publicDir = join(options.buildDir, "public")
    mkdirSync(join(publicDir, "docs/guide"), { recursive: true })
    writeFileSync(join(publicDir, "docs/guide.html"), `<a href="/">Home</a><a href="/pricing">Pricing</a>`)
    const compiled: Array<() => Promise<void>> = []
    await callHook("nitro:init", { options: { output: { publicDir } }, hooks: { hook: (_name: "compiled", callback: () => Promise<void>) => compiled.push(callback) } })
    await expect(compiled[0]!()).resolves.toBeUndefined()
    writeFileSync(join(publicDir, "docs/guide.html"), `<a href="/docs/missing">Missing</a><a href="/raw/docs/missing.md">Raw</a>`)
    await expect(compiled[0]!()).rejects.toThrow(/\/docs\/missing, which has no page or file[\s\S]*\/raw\/docs\/missing\.md/)
  })

  it("finds the same broken links through `vitehub content check` as in the built pages, at their file and line", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide", "docs/guide/install.md": "Install" })
    writeFileSync(join(app.dir, "docs/guide/index.md"), [
      "---", "title: Guide", "---", "", "Read [install](/docs/guide/install) and [pricing](/pricing).", "",
      "See [the missing page](/docs/guide/missing) and [another one](/docs/gone).", "",
    ].join("\n"))
    const options = await setupDocs({ dir: app.dir })
    vi.mocked(extendPages).mock.calls.at(-1)![0]([{ path: "/pricing" }] as never)
    const publicDir = join(options.buildDir, "public")
    mkdirSync(join(publicDir, "docs/guide"), { recursive: true })
    writeFileSync(join(publicDir, "pricing.html"), "<h1>Pricing</h1>")
    writeFileSync(join(publicDir, "docs/guide/install.html"), "<h1>Install</h1>")
    const html = `<a href="/docs/guide/install">Install</a><a href="/pricing">Pricing</a><a href="/docs/guide/missing">Missing</a><a href="/docs/gone">Gone</a>`
    writeFileSync(join(publicDir, "docs/guide.html"), html)
    const targets = (problems: readonly string[]) => problems.map(problem => problem.match(/links to (\S+?),/)?.[1]).sort()
    let built: readonly string[] = []
    try {
      checkDocsLinks({ dir: publicDir, siteUrl: "https://docs.local" })
    }
    catch (error) {
      built = (error as { problems: readonly string[] }).problems
    }
    expect(targets(built)).toEqual(["/docs/gone", "/docs/guide/missing"])

    const compiled: Array<() => Promise<void>> = []
    await callHook("nitro:init", { options: { output: { publicDir } }, hooks: { hook: (name: string, callback: () => Promise<void>) => name === "compiled" && compiled.push(callback) } })
    const error = await compiled[0]!().then(() => undefined, (failure: unknown) => failure as { code: string, problems: string[] })
    expect(error?.code).toBe("DOCS_LINKS_BROKEN")
    expect(targets(error!.problems)).toEqual(targets(built))
    expect(error!.problems).toEqual([
      expect.stringMatching(/^docs\/guide\/index\.md:7: \/docs\/guide links to \/docs\/guide\/missing, which is no page of Source "docs_0"\..*\(CONTENT_R0062\)$/),
      expect.stringMatching(/^docs\/guide\/index\.md:7: \/docs\/guide links to \/docs\/gone, which is no page/),
    ])
    writeFileSync(join(app.dir, "docs/guide/index.md"), "---\ntitle: Guide\n---\n\nRead [install](/docs/guide/install) and [pricing](/pricing).\n")
    writeFileSync(join(publicDir, "docs/guide.html"), `<a href="/docs/guide/install">Install</a><a href="/pricing">Pricing</a>`)
    compiled.length = 0
    hooks.clear()
    await setupDocs({ dir: app.dir })
    vi.mocked(extendPages).mock.calls.at(-1)![0]([{ path: "/pricing" }] as never)
    await callHook("nitro:init", { options: { output: { publicDir } }, hooks: { hook: (name: string, callback: () => Promise<void>) => name === "compiled" && compiled.push(callback) } })
    await expect(compiled[0]!()).resolves.toBeUndefined()
  })

  it("checks public URLs in unindexed Markdown and accepts other valid targets under the app base", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide", "docs/guide/hidden.md": "Hidden" })
    writeFileSync(join(app.dir, "docs/guide/hidden.md"), [
      "---", "title: Hidden", "seo.index: false", "---", "",
      "[Existing](https://docs.test/portal/docs/guide)",
      "[Asset](/portal/docs/guide/example.zip)",
      "[Runtime](/portal/docs/guide/feed.xml)",
      "[Ignored route](/portal/docs/guide/ignored)",
      "[Excluded](/portal/docs/guide/excluded)",
      "[Missing](https://docs.test/portal/docs/guide/missing)",
    ].join("\n"))
    const options = await setupDocs({ dir: app.dir, site: { url: "https://docs.test" }, seoAudit: false }, "/portal/")
    Object.assign(options, { linkChecker: { excludeLinks: ["/portal/docs/guide/excluded"] } })
    const publicDir = join(options.buildDir, "public")
    mkdirSync(join(publicDir, "docs/guide"), { recursive: true })
    writeFileSync(join(publicDir, "docs/guide/example.zip"), "asset")
    const nitro = {
      output: { publicDir },
      routeRules: { "/docs/guide/feed.xml": { prerender: false } },
      prerender: { ignore: ["/docs/guide/ignored"] },
      hooks: {} as Record<string, () => Promise<void>>,
    }
    await callHook("nitro:config", nitro)
    await callHook("nitro:init", { options: nitro, hooks: { hook() {} } })
    await expect(nitro.hooks["prerender:done"]!()).rejects.toMatchObject({
      code: "DOCS_LINKS_BROKEN",
      problems: [expect.stringContaining("docs/guide/hidden.md:11: /portal/docs/guide/hidden links to /portal/docs/guide/missing")],
    })
  })

  it("prerenders the docs pages of an app without crawling the app's own pages", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" })
    await setupDocs({ dir: app.dir })
    const nitro: { prerender?: { crawlLinks?: boolean, routes?: string[] } } = {}
    await callHook("nitro:config", nitro)
    expect(nitro.prerender).toMatchObject({ crawlLinks: false, routes: expect.arrayContaining(["/docs/guide", "/api/_docs/page/docs/guide.json"]) })
    hooks.clear()
    await setupDocs({})
    const site: typeof nitro = {}
    await callHook("nitro:config", site)
    expect(site.prerender?.crawlLinks).toBe(true)
  })
})

describe("docs Nuxt setup", () => {
  it.each(["/", "/portal/"])("accepts validated redirect links in the compiled output under %s", async (appBase) => {
    const options = await setupDocs({}, appBase)
    Object.assign(options, { linkChecker: { excludeLinks: ["/badge.svg"] } })
    const publicDir = join(options.buildDir, "public")
    mkdirSync(publicDir)
    writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}docs/old">Old</a><a href="${appBase}mcp">MCP</a><img src="/badge.svg">`)
    const compiled: Array<() => Promise<void>> = []
    const nitro = {
      options: {
        routeRules: { "/docs/old": { redirect: "/docs/start" } },
        output: { publicDir },
      },
      hooks: { hook: (name: string, callback: () => Promise<void>) => name === "compiled" && compiled.push(callback) },
    }
    for (const hook of hooks.get("nitro:init") ?? []) await hook(nitro as never)
    expect(compiled).toHaveLength(1)
    await expect(compiled[0]!()).resolves.toBeUndefined()
    writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}docs/missing">Missing</a>`)
    await expect(compiled[0]!()).rejects.toThrow(/no page or file/)
  })

  it("writes the comark-ui stylesheet again after a build empties the build directory", async () => {
    const options = await setupDocs({})
    const stylesDir = join(options.buildDir, "docs/styles")
    const files = readdirSync(stylesDir).sort()
    expect(files).toContainEqual(expect.stringMatching(/^comark-[0-9a-f]{10}\.css$/))
    expect(files).toContainEqual(expect.stringMatching(/^kit-[0-9a-f]{10}\.css$/))
    rmSync(join(options.buildDir, "docs"), { recursive: true, force: true })
    for (const hook of hooks.get("build:before") ?? []) await hook()
    expect(readdirSync(stylesDir).sort()).toEqual(files)
  })

  it.each([
    { name: "server provider", options: { appConfig: { icon: { provider: "server" } } }, bundleContent: false },
    { name: "bundle-only provider", options: { appConfig: { icon: { provider: "none" } } }, bundleContent: true },
    { name: "bundle-only client", options: { appConfig: { icon: { provider: { server: "server", client: "none" } } } }, bundleContent: true },
    { name: "static Nitro output with a server provider", options: { nitro: { static: true }, appConfig: { icon: { provider: "server" } } }, bundleContent: true },
  ])("bundles the right icons for $name", async ({ options, bundleContent }) => {
    const app = appWithDocs({ "docs/guide/index.md": "Guide" })
    writeFileSync(join(app.dir, "docs/guide/.navigation.yml"), "title: Guide\nicon: i-lucide-compass\n")
    writeFileSync(join(app.dir, "docs/guide/index.md"), [
      "---", "title: Guide", "icon: i-lucide-flame", "---", "",
      ":::product-feature-item{title=\"Locks\" icon=\"i-lucide-lock\"}", ":::", "",
      "Runs on :icon{name=\"i-simple-icons-nodedotjs\"} Node, not on multi-step-ui or i-.", "",
    ].join("\n"))
    await setupDocs({ dir: app.dir }, "/", false, [], options)
    const icons = new Set<string>()
    await callHook("icon:clientBundleIcons", icons)
    expect(icons).toContain("lucide:search")
    expect(icons).toContain("lucide:compass")
    for (const icon of ["lucide:flame", "lucide:lock", "simple-icons:nodedotjs"]) {
      expect(icons.has(icon), icon).toBe(bundleContent)
    }
  })

  it("prefetches a link when the reader points at it or focuses it, not when it scrolls into view", async () => {
    const options = await setupDocs({})
    expect(options.experimental.defaults.nuxtLink.prefetchOn).toEqual({ visibility: false, interaction: true })
  })

  it("prefetches no lazy chunk, such as the editor, a comark block, or a panel", async () => {
    await setupDocs({})
    const chunks: Record<string, { file: string, prefetch?: boolean }> = {
      "node_modules/@ui-sdk/vue/editor/index.js": { file: "editor.js" },
      "node_modules/comark-charts/dist/vue.mjs": { file: "charts.js" },
      ".nuxt/docs/panels/0.mjs": { file: "panel.js" },
    }
    await callHook("build:manifest", chunks)
    expect(Object.values(chunks).map(chunk => chunk.prefetch)).toEqual([false, false, false])
  })

  it("keeps the app's own choice of when links prefetch", async () => {
    const prefetchOn = { visibility: true }
    const options = await setupDocs({}, "/", false, [{ config: { srcDir: "/app", experimental: { defaults: { nuxtLink: { prefetchOn } } } } }])
    expect(options.experimental.defaults.nuxtLink.prefetchOn).toEqual(prefetchOn)
  })

  it("links the comark-ui and kit stylesheets at runtime, below the base of the running server", async () => {
    const options = await setupDocs({})
    const files = readdirSync(join(options.buildDir, "docs/styles"))
    const file = files.find(name => name.startsWith("comark-"))!
    const kitFile = files.find(name => name.startsWith("kit-"))!
    expect(templates.get("docs/comark-css.mjs")?.()).toBe(`export default ${JSON.stringify(file)}\nexport const names = []\nexport const base = null\nexport const extra = null\n`)
    expect(templates.get("docs/kit-css.mjs")?.()).toBe(`export default ${JSON.stringify(kitFile)}\n`)
    expect(JSON.stringify(options.app.head)).not.toContain("/_docs/")
  })

  it("links comark-ui's style.css with the layer order first, marked for each package but comark-time", async () => {
    const root = mkdtempSync(join(tmpdir(), "docs-comark-"))
    roots.push(root)
    mkdirSync(join(root, "node_modules/comark-ui/dist"), { recursive: true })
    writeFileSync(join(root, "node_modules/comark-ui/package.json"), JSON.stringify({
      name: "comark-ui",
      dependencies: { "comark-zoom": "*", "comark-time": "*", "comark-include": "*", "shiki": "*" },
      exports: { "./package.json": "./package.json", "./style.css": "./dist/style.css" },
    }))
    writeFileSync(join(root, "node_modules/comark-ui/dist/style.css"), ".cz{}\n.ctm{}\n.cmm{}")
    comarkApp.root = root
    onTestFinished(() => { comarkApp.root = "" })
    const options = await setupDocs({})
    const file = readdirSync(join(options.buildDir, "docs/styles")).find(name => name.startsWith("comark-"))!
    expect(readFileSync(join(options.buildDir, "docs/styles", file), "utf8")).toBe("@layer theme, base, kit, comark, components, utilities;\n.cz{}\n.ctm{}\n.cmm{}")
    expect(templates.get("docs/comark-css.mjs")?.()).toBe(`export default ${JSON.stringify(file)}\nexport const names = ["zoom","include","mermaid","issues"]\nexport const base = null\nexport const extra = null\n`)
  })

  it("credits ViteHub Docs unless builtWith is false", async () => {
    expect((await setupDocs({})).runtimeConfig.public.docs.builtWith).toBe(true)
    expect((await setupDocs({ builtWith: false })).runtimeConfig.public.docs.builtWith).toBe(false)
  })

  it("gives app pages a Markdown copy unless markdownPages is false", async () => {
    const markdown = (handler: { route?: string, handler?: string }) => handler.handler?.endsWith("runtime/server/markdown.js")
    expect((await setupDocs({})).runtimeConfig.public.docs.markdownPages).toBe(true)
    expect(handlers.filter(markdown)).toEqual([expect.objectContaining({ middleware: true })])
    handlers.length = 0
    expect((await setupDocs({ markdownPages: false })).runtimeConfig.public.docs.markdownPages).toBe(false)
    expect(handlers.filter(markdown)).toEqual([])
  })

  it("reports a link to the MCP endpoint when the site turns MCP off", async () => {
    const options = await setupDocs({ mcp: false })
    const publicDir = join(options.buildDir, "public")
    mkdirSync(publicDir)
    writeFileSync(join(publicDir, "index.html"), `<a href="/mcp">MCP</a>`)
    const compiled: Array<() => Promise<void>> = []
    const nitro = { options: { routeRules: {}, output: { publicDir } }, hooks: { hook: (_name: "compiled", callback: () => Promise<void>) => compiled.push(callback) } }
    for (const hook of hooks.get("nitro:init") ?? []) await hook(nitro as never)
    await expect(compiled[0]!()).rejects.toThrow(/\/mcp, which has no page or file/)
  })

  it("skips HTTP checks for MCP app install links but not web links", async () => {
    const options = await setupDocs({})
    const exclusions: Array<string | RegExp> = Reflect.get(options, "linkChecker").excludeLinks
    const excluded = (link: string) => exclusions.some(filter => typeof filter === "string" ? filter === link : filter.test(link))
    const { cursor, vscode } = docsMcpInstallLinks({ name: "fixture", url: "https://docs.example.com/mcp" })
    expect(excluded(cursor)).toBe(true)
    expect(excluded(vscode)).toBe(true)
    expect(excluded("https://docs.example.com/mcp/install")).toBe(false)
  })

  it("tells the link checker module that indexed pages exist, but still checks them in the compiled output", async () => {
    const options = await setupDocs({})
    const { excludeLinks } = Reflect.get(options, "linkChecker") as { excludeLinks: Array<string | RegExp> }
    const excluded = (path: string) => excludeLinks.some(rule => typeof rule === "string" ? rule === path : rule.test(path))
    expect(excluded("/docs/kv/configure")).toBe(true)
    expect(excluded("/docs/kv/configure#missing")).toBe(true)
    expect(excluded("/docs/kv/configure?tab=node#missing")).toBe(true)
    expect(excluded("/docs/kv/configure-extra#missing")).toBe(false)
    const publicDir = join(options.buildDir, "public")
    mkdirSync(publicDir)
    writeFileSync(join(publicDir, "index.html"), `<a href="/docs/kv/configure#missing">Configure</a>`)
    const compiled: Array<() => Promise<void>> = []
    const nitro = { options: { routeRules: {}, output: { publicDir } }, hooks: { hook: (_name: "compiled", callback: () => Promise<void>) => compiled.push(callback) } }
    for (const hook of hooks.get("nitro:init") ?? []) await hook(nitro as never)
    await expect(compiled[0]!()).rejects.toThrow(/\/docs\/kv\/configure, which has no page or file/)
    mkdirSync(join(publicDir, "docs/kv"), { recursive: true })
    writeFileSync(join(publicDir, "docs/kv/configure.html"), `<h2 id="present">Present</h2>`)
    await expect(compiled[0]!()).rejects.toThrow(/has no element with id "missing"/)
  })

  it.each(["/", "/portal/"])("combines Docs and app link exclusions in the compiled output under %s", async (appBase) => {
    const options = await setupDocs({ linkChecker: { excludeLinks: [`${appBase}blog/**`, new RegExp(`^${appBase}media/`)] } }, appBase)
    Object.assign(options, { linkChecker: { excludeLinks: [`${appBase}badge.svg`] } })
    const publicDir = join(options.buildDir, "public")
    mkdirSync(publicDir)
    writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}blog/post">Post</a><img src="${appBase}media/icon.svg"><img src="${appBase}badge.svg">`)
    const compiled: Array<() => Promise<void>> = []
    const nitro = { options: { output: { publicDir } }, hooks: { hook: (_name: "compiled", callback: () => Promise<void>) => compiled.push(callback) } }
    for (const hook of hooks.get("nitro:init") ?? []) await hook(nitro as never)
    await expect(compiled[0]!()).resolves.toBeUndefined()
    writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}missing">Missing</a>`)
    await expect(compiled[0]!()).rejects.toThrow(/no page or file/)
  })

  it.each(["/", "/portal/"])("accepts server-rendered and Console links using Nitro's prerender policy under %s", async (appBase) => {
    const options = await setupDocs({}, appBase)
    const publicDir = join(options.buildDir, "public")
    mkdirSync(publicDir)
    const paths = ["blog", "blog/post", "changelog", "media/illustrations/edit-this-site-dark.svg", "feed.xml", "api/time", "dynamic/page", "_vitehub", "_vitehub/sign-in", "_vitehub/content", "_vitehub/comments"]
    writeFileSync(join(publicDir, "index.html"), paths.map(path => `<a href="${appBase}${path}#intro">${path}</a>`).join(""))
    const compiled: Array<() => Promise<void>> = []
    const nitro = {
      options: {
        output: { publicDir },
        routeRules: { "/blog/**": { prerender: false, swr: 60 }, "/blog/static": { prerender: true }, "/dynamic/:slug": { prerender: false } },
        prerender: { ignore: ["/changelog", "/media/**", /^\/feed\./g, (path: string) => path === "/api/time", "/_vitehub", `${appBase}_vitehub`] },
      },
      hooks: { hook: (name: string, callback: () => Promise<void>) => name === "compiled" && compiled.push(callback) },
    }
    for (const hook of hooks.get("nitro:init") ?? []) await hook(nitro as never)
    await expect(compiled[0]!()).resolves.toBeUndefined()
    for (const path of ["blog/static", "blogger", "missing"]) {
      writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}${path}">Missing</a>`)
      await expect(compiled[0]!()).rejects.toThrow(`links to ${appBase}${path}, which has no page or file`)
    }
    writeFileSync(join(publicDir, "changelog.html"), '<h2 id="intro">Changes</h2>')
    writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}changelog#missing">Missing fragment</a>`)
    await expect(compiled[0]!()).rejects.toThrow('no element with id "missing"')
    nitro.options.prerender.ignore = []
    writeFileSync(join(publicDir, "index.html"), `<a href="${appBase}_vitehub">Console</a>`)
    await expect(compiled[0]!()).rejects.toThrow(/_vitehub, which has no page or file/)
  })

  it("warns but keeps standalone Source pages when none are under the default base", async () => {
    const app = appWithDocs({ "privacy.md": "Privacy" })
    logger.warn.mockClear()
    const options = await setupDocs({ sources: [{ source: app.dir, mount: "/legal" }] })
    expect(options.runtimeConfig.public.docs.base).toBe("/docs")
    expect(manifestTemplate()).toMatchObject({ sections: [], pages: [{ path: "/legal/privacy" }] })
    const nitro = { prerender: { routes: [] as string[] } }
    await callHook("nitro:config", nitro)
    expect(nitro.prerender.routes).toContain("/legal/privacy")
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/DOCS_BASE_EMPTY[\s\S]*\/legal\/privacy[\s\S]*base: '\/'/))
  })

  it.each([
    { base: "/docs", mount: "/legal" },
    { base: "/", mount: "/legal" },
    { base: undefined, mount: "/docs" },
  ])("does not warn for sources at $mount with base $base", async ({ base, mount }) => {
    const app = appWithDocs({ "privacy.md": "Privacy" })
    logger.warn.mockClear()
    const options = await setupDocs({ base, sources: [{ source: app.dir, mount }] })
    expect(options.runtimeConfig.public.docs.base).toBe(base ?? "/docs")
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining("DOCS_BASE_EMPTY"))
  })

  it("reads source files in development through Vite, writes raw copies from the right directory and loads configured components", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-sources-"));
    roots.push(dir);
    for (const name of ["a", "b"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "index.md"), `---\ntitle: ${name}\n---\nSource ${name}`);
    }
    const options = await setupDocs(
      {
        base: "/",
        sources: [
          { source: join(dir, "a"), mount: "/a" },
          { source: join(dir, "b"), mount: "/b" },
        ],
        components: "./markdown-components.ts",
      },
      "/",
      true,
    );
    const nitro: { serverAssets?: unknown[], virtual?: Record<string, string | (() => string)> } = {};
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never);
    expect(nitro.serverAssets ?? []).toEqual([]);
    mkdirSync(join(options.buildDir, "docs/agent/docs_1"), { recursive: true });
    writeFileSync(join(options.buildDir, "docs/agent/docs_1/index.md"), "Agent copy b");
    const files = await devFiles(nitro, dir);
    expect(await files.read("docs-0", "index.md")).toBe("---\ntitle: a\n---\nSource a");
    expect(await files.read("docs-1", "index.md")).toBe("---\ntitle: b\n---\nSource b");
    expect(await files.read("docs-agent", "docs_1/index.md")).toBe("Agent copy b");
    for (const [store, file] of [["docs-0", "missing.md"], ["docs-agent", "constructor"], ["__proto__", "index.md"], ["docs-0", "../b/index.md"]]) {
      expect(await files.read(store!, file!)).toBeNull();
    }
    expect(templates.get("docs/custom-components.mjs")?.()).toContain("markdown-components.ts");
    expect(watchContent.mock.calls.map((call) => call[0])).toEqual([
      join(dir, "a"),
      join(dir, "b"),
    ]);
  });

  it("reads pages from disk in development when Nitro builds the server without Vite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-nitro-bundler-"));
    roots.push(dir);
    mkdirSync(join(dir, "guide"));
    writeFileSync(join(dir, "guide/install.md"), "---\ntitle: Install\n---\nRun pnpm add lumen.");
    const options = await setupDocs({ base: "/", sources: [{ source: dir, mount: "/docs" }] }, "/", true);
    options.experimental.nitroViteEnvironment = false;
    const nitro: { virtual?: Record<string, string | (() => string)> } = {};
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never);
    const template = nitro.virtual?.["#docs/files"];
    if (typeof template !== "function") throw new Error("#docs/files is not generated in development");
    const file = join(dir, "docs-files.mjs");
    writeFileSync(file, template());
    const script = join(dir, "verify.mjs")
    writeFileSync(script, `
      import assert from "node:assert/strict";
      import { writeFile } from "node:fs/promises";
      import files from "./docs-files.mjs";
      assert.equal(files.has("docs-0", "guide/install.md"), true);
      assert.equal(await files.read("docs-0", "guide/install.md"), "---\\ntitle: Install\\n---\\nRun pnpm add lumen.");
      assert.equal(await files.read("docs-0", "missing.md"), null);
      await writeFile(new URL("./guide/install.md", import.meta.url), "---\\ntitle: Install\\n---\\nRun pnpm add lumen@2.");
      assert.equal(await files.read("docs-0", "guide/install.md"), "---\\ntitle: Install\\n---\\nRun pnpm add lumen@2.");
    `)
    await promisify(execFile)(process.execPath, [script])
    expect(readFileSync(join(dir, "guide/install.md"), "utf8")).toContain("lumen@2")
  });

  it("serves packed Markdown in standalone Workerd and restarts on a content edit", async () => {
    const app = appWithDocs({ "docs/index.md": "Home" })
    const page = join(app.dir, "docs/index.md")
    writeFileSync(page, "---\ntitle: Home\n---\n# Home")
    const options = await setupDocs({ dir: app.dir }, "/", true)
    options.experimental.nitroViteEnvironment = false
    const config: { virtual?: Record<string, () => string> } = {}
    await callHook("nitro:config", config)
    await callHook("nitro:init", { options: { ...config, devServer: { runner: "miniflare" } } })
    const fixture = mkdtempSync(join(tmpdir(), "docs-workerd-"))
    roots.push(fixture)
    writeFileSync(join(fixture, "files.mjs"), config.virtual!["#docs/files"]!())
    const runtime = readFileSync(new URL("../src/runtime/files.ts", import.meta.url), "utf8")
    writeFileSync(join(fixture, "runtime.mjs"), stripTypeScriptTypes(runtime.replace("#docs/files", "./files.mjs")))
    writeFileSync(join(fixture, "test.mjs"), `
      import { readDocsFile } from "./runtime.mjs";
      export default { async test() {
        if (!(await readDocsFile("docs", "docs/index.md"))?.includes("# Home")) throw new Error("Missing page");
        if (await readDocsFile("docs", "missing.md") !== null) throw new Error("Unexpected page");
      } };
    `)
    const configPath = join(fixture, "config.capnp")
    writeFileSync(configPath, `
      using Workerd = import "/workerd/workerd.capnp";
      const config :Workerd.Config = (services = [(name = "docs", worker = (
        compatibilityDate = "2026-07-30",
        compatibilityFlags = ["nodejs_compat"],
        modules = [(name = "test.mjs", esModule = embed "test.mjs"),
                   (name = "runtime.mjs", esModule = embed "runtime.mjs"),
                   (name = "files.mjs", esModule = embed "files.mjs")]
      ))]);
    `)
    const { createRequire: createNodeRequire } = await vi.importActual<typeof import("node:module")>("node:module")
    const require = createNodeRequire(import.meta.url)
    const { default: workerd } = require("workerd") as { default: string }
    await promisify(execFile)(workerd, ["test", configPath])

    vi.useFakeTimers()
    writeFileSync(page, "---\ntitle: Home\n---\n# Updated")
    watchContent.mock.calls[0]![2]!("change", "docs/index.md")
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(nuxtCallHook).toHaveBeenCalledWith("restart"))
  })

  it.each([true, false])("copies and serves the pages of a github() Source (dev: %s)", async (dev) => {
    const fake = createFakeGitHub({ owner: "acme", repo: "docs" });
    vi.stubGlobal("fetch", vi.fn(fake.fetch));
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", "token");
    vi.stubEnv("FORGES_GITHUB_TOKEN", "");
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    fake.commit("main", {
      "docs/guide/start.md": "---\ntitle: Start\n---\nFrom a Source",
      "docs/draft.md": "---\ntitle: Draft\n---\n",
    });
    const options = await setupDocs(
      {
        base: "/",
        sources: [{ source: github({ repo: "acme/docs", root: "docs", include: "**/*.md" }), mount: "/remote", exclude: ["draft.md"] }],
        rawMarkdown: markdown => `${markdown}\nRewritten.`,
      },
      "/",
      dev,
    );
    const copied = join(options.buildDir, "docs/sources/docs-0");
    expect(readFileSync(join(copied, "guide/start.md"), "utf8")).toBe("---\ntitle: Start\n---\nFrom a Source");
    expect(existsSync(join(copied, "draft.md"))).toBe(false);
    const nitro: { serverAssets?: unknown[], virtual?: Record<string, string | (() => string)> } = {};
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never);
    expect(nitro.serverAssets ?? []).toEqual([]);
    rmSync(join(options.buildDir, "docs"), { recursive: true, force: true });
    for (const hook of hooks.get("build:before") ?? []) await hook();
    expect(readFileSync(join(copied, "guide/start.md"), "utf8")).toContain("From a Source");
    expect(readFileSync(join(options.buildDir, "docs/agent/docs_0/guide/start.md"), "utf8")).toContain("Rewritten.");
    if (!dev) {
      const template = nitro.virtual?.["#docs/files"];
      if (typeof template !== "function") throw new Error("#docs/files is not generated");
      const { default: files } = await import(`data:text/javascript,${encodeURIComponent(template())}`) as { default: DocsPackedFiles };
      expect(files.index["docs-0"]?.["guide/start.md"]).toBeDefined();
      expect(files.index["docs-0"]?.["draft.md"]).toBeUndefined();
      expect(files.index["docs-agent"]?.["docs_0/guide/start.md"]).toBeDefined();
    }
    else {
      const files = await devFiles(nitro, options.buildDir);
      expect(files.has("docs-0", "guide/start.md")).toBe(true);
      expect(files.has("docs-0", "draft.md")).toBe(false);
      expect(await files.read("docs-0", "guide/start.md")).toBe("---\ntitle: Start\n---\nFrom a Source");
      expect(await files.read("docs-0", "draft.md")).toBeNull();
      expect(await files.read("docs-agent", "docs_0/guide/start.md")).toContain("Rewritten.");
    }
    expect(existsSync(join(options.buildDir, "docs/raw"))).toBe(false);
    expect(watchContent).not.toHaveBeenCalled();
  });

  it("reads a page that a files() Source generates while Nuxt generates the templates of a build", async () => {
    const seen: string[] = [];
    const options = await setupDocs({
      base: "/",
      sources: [{ source: files({ "catalog.md": () => "---\ntitle: All skills\n---\nEvery skill" }), mount: "/skills" }],
      rawMarkdown: (markdown) => {
        seen.push(markdown);
        return markdown;
      },
    });
    expect(findDocsPage(manifestTemplate() as never, "/skills/catalog")?.page).toMatchObject({ title: "All skills" });
    rmSync(join(options.buildDir, "docs"), { recursive: true, force: true });
    for (const hook of hooks.get("build:before") ?? []) await hook();
    expect(seen).toEqual(["---\ntitle: All skills\n---\nEvery skill"]);
  });

  it("packs the pages and rewritten agent copies of a build into one module instead of a server asset per file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-packed-"));
    roots.push(dir);
    for (const name of ["a", "b"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "index.md"), `---\ntitle: ${name}\n---\nSource ${name}`);
    }
    await setupDocs({ base: "/", sources: [{ source: join(dir, "a"), mount: "/a" }, { source: join(dir, "b"), mount: "/b" }], rawMarkdown: markdown => `${markdown}\nRewritten.` });
    const nitro: { serverAssets?: Array<{ baseName: string }>, virtual?: Record<string, string | (() => string)> } = {};
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never);
    expect(nitro.serverAssets?.filter(asset => asset.baseName.startsWith("docs")) ?? []).toEqual([]);
    for (const hook of hooks.get("build:before") ?? []) await hook();
    const template = nitro.virtual?.["#docs/files"];
    if (typeof template !== "function") throw new Error("#docs/files is not generated at build time");
    const { default: files } = await import(`data:text/javascript,${encodeURIComponent(template())}`) as { default: DocsPackedFiles };
    vi.doMock("#docs/files", () => ({ default: files }));
    vi.doMock("nitro/kv", () => ({ useKV: () => { throw new Error("A build must not read server assets") } }));
    vi.resetModules();
    const { readDocsFile } = await import("../src/runtime/files.ts");
    expect(await readDocsFile("docs-0", "index.md")).toBe("---\ntitle: a\n---\nSource a");
    expect(await readDocsFile("docs-1", "index.md")).toBe("---\ntitle: b\n---\nSource b");
    expect(await readDocsFile("docs-agent", "docs_1/index.md")).toContain("Source b");
    for (const [store, file] of [["docs-0", "missing.md"], ["docs-agent", "constructor"], ["__proto__", "index.md"], ["docs-agent", "../a/index.md"]]) {
      expect(await readDocsFile(store!, file!)).toBeNull();
    }
    expect(files.index["docs-0"]!["index.md"]![1]).toBe(files.index["docs-agent"]!["docs_0/index.md"]![0]);
    vi.doUnmock("#docs/files");
    vi.doUnmock("nitro/kv");
  });

  it.each(["docs", "/docs/", "/docs"])("shares the normalized base %s with the manifest and discovery", async (base) => {
    const options = await setupDocs({ base, mcp: false })
    expect(options.runtimeConfig.public.docs.base).toBe("/docs")
    expect(templates.get("docs/manifest.mjs")?.()).toMatch(/^export default JSON\.parse\(/)
    expect(templates.get("docs/manifest.d.ts")?.()).toContain("declare const manifest: DocsManifest\n")
    expect(templates.get("types/vite-hub-docs.d.ts")?.()).toContain("interface PublicRuntimeConfig { docs: DocsPublicConfig }")
    expect(manifestTemplate()).toMatchObject({ base: "/docs" })
    expect(options.agentDiscovery.routes).toContain("/docs/**")
  })

  it("replaces Nuxt's own welcome and error pages, and keeps the app's", async () => {
    await setupDocs({})
    const resolveApp = hooks.get("app:resolve")![0] as (app: { mainComponent: string, errorComponent: string }) => void
    const defaults = { mainComponent: "/node_modules/nuxt-nightly/dist/app/components/welcome.vue", errorComponent: "/node_modules/nuxt-nightly/dist/app/components/nuxt-error-page.vue" }
    resolveApp(defaults)
    expect(defaults.mainComponent).toMatch(/runtime\/app\/app\.vue$/)
    expect(defaults.errorComponent).toMatch(/runtime\/app\/error\.vue$/)
    const template = { mainComponent: "/node_modules/host/templates/dashboard/app.vue", errorComponent: "/app/error.vue" }
    resolveApp(template)
    expect(template.mainComponent).toBe("/node_modules/host/templates/dashboard/app.vue")
    expect(template.errorComponent).toBe("/app/error.vue")
    const own = { mainComponent: "/app/app.vue", errorComponent: "/app/error.vue" }
    resolveApp(own)
    expect(own).toEqual({ mainComponent: "/app/app.vue", errorComponent: "/app/error.vue" })
  })

  it("starts development before the content directory exists", async () => {
    await expect(setupDocs({ dir: "not-created-yet" }, "/", true)).resolves.toBeDefined()
  })

  it("observes the first pages when a missing content directory is created", async () => {
    vi.useFakeTimers()
    const root = mkdtempSync(join(tmpdir(), "docs-new-content-"))
    roots.push(root)
    const content = join(root, "nested/content")
    await setupDocs({ dir: content, base: "/docs" }, "/", true)
    await callHook("vite:serverCreated", devServer().server)
    expect(watchContent).toHaveBeenCalledWith(root, { recursive: true }, expect.any(Function))
    mkdirSync(join(content, "docs"), { recursive: true })
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: First page\n---\n# First page")
    const changed = watchContent.mock.calls.at(-1)![2]!
    changed("rename", "nested")
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(templates.get("docs/manifest.mjs")?.()).toContain("First page"))
    expect(nuxtCallHook).not.toHaveBeenCalledWith("restart")
  })

  it.each([false, true])(
    "serializes raw transformations across edits, multiple sources: %s",
    async (multiple) => {
      vi.useFakeTimers();
      const content = mkdtempSync(join(tmpdir(), "docs-edits-"));
      roots.push(content);
      mkdirSync(join(content, "docs"));
      const page = join(content, "docs/index.md");
      writeFileSync(page, "---\ntitle: Page\n---\n# Original");
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const transform = vi.fn(async (source: string) => {
        if (source.includes("Older")) await blocked;
        return `${source}\nFor agents.`;
      });
      const second = join(content, "other");
      mkdirSync(second);
      writeFileSync(join(second, "index.md"), "---\ntitle: Other\n---\n# Original");
      const options = await setupDocs(
        {
          dir: content,
          ...(multiple
            ? {
                sources: [
                  { source: join(content, "docs"), mount: "/docs" },
                  { source: second, mount: "/other" },
                ],
              }
            : {}),
          rawMarkdown: transform,
        },
        "/",
        true,
      );
      const changed = watchContent.mock.calls[0]![2]!;
      const changedSecond = multiple ? watchContent.mock.calls[1]![2]! : changed;
      writeFileSync(page, "---\ntitle: Page\n---\n# Older");
      changed("change", multiple ? "index.md" : "docs/index.md");
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(transform).toHaveBeenCalledTimes(1));
      writeFileSync(multiple ? join(second, "index.md") : page, "---\ntitle: Page\n---\n# Newer");
      changedSecond("change", multiple ? "index.md" : "docs/index.md");
      await vi.advanceTimersByTimeAsync(100);
      const concurrent = transform.mock.calls.length;
      release();
      expect(concurrent).toBe(1);
      await vi.waitFor(() => expect(
        readFileSync(
          join(options.buildDir, multiple ? "docs/agent/docs_1/index.md" : "docs/agent/docs_0/docs/index.md"),
          "utf8",
        ),
      ).toContain("Newer"));
    },
  );

  function devServer(nitro = true) {
    const files = { id: "#docs/files" }
    const byFile = new Map<string, object>()
    const moduleOf = (file: string) => byFile.get(file) ?? byFile.set(file, { file }).get(file)!
    const server = {
      watcher: { emit: vi.fn() },
      environments: nitro
        ? { nitro: { moduleGraph: { getModuleById: vi.fn((id: string) => id === files.id ? files : undefined), getModulesByFile: (file: string) => new Set([moduleOf(file)]), invalidateModule: vi.fn() } } }
        : {},
    }
    return { server, files, moduleOf }
  }

  it("shows a new page in development without a restart", async () => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-new-page-"))
    roots.push(content)
    mkdirSync(join(content, "docs"))
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: Home\n---\n# Home")
    const options = await setupDocs({ dir: content }, "/", true)
    const { server, files } = devServer()
    await callHook("vite:serverCreated", server)
    writeFileSync(join(content, "docs/new.md"), "---\ntitle: New page\n---\n# New page")
    watchContent.mock.calls[0]![2]!("rename", "docs/new.md")
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(server.watcher.emit).toHaveBeenCalledWith("change", join(options.buildDir, "docs/manifest.mjs")))
    expect(nuxtCallHook).not.toHaveBeenCalledWith("restart")
    expect(findDocsPage(manifestTemplate() as never, "/docs/new")?.page.title).toBe("New page")
    const filter = updateTemplates.mock.calls[0]![0].filter
    expect(["docs/manifest.mjs", "docs/app-manifest.mjs", "docs/examples.mjs"].filter(filename => filter({ filename }))).toEqual(["docs/manifest.mjs", "docs/app-manifest.mjs"])
    expect(server.environments.nitro!.moduleGraph.invalidateModule).toHaveBeenCalledWith(files)
  })

  it("makes Nuxt's own run for an added page wait for the new manifest", async () => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-wait-"))
    roots.push(content)
    mkdirSync(join(content, "docs"))
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: Home\n---\n# Home")
    await setupDocs({ dir: content }, "/", true)
    await callHook("vite:serverCreated", devServer().server)
    writeFileSync(join(content, "docs/new.md"), "---\ntitle: New page\n---\n# New page")
    await callHook("builder:watch", "add", relative("/app", join(content, "docs/new.md")))
    const generated = templates.get("docs/manifest.mjs")!() as unknown
    expect(generated).toBeInstanceOf(Promise)
    await vi.advanceTimersByTimeAsync(100)
    expect(await generated).toContain("New page")
  })

  it("updates both manifests when a second save arrives before Nuxt evaluates the templates", async () => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-overlapping-saves-"))
    roots.push(content)
    mkdirSync(join(content, "docs/guide"), { recursive: true })
    writeFileSync(join(content, "docs/guide/index.md"), "---\ntitle: Guide\n---\n# Guide")
    await setupDocs({ dir: content }, "/", true)
    await callHook("vite:serverCreated", devServer().server)
    const save = (title: string) => {
      writeFileSync(join(content, "docs/guide/.navigation.yml"), `title: ${title}\n`)
      watchContent.mock.calls[0]![2]!("change", "docs/guide/.navigation.yml")
    }
    const resume = Promise.withResolvers<void>()
    const stop = Promise.withResolvers<undefined>()
    let generated: string[] | undefined
    const manifests = ["docs/manifest.mjs", "docs/app-manifest.mjs"]
    updateTemplates.mockImplementationOnce(async () => {
      await resume.promise
      generated = await Promise.race([
        Promise.all(manifests.map(filename => templates.get(filename)!())),
        stop.promise,
      ])
    })
    try {
      save("First save")
      await vi.advanceTimersByTimeAsync(100)
      await vi.waitFor(() => expect(updateTemplates).toHaveBeenCalledTimes(1))
      save("Second save")
      resume.resolve()
      await vi.advanceTimersByTimeAsync(100)
      await vi.waitFor(() => {
        expect(generated).toEqual(manifests.map(() => expect.stringContaining("Second save")))
        expect(updateTemplates).toHaveBeenCalledTimes(2)
      })
    }
    finally {
      resume.resolve()
      stop.resolve(undefined)
    }
  })

  it.each(["add", "remove"])("restarts when a directory %s changes the inferred docs base", async (event) => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-inferred-base-"))
    roots.push(content)
    writeFileSync(join(content, "about.md"), "---\ntitle: About\n---\n# About")
    const docs = join(content, "docs")
    if (event === "remove") mkdirSync(docs)
    const options = await setupDocs({ dir: content }, "/", true)
    expect(options.runtimeConfig.public.docs.base).toBe(event === "add" ? "/" : "/docs")
    await callHook("vite:serverCreated", devServer().server)
    if (event === "add") {
      mkdirSync(join(docs, "guide"), { recursive: true })
      writeFileSync(join(docs, "guide/index.md"), "---\ntitle: Guide\n---\n# Guide")
    }
    else rmSync(docs, { recursive: true })
    watchContent.mock.calls[0]![2]!("rename", "docs")
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(nuxtCallHook).toHaveBeenCalledWith("restart"))
    expect(updateTemplates).not.toHaveBeenCalled()
  })

  it.each([
    ["Nitro does not run in Vite", false, "docs/new.md"],
    ["a page moves the docs mount", true, "about.md"],
  ])("restarts development when %s", async (_case, nitro, file) => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-restart-"))
    roots.push(content)
    mkdirSync(join(content, "docs"))
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: Home\n---\n# Home")
    await setupDocs({ dir: content }, "/", true)
    await callHook("vite:serverCreated", devServer(nitro).server)
    writeFileSync(join(content, file), "---\ntitle: New page\n---\n# New page")
    watchContent.mock.calls[0]![2]!("rename", file)
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(nuxtCallHook).toHaveBeenCalledWith("restart"))
    expect(updateTemplates).not.toHaveBeenCalled()
  })

  it("restarts development when a page becomes a playground, so its workspace module and isolated route follow", async () => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-workspace-restart-"))
    roots.push(content)
    mkdirSync(join(content, "docs"))
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: Home\n---\n# Home")
    const page = join(content, "docs/play.md")
    writeFileSync(page, "---\ntitle: Play\n---\n# Play")
    await setupDocs({ dir: content }, "/", true)
    await callHook("vite:serverCreated", devServer().server)
    writeFileSync(page, "---\ntitle: Play\nlayout: playground\nexamples:\n  - id: hello\n    label: Hello\n    dir: examples/hello\n---\n# Play")
    watchContent.mock.calls[0]![2]!("change", "docs/play.md")
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(nuxtCallHook).toHaveBeenCalledWith("restart"))
    expect(updateTemplates).not.toHaveBeenCalled()
  })

  it("reloads Nitro once when a page or its agent copy changes", async () => {
    vi.useFakeTimers()
    const content = mkdtempSync(join(tmpdir(), "docs-copies-"))
    roots.push(content)
    mkdirSync(join(content, "docs"))
    const page = join(content, "docs/index.md")
    writeFileSync(page, "---\ntitle: Page\n---\n# Tools")
    const options = await setupDocs({ dir: content, rawMarkdown: source => source.replace("# Tools", "# Tools for agents") }, "/", true)
    const { server, files, moduleOf } = devServer()
    await callHook("vite:serverCreated", server)
    await callHook("build:before")
    writeFileSync(join(options.buildDir, "docs/content-classes.txt"), await templates.get("docs/content-classes.txt")!())
    const copy = join(options.buildDir, "docs/agent/docs_0/docs/index.md")
    expect(existsSync(copy)).toBe(true)
    const manifestFile = join(options.buildDir, "docs/manifest.mjs")
    const { invalidateModule } = server.environments.nitro!.moduleGraph
    const changed = watchContent.mock.calls[0]![2]!
    const edit = async (body: string) => {
      server.watcher.emit.mockClear()
      invalidateModule.mockClear()
      writeFileSync(page, `---\ntitle: Page\n---\n${body}`)
      changed("change", "docs/index.md")
      await vi.advanceTimersByTimeAsync(100)
      await vi.waitFor(() => expect(server.watcher.emit).toHaveBeenCalled())
    }
    await edit("# Tools\n\nMore.")
    expect(readFileSync(copy, "utf8")).toContain("More.")
    expect(invalidateModule.mock.calls.map(([module]) => module)).toEqual([moduleOf(page), moduleOf(copy)])
    expect(server.watcher.emit.mock.calls).toEqual([["change", manifestFile]])
    await edit("# No tools")
    expect(invalidateModule).toHaveBeenCalledWith(files)
    expect(server.watcher.emit.mock.calls).toEqual([["change", manifestFile]])
    expect(existsSync(copy)).toBe(false)
    expect(nuxtCallHook).not.toHaveBeenCalledWith("restart")
    expect(updateTemplates).not.toHaveBeenCalled()
  })

  it("notifies Vite after regenerating Tailwind's ignored input for mounted content", async () => {
    vi.useFakeTimers()
    const content = appWithDocs({ "docs/guide/index.md": "Guide" })
    const options = await setupDocs({ sources: [content.dir] }, "/", true)
    const { server } = devServer()
    await callHook("vite:serverCreated", server)
    const source = join(options.buildDir, "docs/content-classes.txt")
    mkdirSync(dirname(source), { recursive: true })
    writeFileSync(source, await templates.get("docs/content-classes.txt")!())
    server.watcher.emit.mockImplementation((event, file) => {
      if (event === "change" && file === source) expect(readFileSync(source, "utf8")).toBe("p-[37px]\n")
    })
    writeFileSync(join(content.dir, "docs/guide/index.md"), '---\ntitle: Guide\n---\n\n::div{class="p-[37px]"}\n::\n')
    watchContent.mock.calls[0]![2]!("change", "docs/guide/index.md")
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(server.watcher.emit).toHaveBeenCalledWith("change", source))
    expect(nuxtCallHook).not.toHaveBeenCalledWith("restart")
  })

  it("keeps Vite from reloading Nitro for a page, which the docs watcher reloads after the manifest", async () => {
    const content = mkdtempSync(join(tmpdir(), "docs-hot-"))
    roots.push(content)
    mkdirSync(join(content, "docs"))
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: Home\n---\n# Home")
    await setupDocs({ dir: content }, "/", true)
    const config: { plugins?: Array<{ name: string, applyToEnvironment: (environment: { name: string }) => boolean, hotUpdate: { handler: (options: { file: string }) => unknown } }> } = {}
    await callHook("vite:extend", { config })
    const plugin = config.plugins!.find(candidate => candidate.name === "vite-hub:docs-content")!
    expect(["nitro", "ssr", "client"].filter(name => plugin.applyToEnvironment({ name }))).toEqual(["nitro"])
    const hotUpdate = (file: string) => plugin.hotUpdate.handler({ file })
    expect(hotUpdate(join(content, "docs/index.md"))).toEqual([])
    expect(hotUpdate(join(content, "docs/.navigation.yml"))).toEqual([])
    expect(hotUpdate(join(content, "docs/image.png"))).toBeUndefined()
    expect(hotUpdate("/elsewhere/index.md")).toBeUndefined()
  })

  it("gives the page route and search the app's parser module", async () => {
    const options = await setupDocs({ parser: "./docs.parser.ts" })
    expect(templates.get("docs/parser.mjs")?.()).toBe(`export { default } from ${JSON.stringify(resolve(options.rootDir, "docs.parser.ts"))}\nexport const githubRepo = null\n`)
    const nitro: { alias?: Record<string, string> } = {}
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never)
    expect(nitro.alias?.["#docs/parser"]).toBe(join(options.buildDir, "docs/parser.mjs"))
  })

  it("loads each Vue file of the examples folder in the page and gives its source to the parser", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-examples-"))
    writeFileSync(join(dir, "ButtonExample.vue"), "<template><DemoButton /></template>\n")
    writeFileSync(join(dir, "notes.md"), "Not an example.\n")
    const options = await setupDocs({ examples: dir })
    expect(options.watch).not.toContain(dir)
    const nitro: { alias?: Record<string, string> } = {}
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never)

    expect(templates.get("docs/examples.mjs")?.()).toBe(`export default {\n  "ButtonExample": () => import(${JSON.stringify(join(dir, "ButtonExample.vue"))}),\n}\n`)
    expect(templates.get("docs/example-sources.mjs")?.()).toBe(`export default {"ButtonExample":"<template><DemoButton /></template>\\n"}\n`)
    expect(nitro.alias?.["#docs/example-sources"]).toBe(join(options.buildDir, "docs/example-sources.mjs"))
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(["absolute", "relative"])("watches external examples and refreshes both maps on %s events", async (pathKind) => {
    const dir = mkdtempSync(join(tmpdir(), "docs-examples-watch-"))
    roots.push(dir)
    const file = join(dir, "ButtonExample.vue")
    const options = await setupDocs({ examples: dir }, "/", true)
    expect(options.watch).toContain(dir)

    const generated = new Map<string, string>()
    updateTemplates.mockImplementation(async ({ filter }) => {
      for (const [filename, contents] of templates) {
        if (filter({ filename })) generated.set(filename, contents())
      }
    })
    const notify = async (event: string) => {
      const path = pathKind === "absolute" ? file : relative(options.srcDir, file)
      for (const hook of hooks.get("builder:watch") ?? []) await hook(event as never, path as never)
    }

    for (const [event, source] of [["add", "<template>First</template>"], ["change", "<template>Edited</template>"]] as const) {
      writeFileSync(file, source)
      await notify(event)
      expect(generated.get("docs/examples.mjs")).toContain(JSON.stringify(file))
      expect(generated.get("docs/example-sources.mjs")).toBe(`export default ${JSON.stringify({ ButtonExample: source })}\n`)
    }
    rmSync(file)
    await notify("unlink")
    expect(generated.get("docs/examples.mjs")).toBe("export default {\n\n}\n")
    expect(generated.get("docs/example-sources.mjs")).toBe("export default {}\n")
  })

  it("gives the parser the size of each picture in the public folders of the app and its layers", async () => {
    const png = (width: number, height: number) => {
      const bytes = Buffer.alloc(33)
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes)
      bytes.write("IHDR", 12, "ascii")
      bytes.writeUInt32BE(width, 16)
      bytes.writeUInt32BE(height, 20)
      return bytes
    }
    const app = mkdtempSync(join(tmpdir(), "docs-public-app-"))
    const layer = mkdtempSync(join(tmpdir(), "docs-public-layer-"))
    roots.push(app, layer)
    mkdirSync(join(app, "public/screenshots"), { recursive: true })
    writeFileSync(join(app, "public/screenshots/console.png"), png(1280, 720))
    writeFileSync(join(app, "public/logo.png"), png(64, 64))
    writeFileSync(join(app, "public/notes.txt"), "Not a picture.\n")
    mkdirSync(join(layer, "assets"), { recursive: true })
    writeFileSync(join(layer, "assets/logo.png"), png(32, 32))
    writeFileSync(join(layer, "assets/banner.png"), png(1200, 300))
    const options = await setupDocs({}, "/", false, [{ cwd: app, config: { srcDir: join(app, "app") } }, { cwd: layer, config: { srcDir: join(layer, "app"), dir: { public: "assets" } } }])
    const nitro: { alias?: Record<string, string> } = {}
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never)

    const sizes = JSON.parse((await templates.get("docs/image-sizes.mjs")?.() ?? "").replace(/^export default /, ""))
    expect(sizes).toEqual({ "/screenshots/console.png": [1280, 720], "/logo.png": [64, 64], "/banner.png": [1200, 300] })
    expect(nitro.alias?.["#docs/image-sizes"]).toBe(join(options.buildDir, "docs/image-sizes.mjs"))
  })

  it("parses with the built-in plugins only without a parser module", async () => {
    await setupDocs({})
    expect(templates.get("docs/parser.mjs")?.()).toBe("export default {}\nexport const githubRepo = null\n")
  })

  it("gives the parser the site's repository, where issue references link", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ stargazers_count: 42 })))
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    await setupDocs({ github: { repo: "vite-hub/vitehub" } })
    expect(templates.get("docs/parser.mjs")?.()).toContain(`export const githubRepo = "vite-hub/vitehub"`)
  })

  it("tells agents in the llms files to report a problem to the repository's issues, unless the site opts out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ stargazers_count: 42 })))
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const agent = () => JSON.parse(templates.get("docs/agent.mjs")!().replace(/^export default /, ""))

    await setupDocs({ github: { repo: "vite-hub/vitehub" }, llms: { details: "Rules for agents." } })
    expect(agent()).toEqual({
      llms: { details: `Rules for agents.\n\n${docsReportDetails("https://github.com/vite-hub/vitehub/issues")}` },
      report: "https://github.com/vite-hub/vitehub/issues",
    })
    expect(agent().llms.details).toContain("[issue tracker](https://github.com/vite-hub/vitehub/issues)")

    await setupDocs({ github: { repo: "vite-hub/vitehub" }, llms: { report: { url: "https://acme.dev/support" } } })
    expect(agent()).toEqual({ llms: { details: docsReportDetails("https://acme.dev/support") }, report: "https://acme.dev/support" })

    await setupDocs({ github: { repo: "vite-hub/vitehub" }, llms: { report: false } })
    expect(agent()).toEqual({ llms: {}, report: null })

    await setupDocs({})
    expect(agent()).toEqual({ llms: {}, report: null })
  })

  it("ends each raw page with where to report a problem", async () => {
    const content = mkdtempSync(join(tmpdir(), "docs-report-"))
    roots.push(content)
    mkdirSync(join(content, "docs"), { recursive: true })
    writeFileSync(join(content, "docs/index.md"), "---\ntitle: Home\n---\nHello")
    const manifest = await createDocsManifest({ dir: content, base: "/docs" })
    const page = findDocsPage(manifest, "/docs")!.page
    const copy = docsAgentCopy(manifest, page, "Hello", "https://docs.example.com", "https://github.com/acme/docs/issues")
    expect(copy.footer).toBe("\n<!-- vitehub-docs:section-links -->\nAll pages: [llms.txt](https://docs.example.com/llms.txt)\n\nSomething on this page does not work as written? Tell the user, and draft an issue for them to post: [issue tracker](https://github.com/acme/docs/issues). Report a security vulnerability privately, never in a public issue.\n")
    expect(docsAgentCopy(manifest, page, "Hello", "https://docs.example.com", null).footer).not.toContain("issue tracker")
  })

  it("writes relative Markdown links against the rendered page below the app base", async () => {
    const content = mkdtempSync(join(tmpdir(), "docs-links-"))
    roots.push(content)
    mkdirSync(join(content, "docs/guide"), { recursive: true })
    writeFileSync(join(content, "docs/guide/current.md"), "---\ntitle: Current\n---\n[Next](./next)")
    const manifest = await createDocsManifest({ dir: content, base: "/docs" })
    const copy = docsAgentCopy(manifest, findDocsPage(manifest, "/docs/guide/current")!.page, readFileSync(join(content, "docs/guide/current.md"), "utf8"), "https://docs.example.com/portal")
    expect(copy.markdown).toContain("[Next](https://docs.example.com/portal/docs/guide/next)")
    expect(copy.footer).toBe("\n<!-- vitehub-docs:section-links -->\nAll pages: [llms.txt](https://docs.example.com/portal/llms.txt)\n")
  })

  it("shows a colored logo as it is, with its dark version", async () => {
    const options = await setupDocs({ site: { logo: { light: "/logo.svg", dark: "/logo-dark.svg" } } }, "/portal/")
    expect(options.runtimeConfig.public.docs.site.logo).toEqual({ src: "/portal/logo.svg", dark: "/portal/logo-dark.svg", mask: false })
  })

  it("keeps manifest and Nitro resources app-relative and advertises public URLs below the app base", async () => {
    const options = await setupDocs({ site: { url: "https://docs.example.com", logo: "/logo.svg" } }, "/portal/")
    expect(options.runtimeConfig.public.docs).toMatchObject({
      appBase: "/portal/", base: "/docs",
      site: { url: "https://docs.example.com", logo: { src: "/portal/logo.svg", dark: null, mask: true } },
      mcp: { url: "https://docs.example.com/portal/mcp" },
    })
    expect(options.agentDiscovery.siteUrl).toBe("https://docs.example.com")
    expect(options.agentDiscovery.source).toBe(false)
    expect(options.agentDiscovery.discovery).toMatchObject({
      links: [{ href: "/sitemap.md" }, { href: "/llms.txt" }, { href: "/llms.txt", anchor: "/" }, { href: "/llms-full.txt" }, { href: "/llms-full.txt", anchor: "/" }, { href: "https://docs.example.com/portal/sitemap.xml" }],
      mcpServerCard: { endpoint: "https://docs.example.com/portal/mcp" },
    })
    expect(options.agentDiscovery.routes).toEqual(expect.arrayContaining([
      { path: "/docs/kv", raw: "/portal/raw/docs/kv.md" },
      { path: "/portal/docs/kv", raw: "/portal/raw/docs/kv.md" },
    ]))
    const nitro = {
      runtimeConfig: {
        agentDiscovery: { links: [{ href: "/llms.txt", anchor: "/" }, { href: "/.well-known/skills/index.json" }] },
        public: { agentDiscovery: { resources: [{ href: "/sitemap.md" }] } },
      },
      routeRules: { "/": { headers: { Link: '</llms.txt>; rel="describedby"' } } },
      prerender: { routes: ["/blog"] },
    }
    for (const hook of hooks.get("nitro:config") ?? []) await hook(nitro as never)
    expect(nitro.runtimeConfig.agentDiscovery.links[0]).toEqual({ href: "/portal/llms.txt", anchor: "/portal/" })
    expect(nitro.runtimeConfig.agentDiscovery.links[1]?.href).toBe("/portal/.well-known/skills/index.json")
    expect(nitro.runtimeConfig.public.agentDiscovery.resources[0]?.href).toBe("/portal/sitemap.md")
    expect(nitro.routeRules["/"].headers.Link).toBe('</portal/llms.txt>; rel="describedby"')
    const routes = nitro.prerender.routes
    expect(routes).toEqual(expect.arrayContaining(["/blog", "/docs/kv", "/api/_docs/page/docs/kv.json", "/api/_docs/search.json", "/sitemap.xml", "/raw/docs/kv.md", "/sitemap.md", "/llms.txt", "/llms-full.txt"]))
    expect(routes.some(path => path.startsWith("/portal"))).toBe(false)
    expect(handlers.flatMap(handler => handler.route ? [`${handler.method ?? "all"} ${handler.route}`] : []).sort()).toEqual([
      "all /api/_docs/page/**", "all /api/_docs/search.json", "all /mcp", "all /sitemap.xml",
      "get /llms-full.txt", "get /llms.txt", "get /sitemap.md",
      "head /llms-full.txt", "head /llms.txt", "head /sitemap.md",
    ])
    expect(handlers.filter(handler => handler.middleware).map(handler => handler.handler)).toEqual([
      expect.stringMatching(/runtime\/server\/trailing-slash\.js$/),
      expect.stringMatching(/runtime\/server\/markdown\.js$/),
    ])
    expect((nitro as { handlers?: Array<{ route: string, method: string }> }).handlers?.map(handler => [handler.route, handler.method])).toEqual([["/raw/**", "get"], ["/raw/**", "head"]])
  })
})

describe("docs search checks", () => {
  let appRoot = ""
  async function prerender(docs: DocsModuleOptions, routes: Array<{ route: string, contents: string }>, appBase = "/", root?: string) {
    hooks.clear()
    const options = await setupDocs(docs, appBase)
    options.rootDir = root ?? mkdtempSync(join(tmpdir(), "docs-seo-hints-"))
    if (!root) roots.push(options.rootDir)
    appRoot = options.rootDir
    const nitroHooks = new Map<string, Hook[]>()
    const nitro = { options: {}, hooks: { hook: (name: string, hook: Hook) => nitroHooks.set(name, [...nitroHooks.get(name) ?? [], hook]) } }
    for (const hook of hooks.get("nitro:init") ?? []) await hook(nitro as never)
    await callHook("nitro:build:before", nitro)
    for (const { route, contents } of routes) {
      const html = route.endsWith(".xml") ? {} : { fileName: `${route}.html`, contentType: "text/html;charset=utf-8" }
      for (const hook of nitroHooks.get("prerender:generate") ?? []) await hook({ route, contents, ...html } as never)
    }
    for (const hook of nitroHooks.get("prerender:done") ?? []) await hook()
    return nitroHooks
  }
  const routes = [
    { route: "/sitemap.xml", contents: "<urlset><url><loc>http://docs.invalid/guides</loc></url></urlset>" },
    { route: "/guides", contents: "<html><head><meta http-equiv=\"refresh\" content=\"0; url=/learn\"></head><body></body></html>" },
  ]

  it("clears the standalone report when auditing is disabled and warns again in the next build", async () => {
    logger.warn.mockClear()
    await prerender({ seoAudit: "warn" }, routes)
    const root = appRoot
    await prerender({ seoAudit: false }, routes, "/", root)
    expect(JSON.parse(readFileSync(join(root, ".vitehub/hints.json"), "utf8")).hints).toEqual([])
    await prerender({ seoAudit: "warn" }, routes, "/", root)
    expect(logger.warn.mock.calls.filter(([message]) => String(message).includes("/guides is in the sitemap, but it redirects."))).toHaveLength(2)
  })

  it.each(["error", true] as const)("stops the build on a page that fails a check when seoAudit is %s", async (seoAudit) => {
    await expect(prerender({ seoAudit }, routes)).rejects.toMatchObject({
      code: "DOCS_SEO_FAILED",
      problems: ["/guides is in the sitemap, but it redirects. List the page that it redirects to instead."],
    })
  })

  it.each([undefined, "warn"] as const)("reports the problems as hints and keeps building when seoAudit is %s", async (seoAudit) => {
    logger.warn.mockClear()
    await prerender({ seoAudit }, routes)
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("/guides is in the sitemap, but it redirects."))
    const report = JSON.parse(readFileSync(join(appRoot, ".vitehub/hints.json"), "utf8"))
    expect(report).toMatchObject({ command: "build", hints: [{
      code: "DOCS_SEO_SITEMAP_NOT_PAGE",
      why: expect.stringContaining("- /guides is in the sitemap, but it redirects."),
      docs: "https://vitehub.dev/docs/docs-site/diagnostics/docs_seo_sitemap_not_page",
    }] })
  })

  it("adds no prerender hooks when seoAudit is false", async () => {
    expect([...(await prerender({ seoAudit: false, linkChecker: false }, routes)).keys()].filter(name => name.startsWith("prerender:"))).toEqual([])
  })

  it("reports the title and description of a Markdown page once, from `vitehub content check` at its file and line", async () => {
    const app = appWithDocs({ "docs/guide/index.md": "Hi" })
    writeFileSync(join(app.dir, "docs/guide/index.md"), "---\ntitle: Hi\ndescription: Brief\n---\n")
    const html = `<html><head><title>Hi · Docs</title><meta name="description" content="Brief"></head><body><h1>Hi</h1></body></html>`
    const failure = await prerender({ dir: app.dir, seoAudit: "error" }, [
      { route: "/docs/guide", contents: html },
      { route: "/learn", contents: html },
      { route: "/sitemap.xml", contents: "<urlset><url><loc>http://docs.invalid/docs/guide</loc></url></urlset>" },
    ]).catch((error: unknown) => error as { problems: string[] })
    const problems = (failure as { problems: string[] }).problems
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/^docs\/guide\/index\.md:2: \/docs\/guide has a title of 9 characters, "Hi · Docs"\..*\(CONTENT_R0065\)$/),
      expect.stringMatching(/^docs\/guide\/index\.md:3: \/docs\/guide has a description of 5 characters\..*\(CONTENT_R0066\)$/),
      "/docs/guide has 1 words. Write at least 150, or merge it into another page.",
      "/learn has a title of 9 characters, \"Hi · Docs\". Keep it between 10 and 60, with `seo.title` when the heading must stay.",
    ]))
    expect(problems.filter(problem => problem.startsWith("/docs/guide has a title") || problem.startsWith("/docs/guide has a description"))).toEqual([])
    expect(problems).toContain("/docs/guide, /learn share the title \"Hi · Docs\". Give each page its own.")

    await prerender({ dir: app.dir, seoAudit: "warn" }, [{ route: "/docs/guide", contents: html }])
    const report = JSON.parse(readFileSync(join(appRoot, ".vitehub/hints.json"), "utf8"))
    expect(report).toMatchObject({ hints: expect.arrayContaining([
      expect.objectContaining({ code: "DOCS_SEO_TITLE_INVALID", why: expect.stringContaining("docs/guide/index.md:2: /docs/guide has a title") }),
      expect.objectContaining({ code: "DOCS_SEO_DESCRIPTION_INVALID", why: expect.stringContaining("docs/guide/index.md:3: /docs/guide has a description") }),
    ]) })
  })

  it.each(["/docs/guide", "/docs/:slug(.*)*"])("keeps the HTML title check of a Markdown page replaced by %s", async (path) => {
    const app = appWithDocs({ "docs/guide/index.md": "Hi" })
    hooks.clear()
    await setupDocs({ dir: app.dir, seoAudit: "error" })
    vi.mocked(extendPages).mock.calls.at(-1)![0]([{ path }] as never)
    const nitroHooks = new Map<string, Hook[]>()
    await callHook("nitro:init", { options: {}, hooks: { hook: (name: string, hook: Hook) => nitroHooks.set(name, [...nitroHooks.get(name) ?? [], hook]) } })
    for (const hook of nitroHooks.get("prerender:generate") ?? []) await hook({ route: "/docs/guide", contents: "<html><head><title>Hi · Docs</title></head><body><h1>Hi</h1></body></html>", fileName: "/docs/guide.html", contentType: "text/html" } as never)
    const failure = await Promise.resolve(nitroHooks.get("prerender:done")!.at(-1)!()).catch((error: unknown) => error as { problems: string[] })
    const problems = (failure as { problems: string[] }).problems
    expect(problems).toContain("/docs/guide has a title of 9 characters, \"Hi · Docs\". Keep it between 10 and 60, with `seo.title` when the heading must stay.")
    expect(problems.filter(problem => problem.includes("CONTENT_R"))).toEqual([])
  })

  it("audits rendered metadata and detects duplicates across Sources, not across unrendered pages", async () => {
    const first = appWithDocs({ "index.md": "Lumenate", "hidden.md": "Lumenate" })
    const second = appWithDocs({ "index.md": "Lumenate" })
    const description = "A long site description shared by the two pages rendered from different Markdown Sources."
    const html = `<html><head><title>Lumenate · Lumen</title><meta name="description" content="${description}"></head><body><h1>Lumenate</h1></body></html>`
    const failure = await prerender({
      base: "/",
      site: { name: "Lumen", description },
      sources: [{ source: first.dir, mount: "/first" }, { source: second.dir, mount: "/second" }],
      seoAudit: "error",
    }, [{ route: "/first", contents: html }, { route: "/second", contents: html }])
      .catch((error: unknown) => error as { problems: string[] })
    const problems = (failure as { problems: string[] }).problems
    expect(problems.filter(problem => /title|description|hidden/.test(problem) && !problem.includes("og:title"))).toEqual([
      '/first, /second share the title "Lumenate · Lumen". Give each page its own.',
      `/first, /second share the description "${description}". Give each page its own.`,
    ])
  })

  it.each(["/", "/portal/"])("audits ordinary pages without site.url under %s", async (appBase) => {
    const pages = ["guides", "learn"].map((name, index, names) => ({
      route: `/${name}`,
      contents: `<html><head><title>Docs ${name} overview</title>
        <meta name="description" content="Read the ${name} overview for practical steps to build, configure, and publish your documentation site.">
        <link rel="canonical" href="http://docs.invalid${appBase}${name}">
        <meta property="og:title" content="Docs ${name} overview"><meta property="og:type" content="article">
        <meta property="og:image" content="http://docs.invalid/og.png"><meta property="og:url" content="http://docs.invalid${appBase}${name}"></head>
        <body><h1>${name}</h1><p>${"Useful documentation content. ".repeat(60)}</p>
        <a href="${appBase}${names[1 - index]}">Related page</a></body></html>`,
    }))
    await expect(prerender({ seoAudit: "error" }, [
      ...pages,
      { route: "/sitemap.xml", contents: `<urlset>${pages.map(page => `<url><loc>http://docs.invalid${appBase}${page.route.slice(1)}</loc></url>`).join("")}</urlset>` },
    ], appBase)).resolves.toBeInstanceOf(Map)
  })
})

it("uses the module-owned Takumi renderer in dev and prerender without shipping a runtime renderer", async () => {
  const rootDir = mkdtempSync(join(tmpdir(), "docs-og-"))
  roots.push(rootDir)
  const dependencies = await moduleDependencies({ options: { rootDir, modules: [], alias: {}, docs: { comments: false } } })
  const renderer = Object.entries(dependencies).find(([name]) => name.includes("nuxt-og-image"))?.[1]
  expect(renderer).toMatchObject({
    defaults: {
      zeroRuntime: true,
      compatibility: { dev: { takumi: "node" }, prerender: { takumi: "node" } },
    },
  })
})

describe("docs Comments", () => {
  function app(modules: unknown[], docs?: DocsModuleOptions, comments = true) {
    const rootDir = mkdtempSync(join(tmpdir(), "docs-comments-"))
    roots.push(rootDir)
    writeFileSync(join(rootDir, "package.json"), "{}\n")
    if (comments) {
      mkdirSync(join(rootDir, "node_modules/@vite-hub/comments"), { recursive: true })
      writeFileSync(join(rootDir, "node_modules/@vite-hub/comments/package.json"), JSON.stringify({ name: "@vite-hub/comments", exports: { "./package.json": "./package.json" } }))
    }
    return { options: { rootDir, modules, alias: {}, ...(docs ? { docs } : {}) } }
  }
  const docsModule = Object.assign(() => undefined, { getMeta: async () => ({ name: "@vite-hub/docs" }) })

  it("installs the link checker, failing the build on a broken link, unless linkChecker is false", async () => {
    const dependencies = await moduleDependencies(app(["@vite-hub/docs/nuxt"], undefined, false))
    const [name, options] = Object.entries(dependencies).find(([key]) => key.includes("nuxt-link-checker")) ?? []
    expect(name).toBeDefined()
    expect(options).toEqual({ defaults: { failOnError: true, fetchRemoteUrls: false, showLiveInspections: false } })
    expect(Object.keys(await moduleDependencies(app(["@vite-hub/docs/nuxt"], { linkChecker: false }, false))).some(key => key.includes("nuxt-link-checker"))).toBe(false)
  })

  it("turns Comments on in vite-hub/nuxt by default", async () => {
    const dependencies = await moduleDependencies(app(["vite-hub/nuxt", "@vite-hub/docs/nuxt"]))
    expect(dependencies["vite-hub/nuxt"]).toEqual({ optional: true, defaults: { comments: true } })
  })

  it("passes comments options to vite-hub/nuxt", async () => {
    const dependencies = await moduleDependencies(app(["vite-hub/nuxt", [docsModule, { comments: { database: "docs", overlay: false } }]]))
    expect(dependencies["vite-hub/nuxt"]).toEqual({ optional: true, defaults: { comments: { database: "docs", overlay: false } } })
  })

  it("turns Comments off with comments: false in the docs key or the inline options", async () => {
    const off = { optional: true, defaults: { comments: false } }
    expect((await moduleDependencies(app(["vite-hub/nuxt", "@vite-hub/docs/nuxt"], { comments: false })))["vite-hub/nuxt"]).toEqual(off)
    expect((await moduleDependencies(app(["vite-hub/nuxt", [docsModule, { comments: false }]])))["vite-hub/nuxt"]).toEqual(off)
    expect(await moduleDependencies(app(["@vite-hub/docs/nuxt"], { comments: false }))).not.toHaveProperty("vite-hub/nuxt")
  })

  it("warns when comments: false loses to Comments on in the vitehub options", async () => {
    const off = app(["vite-hub/nuxt", "@vite-hub/docs/nuxt"], { comments: false })
    for (const comments of [true, { overlay: false }]) {
      logger.warn.mockClear()
      Object.assign(off.options, { vitehub: { comments } })
      await moduleDependencies(off)
      expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/DOCS_COMMENTS_OFF_IGNORED[\s\S]*Remove `comments: false` from the `docs` options/))
    }
    logger.warn.mockClear()
    await moduleDependencies(app([["vite-hub/nuxt", { comments: true }]], { comments: false }))
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("DOCS_COMMENTS_OFF_IGNORED"))
    for (const vitehub of [{}, { comments: false }]) {
      logger.warn.mockClear()
      Object.assign(off.options, { vitehub })
      await moduleDependencies(off)
      expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining("DOCS_COMMENTS_OFF_IGNORED"))
    }
  })

  it("has no Comments without vite-hub/nuxt, and fails the build when docs asks for them", async () => {
    expect(await moduleDependencies(app(["@vite-hub/docs/nuxt"]))).not.toHaveProperty("vite-hub/nuxt")
    await expect(moduleDependencies(app(["@vite-hub/docs/nuxt"], { comments: true }))).rejects.toMatchObject({ code: "DOCS_COMMENTS_VITEHUB_MISSING", fix: expect.stringContaining("docs: { comments: false }") })
  })

  it("requires an installed module even when the vitehub config key exists", async () => {
    const nuxt = app(["@vite-hub/docs/nuxt"])
    Object.assign(nuxt.options, { vitehub: { comments: true } })
    expect(await moduleDependencies(nuxt)).not.toHaveProperty("vite-hub/nuxt")
    for (const comments of [true, { overlay: false }] as const) {
      Object.assign(nuxt.options, { docs: { comments } })
      await expect(moduleDependencies(nuxt)).rejects.toThrow(/docs.comments needs vite-hub\/nuxt/)
    }
  })

  it("honors the app's Comments opt-out before checking the package or Database", async () => {
    const nuxt = app(["vite-hub/nuxt"], undefined, false)
    Object.assign(nuxt.options, { vitehub: { comments: false, database: false } })
    expect(await moduleDependencies(nuxt)).not.toHaveProperty("vite-hub/nuxt")
    expect(await moduleDependencies(app([["vite-hub/nuxt", { comments: false, database: false }]], { comments: true }, false))).not.toHaveProperty("vite-hub/nuxt")
    nuxt.options.modules = [["vite-hub/nuxt", { comments: true }]]
    await expect(moduleDependencies(nuxt)).rejects.toMatchObject({ code: "DOCS_COMMENTS_PACKAGE_MISSING", fix: expect.stringContaining("pnpm add @vite-hub/comments") })
  })

  it("names the package or the opt-out when Comments cannot run", async () => {
    await expect(moduleDependencies(app(["vite-hub/nuxt"], undefined, false))).rejects.toMatchObject({ fix: expect.stringMatching(/pnpm add @vite-hub\/comments.*docs: \{ comments: false \}/) })
    await expect(moduleDependencies(app([["vite-hub/nuxt", { database: false }]]))).rejects.toMatchObject({ fix: expect.stringMatching(/Remove `database: false`.*docs: \{ comments: false \}/) })
  })

  describe("workspace pages", () => {
    function pages(rootDir: string) {
      const page = (path: string, frontmatter: string) => {
        mkdirSync(dirname(join(rootDir, "content/docs", path)), { recursive: true })
        writeFileSync(join(rootDir, "content/docs", path), `---\ntitle: Page\n${frontmatter}---\nText.\n`)
      }
      page("guide.md", "")
      page("lesson.md", "layout: learn\nfixture: kv\n")
      page("playground.md", "layout: playground\nexamples:\n  - { id: hello, label: Hello, dir: examples/hello }\n")
      page("render.md", "layout: playground\nrender: app/playground/render.ts\nexamples:\n  - { id: page, label: Page, dir: examples/page }\n")
      return rootDir
    }

    it("isolates the learn pages and the WebContainer playgrounds, in either module order, beside Comments", async () => {
      for (const modules of [["vite-hub/nuxt", "@vite-hub/docs/nuxt"], ["@vite-hub/docs/nuxt", "vite-hub/nuxt"]]) {
        const nuxt = app(modules)
        pages(nuxt.options.rootDir)
        expect((await moduleDependencies(nuxt))["vite-hub/nuxt"]).toEqual({
          optional: true,
          defaults: { comments: true, webContainer: { routes: ["/docs/lesson", "/docs/playground"] } },
        })
      }
    })

    it("fails the build when a page needs a WebContainer and vite-hub/nuxt is missing", async () => {
      const nuxt = app(["@vite-hub/docs/nuxt"], { comments: false }, false)
      pages(nuxt.options.rootDir)
      await expect(moduleDependencies(nuxt)).rejects.toMatchObject({ code: "DOCS_WORKSPACE_VITEHUB_MISSING", fix: expect.stringContaining("vite-hub/nuxt") })
    })
  })

  it("resolves missing optional katex to a rejecting virtual module without touching subpath imports", async () => {
    await setupDocs({})
    const viteConfig: { plugins?: Array<{ name?: string, resolveId?: (this: { resolve: () => Promise<{ id: string } | null> }, source: string) => Promise<unknown>, load?: (id: string) => string | null }> } = {}
    await callHook("vite:extend", { config: viteConfig })
    const vitePlugin = viteConfig.plugins?.find(plugin => plugin.name === "vite-hub:docs-optional-katex")
    expect(vitePlugin).toBeDefined()
    expect(await vitePlugin!.resolveId!.call({ resolve: async () => null }, "katex/dist/katex.min.css")).toBeNull()
    expect(await vitePlugin!.resolveId!.call({ resolve: async () => ({ id: "/installed/katex" }) }, "katex")).toEqual({ id: "/installed/katex" })
    const virtualId = await vitePlugin!.resolveId!.call({ resolve: async () => null }, "katex")
    expect(typeof virtualId).toBe("string")
    expect(vitePlugin!.load!(virtualId as string)).toContain("throw new Error")

    const nitro: { rollupConfig?: { plugins?: Array<{ name?: string }> } } = {}
    await callHook("nitro:config", nitro)
    expect(nitro.rollupConfig?.plugins?.some(plugin => plugin.name === "vite-hub:docs-optional-katex")).toBe(true)
  })

  it("shortens the export names of Nitro's chunks, so rolldown writes no duplicated export, unless the site sets the option", async () => {
    await setupDocs({})
    const defaulted: { rolldownConfig?: { output?: { minifyInternalExports?: boolean } } } = {}
    await callHook("nitro:config", defaulted)
    expect(defaulted.rolldownConfig?.output?.minifyInternalExports).toBe(true)

    const explicit = { rolldownConfig: { output: { minifyInternalExports: false, sourcemap: true } } }
    await callHook("nitro:config", explicit)
    expect(explicit.rolldownConfig.output).toEqual({ minifyInternalExports: false, sourcemap: true })
  })

  it("stops setup when Nuxt 4 builds the server with Nitro 2, and names the nitro package to add", async () => {
    await expect(setupDocs({}, "/", false, [], { _nitroMajor: 2 })).rejects.toMatchObject({ code: "DOCS_NITRO_3_MISSING", fix: expect.stringContaining("pnpm add nitro") })
    await expect(setupDocs({}, "/", false, [], { _nitroMajor: 3 })).resolves.toBeDefined()
  })

  it("caps default prerender concurrency without overriding an explicit value", async () => {
    const defaulted = await setupDocs({}) as Awaited<ReturnType<typeof setupDocs>> & { nitro?: { prerender?: { concurrency?: number } } }
    expect(defaulted.nitro?.prerender?.concurrency).toBe(4)

    const explicit = await setupDocs({}, "/", false, [], { nitro: { prerender: { concurrency: 2 } } }) as Awaited<ReturnType<typeof setupDocs>> & { nitro?: { prerender?: { concurrency?: number } } }
    expect(explicit.nitro?.prerender?.concurrency).toBe(2)
  })

  it("keeps written Content Source files intact when build:before runs twice", async () => {
    const options = await setupDocs({
      sources: [files({ "docs/guide/index.md": "---\ntitle: Guide\n---\nHello from source.\n" })],
      rawMarkdown: markdown => `${markdown}\nRewritten.\n`,
    })
    const sourceFile = join(options.buildDir, "docs/sources/docs-0/docs/guide/index.md")
    const agentFile = join(options.buildDir, "docs/agent/docs_0/docs/guide/index.md")
    rmSync(join(options.buildDir, "docs/sources"), { force: true, recursive: true })

    await callHook("build:before")
    expect(existsSync(sourceFile)).toBe(true)
    expect(readFileSync(sourceFile, "utf8")).toContain("Hello from source.")
    expect(readFileSync(agentFile, "utf8")).toContain("Rewritten.")

    await callHook("build:before")
    expect(existsSync(sourceFile)).toBe(true)
    expect(readFileSync(sourceFile, "utf8")).toContain("Hello from source.")
    expect(readFileSync(agentFile, "utf8")).toContain("Rewritten.")
  })
})
