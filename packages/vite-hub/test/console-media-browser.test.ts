// @vitest-environment happy-dom
import type { Window } from "happy-dom"
import { createApp, defineComponent, h } from "vue"
import { afterEach, expect, it, vi } from "vitest"

import ConsoleMediaBrowser from "../src/console/runtime/components/console-media-browser.vue"
import { consoleBlobMediaFile, createConsoleBlobMediaClient } from "../src/console/runtime/client/blob-media"
import { createConsoleMediaClient, type ConsoleMediaClient } from "../src/console/runtime/client/media-library"

import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { buttonLabel } from "./console-button"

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
afterEach(() => {
  cleanup?.()
  vi.unstubAllGlobals()
})

function mountBrowser(client: ConsoleMediaClient, mode: "page" | "picker", selected: string[] = []) {
  const app = createApp(ConsoleMediaBrowser, { client, mode, selected, defaultView: "grid" })
  for (const name of ["UAlert", "UIcon", "UPopover", "UTooltip"]) app.component(name, slot)
  app.component("UButton", button)
  app.component("UTabs", tabs)
  const { document } = globalThis as unknown as Pick<Window, "document">
  const container = document.createElement("div")
  document.body.append(container)
  cleanup = () => { app.unmount(); container.remove() }
  app.mount(container)
  return container
}

it.each([
  { content: false, readOnly: false },
  { content: false, readOnly: true },
  { content: true, readOnly: false },
])("shows supported actions for %j", async ({ content, readOnly }) => {
  const object = { pathname: "one.txt", uploadedAt: "2026-10-15T11:00:00Z", metadata: {}, size: 3 }
  const listing = { cursor: null, folders: ["images"], hasMore: false, store: "default" }
  const value = content
    ? { ...listing, access: { manage: true, read: true, write: true }, folder: "", items: [consoleBlobMediaFile(object)], served: null }
    : { ...listing, items: [object], stores: ["default"] }
  const calls: ReturnType<typeof operationRpcRequest>[] = []
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    calls.push(operationRpcRequest(init.body))
    return operationRpcResponse(init.body, { ok: true, value })
  })
  const client = content ? createConsoleMediaClient("/_vitehub/api/media", "content") : createConsoleBlobMediaClient("/_vitehub/api/blob", { readOnly, store: "default" })
  const container = mountBrowser(client, "page", ["one.txt"])
  await vi.waitFor(() => expect(container.textContent).toContain("one.txt"))
  expect(calls).toMatchObject([content
    ? { operation: "media.action", input: { action: "list", section: "content" } }
    : { operation: "blob.list", input: { folded: true, store: "default" } }])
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
  const object = { pathname: "one.png", uploadedAt: "2026-10-15T11:00:00Z", metadata: {}, size: 3 }
  const value = { cursor: null, items: [object], folders: [], store: "default", stores: ["default"] }
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => operationRpcResponse(init.body, { ok: true, value }))
  const client = createConsoleBlobMediaClient("/_vitehub/api/blob", { readOnly: true, store: "default" })
  const container = mountBrowser(client, "picker", ["one.png"])
  await vi.waitFor(() => expect(container.querySelector(".vitehub-media-tile__button")).not.toBeNull())
  expect(container.querySelector('[role="listbox"], [role="option"]')).toBeNull()
  expect(container.querySelector(".vitehub-media-tile__button")?.getAttribute("aria-pressed")).toBe("true")
})

it.each([
  { status: 401, buttons: ["Sign in again", "Read the docs"] },
  { status: 503, buttons: ["Try again", "Read the docs"] },
])("shows a $status load failure as the Console state", async ({ status, buttons }) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status }))
  const client = createConsoleBlobMediaClient("/_vitehub/api/blob", { readOnly: true, store: "default" })
  const container = mountBrowser(client, "page")
  await vi.waitFor(() => expect(container.querySelector("[role=alert]")?.textContent).toContain("Could not load files"))
  const alert = container.querySelector("[role=alert]")!
  expect([...alert.querySelectorAll("[data-slot=button]")].map(buttonLabel).slice(0, 2)).toEqual(buttons)
})
