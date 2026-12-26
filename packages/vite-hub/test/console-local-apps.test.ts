import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { resolveConfig } from "vite"
import { expect, it, onTestFinished, vi } from "vitest"

import { vitehub } from "../src/index.ts"
import viteHubNuxt from "../src/nuxt.ts"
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
