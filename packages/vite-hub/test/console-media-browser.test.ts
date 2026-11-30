// @vitest-environment happy-dom
import type { Window } from "happy-dom"
import { createApp, defineComponent, h } from "vue"
import { afterEach, expect, it, vi } from "vitest"

import ConsoleMediaBrowser from "../src/console/runtime/components/console-media-browser.vue"
import { consoleBlobMediaFile, createConsoleBlobMediaClient } from "../src/console/runtime/client/blob-media"
import { createConsoleMediaClient } from "../src/console/runtime/client/media-library"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", async importOriginal => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/request")>(),
  requestConsole: mocks.request,
}))
vi.mock("../src/console/runtime/components/console-menu.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({
    props: ["items"],
    setup: (props, { slots }) => () => h("div", [slots.default?.({ open: false }), ...props.items.flat().map((item: { label: string }) => h("span", item.label))]),
  }) }
})

const slot = defineComponent({ setup: (_props, { slots }) => () => h("div", slots.default?.()) })
const button = defineComponent({
  props: ["label"],
  setup: (props, { slots }) => () => h("button", props.label ?? slots.default?.()),
})

const tabs = defineComponent({
  props: ["items"],
  setup: (props, { slots }) => () => h("div", { role: "tablist" }, props.items.map((item: { label: string }) => h("button", { role: "tab" }, slots.default?.({ item }) ?? item.label))),
})

let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.(); mocks.request.mockReset() })

it.each([
  { content: false, readOnly: false },
  { content: false, readOnly: true },
  { content: true, readOnly: false },
])("shows supported actions for %j", async ({ content, readOnly }) => {
  const object = { pathname: "one.txt", uploadedAt: "2026-10-15T11:00:00Z", customMetadata: {}, httpMetadata: {}, size: 3 }
  const listing = { folders: ["images"], hasMore: false, store: "default" }
  mocks.request.mockResolvedValue(content
    ? { ...listing, access: { manage: true, read: true, write: true }, folder: "", items: [consoleBlobMediaFile(object)], served: null }
    : { ...listing, blobs: [object], stores: ["default"] })
  const client = content ? createConsoleMediaClient("/media", "content") : createConsoleBlobMediaClient("/blob", { readOnly, store: "default" })
  const app = createApp(ConsoleMediaBrowser, { client, mode: "page", selected: ["one.txt"] })
  for (const name of ["UAlert", "UCheckbox", "UEmpty", "UIcon", "UInput", "UPopover", "USelect", "USkeleton", "UTooltip"]) app.component(name, slot)
  app.component("UButton", button)
  app.component("UTabs", tabs)
  // SAFETY: This test runs in happy-dom, whose window is the global scope.
  const { document } = globalThis as unknown as Pick<Window, "document">
  const container = document.createElement("div")
  document.body.append(container)
  cleanup = () => { app.unmount(); container.remove() }
  app.mount(container)
  await vi.waitFor(() => expect(container.textContent).toContain("one.txt"))
  const text = container.textContent
  expect(Boolean(container.querySelector('[aria-label="New folder"]'))).toBe(content)
  expect(text?.includes("Rename or move")).toBe(content)
  expect(text?.includes("Move…")).toBe(content)
  expect(text?.includes("Delete folder")).toBe(content)
  expect(Boolean(container.querySelector('[aria-label="Actions for folder images"]'))).toBe(content)
  expect(text?.includes("Upload")).toBe(!readOnly)
  expect(text?.includes("Delete")).toBe(!readOnly)
})

it("shows the grid as a list of controls and exposes the picked file", async () => {
  const object = { pathname: "one.png", uploadedAt: "2026-10-15T11:00:00Z", customMetadata: {}, httpMetadata: { contentType: "image/png" }, size: 3 }
  mocks.request.mockResolvedValue({ blobs: [object], folders: [], hasMore: false, store: "default", stores: ["default"] })
  const client = createConsoleBlobMediaClient("/blob", { readOnly: true, store: "default" })
  const app = createApp(ConsoleMediaBrowser, { client, defaultView: "grid", mode: "picker", selected: ["one.png"] })
  for (const name of ["UAlert", "UCheckbox", "UEmpty", "UIcon", "UInput", "UPopover", "USelect", "USkeleton", "UTooltip"]) app.component(name, slot)
  app.component("UButton", button)
  app.component("UTabs", tabs)
  // SAFETY: This test runs in happy-dom, whose window is the global scope.
  const { document } = globalThis as unknown as Pick<Window, "document">
  const container = document.createElement("div")
  document.body.append(container)
  cleanup = () => { app.unmount(); container.remove() }
  app.mount(container)
  await vi.waitFor(() => expect(container.querySelector(".vitehub-media-tile__button")).not.toBeNull())
  // A listbox option cannot hold the tile's button and checkbox, so the grid is a plain list.
  expect(container.querySelector('[role="listbox"], [role="option"]')).toBeNull()
  expect(container.querySelector(".vitehub-media-tile__button")?.getAttribute("aria-pressed")).toBe("true")
})
