// @vitest-environment happy-dom

import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { runInNewContext } from "node:vm"

import type { DropdownMenuItem } from "@nuxt/ui"
import { CopyButton, useCopy } from "@vite-hub/ui"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { afterEach, expect, it, vi } from "vitest"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"
import { renderToString } from "vue/server-renderer"

import { resolveDocsTheme } from "../runtime/app/utils/docs-theme.ts"
import * as navigation from "../src/navigation.ts"
import type { DocsPublicConfig } from "../src/nuxt.ts"

const { idleCallbacks } = vi.hoisted(() => {
  const idleCallbacks: Array<() => void> = []
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => idleCallbacks.push(callback))
  vi.stubGlobal("cancelIdleCallback", vi.fn())
  return { idleCallbacks }
})

function evaluate(source: string, imports: Record<string, unknown>, globals = {}) {
  const { outputText } = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })
  const exports: Record<string, unknown> = {}
  runInNewContext(outputText, {
    ...vue, Element, MouseEvent, KeyboardEvent, ...globals, exports,
    require: (name: string) => {
      if (name in imports) return imports[name]
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  return exports
}

const filename = resolve(import.meta.dirname, "../runtime/app/components/DocsPageHeaderLinks.vue")
const { descriptor } = parse(readFileSync(filename, "utf8"), { filename })
const source = compileScript(descriptor, { id: "page-actions", inlineTemplate: true }).content
const site = { name: "Docs", url: "https://docs.example.com" }
const server = { name: "docs", url: `${site.url}/portal/mcp`, guide: "/docs/mcp" }
const page = navigation.docsMarkdownLinks(site, "/docs/page", "/portal/")
const useDocsConfig = vi.fn()
const fetchMarkdown = vi.fn()
const addToast = vi.fn()
const Header = evaluate(source, {
  vue,
  "@vite-hub/ui": { CopyButton, useCopy },
  "#docs/navigation": navigation,
}, {
  $fetch: fetchMarkdown,
  useRoute: () => ({ path: "/docs/page" }),
  useToast: () => ({ add: addToast }),
  useDocsManifest: () => ({ sections: [{ pages: [{ path: "/docs/page" }] }] }),
  useDocsConfig,
}).default as vue.Component

const require = createRequire(import.meta.url)
const lazyRuntime = readFileSync(resolve(dirname(require.resolve("nuxt/package.json")), "dist/components/runtime/lazy-hydrated-component.js"), "utf8")
const { createLazyIdleComponent } = evaluate(lazyRuntime.replaceAll("import.meta.server", "false"), {
  vue,
  "#app/nuxt": {},
  "#app/composables/lazy-hydration": {},
}) as { createLazyIdleComponent: (id: string, loader: () => Promise<vue.Component>) => vue.Component }

const menuMounted = vi.fn()
const { DropdownMenu } = createRequire(import.meta.resolve("@nuxt/ui"))("reka-ui/namespaced") as {
  DropdownMenu: Record<"Root" | "Trigger" | "Content" | "Item" | "Sub" | "SubTrigger" | "SubContent", vue.Component>
}

function renderItem(item: DropdownMenuItem): vue.VNode {
  if (item.children) {
    return vue.h(DropdownMenu.Sub, () => [
      vue.h(DropdownMenu.SubTrigger, { as: "button" }, () => item.label),
      vue.h(DropdownMenu.SubContent, item.content, () => item.children?.flat().map(renderItem)),
    ])
  }
  return vue.h(DropdownMenu.Item, {
    as: item.to ? "a" : "button", href: item.to, target: item.target, onSelect: item.onSelect,
  }, () => item.label)
}

const Menu = vue.defineComponent({
  inheritAttrs: false,
  props: { open: Boolean, items: { type: Array as vue.PropType<DropdownMenuItem[][]>, required: true } },
  emits: ["update:open"],
  setup(props, { slots, emit }) {
    vue.onMounted(menuMounted)
    return () => vue.h(DropdownMenu.Root, {
      open: props.open,
      "onUpdate:open": (open: boolean) => emit("update:open", open),
    }, () => [
      vue.h(DropdownMenu.Trigger, { asChild: true }, slots.default),
      vue.h(DropdownMenu.Content, () => props.items.flat().map(renderItem)),
    ])
  },
})

function app(loader: () => Promise<vue.Component>) {
  const app = vue.createSSRApp(Header)
    .component("UFieldGroup", vue.defineComponent({ setup: (_, { attrs, slots }) => () => vue.h("div", attrs, slots.default?.()) }))
    .component("UButton", vue.defineComponent({ setup: (_, { attrs, slots }) => () => vue.h("button", attrs, slots.default?.()) }))
    .component("LazyUDropdownMenu", createLazyIdleComponent("test-menu", loader))
  app.config.globalProperties.withDocsTheme = evaluate(
    readFileSync(resolve(import.meta.dirname, "../runtime/app/composables/docs-theme.ts"), "utf8"),
    {
      "#docs/theme": { __esModule: true, default: { ui: {}, props: {} } },
      "../utils/docs-theme": { resolveDocsTheme },
    },
  ).withDocsTheme
  return app
}

const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
  idleCallbacks.length = 0
  menuMounted.mockClear()
  addToast.mockClear()
  fetchMarkdown.mockClear()
  vi.restoreAllMocks()
})

async function mount(mcp: DocsPublicConfig["mcp"] = false) {
  useDocsConfig.mockReturnValue({ site, appBase: "/portal/", mcp })
  const container = document.createElement("div")
  container.innerHTML = await renderToString(app(async () => Menu))
  document.body.append(container)
  const chunk = Promise.withResolvers<vue.Component>()
  const load = vi.fn(() => chunk.promise)
  const client = app(load)
  client.mount(container)
  cleanups.push(() => { client.unmount(); container.remove() })
  await vi.waitFor(() => expect(idleCallbacks).toHaveLength(1))
  const items = () => [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  return { container, chunk, load, items, trigger: container.querySelector<HTMLButtonElement>('[aria-label="More page actions"]')! }
}

it.each(["click", "touch", "Enter", " ", "ArrowDown"])("preserves the first %s before idle hydration and chunk loading", async (activation) => {
  const { container, chunk, load, trigger } = await mount()
  expect(load).not.toHaveBeenCalled()
  trigger.dispatchEvent(activation === "click" || activation === "touch"
    ? new PointerEvent("click", { pointerType: activation === "touch" ? "touch" : "mouse", bubbles: true, cancelable: true })
    : new KeyboardEvent("keydown", { key: activation, bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  expect(container.querySelector('[role="menu"]')).toBeNull()
  chunk.resolve(Menu)
  await vi.waitFor(() => expect(container.querySelector('[role="menu"]')).not.toBeNull())
  container.querySelector<HTMLButtonElement>('[aria-label="More page actions"]')!.click()
  await vi.waitFor(() => expect(container.querySelector('[role="menu"]')).toBeNull())
})

it("opens MCP setup with the keyboard and returns focus to the parent item", async () => {
  const { trigger, chunk, container, items } = await mount(server)
  const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
  trigger.focus()
  press("ArrowDown")
  chunk.resolve(Menu)
  await vi.waitFor(() => expect(items().map(item => item.textContent)).toEqual([
    "View as Markdown", "Copy Markdown URL", "Open in ChatGPT", "Open in Claude", "Set up MCP",
  ]))
  const links = (menu: Element) => [...menu.querySelectorAll("a")].map(link => link.getAttribute("href"))
  expect(links(container)).toEqual([page.markdownPath, page.chatGptUrl, page.claudeUrl])
  const setup = items().at(-1)!
  press("End")
  await vi.waitFor(() => expect(document.activeElement).toBe(setup))
  press("ArrowRight")
  await vi.waitFor(() => expect(container.querySelectorAll('[role="menu"]')[1]?.contains(document.activeElement)).toBe(true))
  const install = navigation.docsMcpInstallLinks(server)
  expect(links(container.querySelectorAll('[role="menu"]')[1]!)).toEqual([install.cursor, install.vscode, server.guide])
  press("Home")
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Copy MCP server URL"))
  press("ArrowLeft")
  await vi.waitFor(() => expect(document.activeElement).toBe(setup))
  press("Escape")
  await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector('[aria-label="More page actions"]')))
})

it("opens MCP setup on tap and omits the guide when none is configured", async () => {
  const { trigger, chunk, items } = await mount({ ...server, guide: null })
  const tap = (item: HTMLElement) => item.dispatchEvent(new PointerEvent("click", { pointerType: "touch", bubbles: true, cancelable: true }))
  tap(trigger)
  chunk.resolve(Menu)
  await vi.waitFor(() => expect(items()).toHaveLength(5))
  tap(items().at(-1)!)
  await vi.waitFor(() => expect(items().slice(5).map(item => item.textContent)).toEqual([
    "Copy MCP server URL", "Add to Cursor", "Add to VS Code",
  ]))
  tap(items()[5]!)
  await vi.waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ title: "MCP server URL copied" })))
  expect(await navigator.clipboard.readText()).toBe(server.url)
})

it("preserves a click while the idle-started chunk is still loading", async () => {
  const { container, chunk, load, trigger } = await mount()
  idleCallbacks[0]!()
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  trigger.click()
  await vue.nextTick()
  chunk.resolve(Menu)
  await vi.waitFor(() => expect(container.querySelector('[role="menu"]')).not.toBeNull())
})

it("leaves a fully hydrated menu closed until its trigger is activated", async () => {
  const { container, chunk, load, trigger } = await mount()
  idleCallbacks[0]!()
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  chunk.resolve(Menu)
  await vi.waitFor(() => expect(menuMounted).toHaveBeenCalledOnce())
  expect(container.querySelector('[role="menu"]')).toBeNull()
  trigger.click()
  await vi.waitFor(() => expect(container.querySelector('[role="menu"]')).not.toBeNull())
})

it("copies the local page without loading the menu", async () => {
  const { container, load } = await mount()
  fetchMarkdown.mockResolvedValueOnce("# Page")
  const copy = container.querySelector<HTMLButtonElement>('[aria-label="Copy page as Markdown"]')!
  copy.click()
  await vi.waitFor(() => expect(copy.hasAttribute("data-copied")).toBe(true))
  expect(await navigator.clipboard.readText()).toBe("# Page")
  expect(fetchMarkdown).toHaveBeenCalledWith(page.markdownPath, { responseType: "text" })
  expect(load).not.toHaveBeenCalled()
})

it("offers the local Markdown when the clipboard blocks Copy page", async () => {
  const { container } = await mount()
  fetchMarkdown.mockResolvedValueOnce("# Page")
  vi.spyOn(navigator.clipboard, "write").mockRejectedValue(new Error("Blocked"))
  container.querySelector<HTMLButtonElement>('[aria-label="Copy page as Markdown"]')!.click()
  await vi.waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
    actions: [expect.objectContaining({ label: "View as Markdown", to: page.markdownPath, external: true })],
  })))
})

it("keeps the canonical URL available for manual copy when the clipboard is blocked", async () => {
  const { items, trigger, chunk } = await mount()
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Blocked"))
  trigger.click()
  chunk.resolve(Menu)
  await vi.waitFor(() => expect(items()).toHaveLength(4))
  items().find(item => item.textContent === "Copy Markdown URL")!.click()
  await vi.waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ description: page.markdownUrl, duration: 0 })))
  expect(write).toHaveBeenCalledWith(page.markdownUrl)
})
