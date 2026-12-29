import { EventEmitter } from "node:events"
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { resolveConfig } from "vite"
import { expect, it, onTestFinished, vi } from "vitest"

import { vitehub } from "../src/index.ts"
import viteHubNuxt from "../src/nuxt.ts"
import { consoleVitePlugin } from "../src/console/vite.ts"
import { buildConsoleViewer, isConsoleViewerDependency } from "../src/console/component-build.ts"
import { createNuxt, nuxtFixture } from "./support/nuxt-nitro-build.ts"
import { buildConsoleApps } from "../src/console/local-apps.ts"
import { discoverConsoleBuildCatalog } from "../src/console/build.ts"
import { tempDir, writeFiles } from "./support/temp-dir.ts"

const pageTemplate = `<script setup lang="ts">
      import { useConsole } from 'vite-hub/console/vue'
      const { call } = useConsole()
      const data = await call('orders.list')
    </script><template><p>{{ data }}</p></template><style scoped>p { color: green }</style>`

function app(...pages: string[]) {
  return tempDir(".console-app-", Object.fromEntries(pages.map(page => [`console/${page}.vue`, pageTemplate])), { parent: import.meta.dirname })
}

it("builds Vue pages as a Console group and standalone pages without a plugin", async () => {
  const root = await app("orders/returns", "orders/all-orders", "customers")
  const catalog = await discoverConsoleBuildCatalog({ discoveryRoot: root, projectRoot: root, sections: [] })
  expect(catalog.sectionOverrides?.orders).toMatchObject({
    label: "Orders",
    view: { kind: "console-app" },
    pages: [{ id: "all-orders", label: "All orders", index: true }, { id: "returns" }],
  })
  expect(catalog.sectionOverrides?.customers).toMatchObject({ label: "Customers", view: { kind: "console-app" } })
  expect(catalog.entries).toEqual(expect.arrayContaining(["customers", "orders"]))
  expect(catalog.viewers).toHaveLength(3)
  expect(catalog.viewers).toContainEqual({
    section: "orders",
    entry: "all-orders",
    code: expect.stringContaining("vitehub.console.app"),
    css: expect.stringContaining("data-v-"),
  })
  expect(JSON.stringify(catalog.sectionOverrides)).not.toContain("orders.list")
})

it("shows a project's Vue page with its discovered primitives in the default Vite Console", async () => {
  const root = await app("orders")
  await writeFile(join(root, "package.json"), '{"type":"module"}')
  await resolveConfig({ root, configFile: false, plugins: [vitehub({ host: "node", cache: true })] }, "serve")
  const source = await readFile(join(root, ".vitehub/nitro/console/app-dev.mjs"), "utf8")
  expect(source).toMatch(/installConsoleSections\([^)]*"cache"[^)]*"orders"\]\)/)
  expect(source).toContain('"kind":"console-app"')
})

it("prefers index.vue, skips nested components and updates the catalog after a page is removed", async () => {
  const root = await app("shop/activity", "shop/index", "shop/.draft", "shop/parts/row")
  const { sections } = await buildConsoleApps(root, [])
  expect(sections[0]?.pages).toMatchObject([{ id: "activity" }, { id: "index", label: "Overview", index: true }])
  await rm(join(root, "console/shop/index.vue"))
  const updated = await buildConsoleApps(root, [])
  expect(updated.sections[0]?.pages).toMatchObject([{ id: "activity", index: true }])
  expect(updated.viewers.map(viewer => viewer.entry)).toEqual(["activity"])
})

it("uses the logo next to the pages and rejects one that is too large", async () => {
  const root = await app("shop/index", "customers", "partners")
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="currentColor"/></svg>'
  await writeFiles(root, { "console/shop/icon.svg": svg, "console/customers.svg": svg })
  const { sections } = await buildConsoleApps(root, [])
  const logo = `data:image/svg+xml,${encodeURIComponent(svg)}`
  expect(Object.fromEntries(sections.map(section => [section.id, section.icon]))).toEqual({ customers: logo, shop: logo, partners: "i-lucide-panels-top-left" })
  await writeFile(join(root, "console/customers.svg"), `<svg>${'<rect width="1" height="1"/>'.repeat(800)}</svg>`)
  await expect(buildConsoleApps(root, [])).resolves.toBeDefined()
  await writeFile(join(root, "console/customers.svg"), "x".repeat(40_000))
  await expect(buildConsoleApps(root, [])).rejects.toThrow("smaller than 32 KB")
})

it.each([
  { pages: ["api"], reason: "already in use" },
  { pages: ["orders/index", "orders"], reason: "already in use" },
  { pages: ["reports/index"], reason: "already in use" },
  { pages: ["Sales"], reason: "app name" },
  { pages: ["sales/Bad"], reason: "page name" },
])("rejects reserved, conflicting and invalid page paths $pages", async ({ pages, reason }) => {
  const root = await app(...pages)
  await expect(buildConsoleApps(root, ["reports"])).rejects.toThrow(reason)
})

it("asks for @vitejs/plugin-vue when the app does not install it", async () => {
  const root = await tempDir("console-app-", { "console/orders.vue": "<template><p>Orders</p></template>" })
  await expect(buildConsoleApps(root, [])).rejects.toThrow("the app has no `@vitejs/plugin-vue`")
})

it.each([undefined, true] as const)("includes the local Vue page and server operation types in the Nuxt app (console: %s)", async (options) => {
  const { app, root } = await nuxtFixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const { nitroConfig, nuxt } = createNuxt(app, true)
  const hooks = vi.spyOn(nuxt, "hook")
  await mkdir(join(root, "node_modules/@vitejs"), { recursive: true })
  await symlink(join(import.meta.dirname, "../node_modules/@vitejs/plugin-vue"), join(root, "node_modules/@vitejs/plugin-vue"), "dir")
  await writeFiles(app, {
    "console/shop/orders.vue": '<template><p>Order history</p></template>',
    "server/operations/shop/list.ts": `
    import * as v from 'valibot'
    import { defineOperation } from 'vite-hub/operations'
    export default defineOperation({ description: 'List orders.', kind: 'read', mcp: { catalog: true }, input: v.strictObject({}), run: () => [] })
  `,
  })
  await viteHubNuxt({ console: options, env: false, host: "node" }, nuxt)
  await nitroConfig()
  const generated = await readFile(join(app, ".vitehub/nitro/console/app-dev.mjs"), "utf8")
  expect(generated).toContain("Order history")
  expect(generated).toContain('"kind":"console-app"')
  expect(nuxt.options).toMatchObject({ watch: expect.arrayContaining([join(app, "console").replaceAll("\\", "/")]) })
  expect(nuxt.options).toMatchObject({ typescript: { tsConfig: { include: expect.arrayContaining(["../console/**/*.vue"]) } } })
  expect(await readFile(join(app, ".vitehub/types.d.ts"), "utf8")).toContain('"shop.list": typeof import("../server/operations/shop/list.ts").default')

  const send = vi.fn()
  const moduleGraph = { getModulesByFile: () => new Set([{}]), invalidateModule: vi.fn() }
  const nitro = { config: { consumer: "server" }, moduleGraph, hot: { send } }
  async function trigger(name: string, ...args: unknown[]) {
    for (const [hook, callback] of hooks.mock.calls) if (hook === name) await Reflect.apply(callback, nuxt, args)
  }
  await trigger("vite:serverCreated", { environments: { nitro } })
  const page = join(app, "console/shop/orders.vue")
  await trigger("builder:watch", "change", page)
  expect(send).not.toHaveBeenCalled()
  await writeFile(page, "<template>Updated orders</template>")
  await trigger("builder:watch", "change", page)
  expect(await readFile(join(app, ".vitehub/nitro/console/app-dev.mjs"), "utf8")).toContain("Updated orders")
  expect(moduleGraph.invalidateModule).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith({ type: "full-reload", triggeredBy: expect.stringMatching(/console\/app-dev\.mjs$/) })
})

it("refreshes the generated Console viewer on both Nuxt and Vite hosts when a helper imported from outside console/ changes", async () => {
  const { app, root } = await nuxtFixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const { nitroConfig, nuxt } = createNuxt(app, true)
  const hooks = vi.spyOn(nuxt, "hook")
  await mkdir(join(root, "node_modules/@vitejs"), { recursive: true })
  await symlink(join(import.meta.dirname, "../node_modules/@vitejs/plugin-vue"), join(root, "node_modules/@vitejs/plugin-vue"), "dir")
  await writeFiles(app, {
    "shared/colors.css": ".orders { color: red }",
    "shared/logo.svg": "<svg><title>originalLogo</title></svg>",
    "shared/orders.css": '@import "./colors.css"; .logo { background: url(./logo.svg) }',
    "shared/format.ts": 'export const formatOrder = () => "v1-formatted-order"\n',
    "app/components/Button.vue": "<template><button>Click</button></template>\n",
    "console/orders.vue": '<script setup lang="ts">\nimport "../shared/orders.css"\nimport { formatOrder } from "../shared/format.ts"\nconst label = formatOrder()\n</script><template><p>{{ label }}</p></template>\n',
  })
  await viteHubNuxt({ console: true, env: false, host: "node" }, nuxt)
  await nitroConfig()
  const generatedPath = join(app, ".vitehub/nitro/console/app-dev.mjs")
  expect(await readFile(generatedPath, "utf8")).toContain("v1-formatted-order")

  const send = vi.fn()
  const moduleGraph = { getModulesByFile: () => new Set([{}]), invalidateModule: vi.fn() }
  const nitro = { config: { consumer: "server" }, moduleGraph, hot: { send } }
  async function trigger(name: string, ...args: unknown[]) {
    for (const [hook, callback] of hooks.mock.calls) if (hook === name) await Reflect.apply(callback, nuxt, args)
  }
  await trigger("vite:serverCreated", { environments: { nitro } })

  await writeFile(join(app, "app/components/Button.vue"), "<template><button>Changed</button></template>\n")
  await trigger("builder:watch", "change", "app/components/Button.vue")
  expect(send).not.toHaveBeenCalled()

  await writeFile(join(app, "shared/format.ts"), 'export const formatOrder = () => "v2-formatted-order"\n')
  await trigger("builder:watch", "change", "shared/format.ts")
  const updatedNuxt = await readFile(generatedPath, "utf8")
  expect(updatedNuxt).toContain("v2-formatted-order")
  expect(updatedNuxt).not.toContain("v1-formatted-order")
  expect(send).toHaveBeenCalledTimes(1)

  const vitePlugin = consoleVitePlugin({ console: { auth: false }, sections: [] })
  const viteConfig = { root: app, base: "/", nitro: { handlers: [], plugins: [] }, logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }
  const configHook = typeof vitePlugin.config === "function" ? vitePlugin.config : vitePlugin.config?.handler
  const resolvedHook = typeof vitePlugin.configResolved === "function" ? vitePlugin.configResolved : vitePlugin.configResolved?.handler
  const configureHook = typeof vitePlugin.configureServer === "function" ? vitePlugin.configureServer : vitePlugin.configureServer?.handler
  await configHook?.call({} as never, viteConfig as never, { command: "serve", mode: "development" })
  await resolvedHook?.call({} as never, viteConfig as never)

  const watcher = new EventEmitter()
  const viteSend = vi.fn()
  const viteServer = {
    config: viteConfig,
    environments: { nitro: { config: { consumer: "server" }, moduleGraph: { getModulesByFile: () => new Set([{}]), invalidateModule: vi.fn() }, hot: { send: viteSend } } },
    watcher,
  }
  await configureHook?.call({} as never, viteServer as never)

  watcher.emit("change", join(app, "app/components/Button.vue"))
  await new Promise(resolve => setTimeout(resolve, 25))
  expect(viteSend).not.toHaveBeenCalled()

  await writeFile(join(app, "shared/format.ts"), 'export const formatOrder = () => "v3-formatted-order"\n')
  watcher.emit("change", join(app, "shared/format.ts"))
  await vi.waitFor(async () => {
    const updatedVite = await readFile(generatedPath, "utf8")
    expect(updatedVite).toContain("v3-formatted-order")
    expect(updatedVite).not.toContain("v2-formatted-order")
    expect(viteSend).toHaveBeenCalledTimes(1)
  })

  await writeFile(join(app, "shared/colors.css"), ".orders { padding: 37px }")
  watcher.emit("change", join(app, "shared/colors.css"))
  await vi.waitFor(async () => {
    expect(await readFile(generatedPath, "utf8")).toContain("37px")
    expect(viteSend).toHaveBeenCalledTimes(2)
  })

  await writeFile(join(app, "shared/logo.svg"), "<svg><title>updatedLogo</title></svg>")
  watcher.emit("change", join(app, "shared/logo.svg"))
  await vi.waitFor(() => expect(viteSend).toHaveBeenCalledTimes(3))

  const page = join(app, "console/orders.vue")
  await writeFile(join(app, "shared/new-helper.ts"), "export const formatOrder =")
  await writeFile(page, (await readFile(page, "utf8")).replace("format.ts", "new-helper.ts"))
  watcher.emit("change", page)
  await vi.waitFor(() => expect(viteConfig.logger.error).toHaveBeenCalled())
  await writeFile(join(app, "shared/new-helper.ts"), 'export const formatOrder = () => "recovered-order"\n')
  watcher.emit("change", join(app, "shared/new-helper.ts"))
  await vi.waitFor(async () => {
    expect(await readFile(generatedPath, "utf8")).toContain("recovered-order")
  })
})

it("rebuilds a viewer when a new external file matches its glob", async () => {
  const root = await tempDir("console-glob-", {
    "console/viewer.js": 'export default import.meta.glob("../widgets/*.ts", { eager: true })',
    "widgets/first.ts": 'export default "firstWidget"',
  })
  const build = () => buildConsoleViewer(root, "orders", join(root, "console/viewer.js"))
  expect((await build()).code).toContain("firstWidget")
  const added = join(root, "widgets/second.ts")
  expect(isConsoleViewerDependency(root, added)).toBe(true)
  expect(isConsoleViewerDependency(root, join(root, "unrelated.ts"))).toBe(false)
  await writeFile(added, 'export default "secondWidget"')
  expect((await build()).code).toContain("secondWidget")
})
