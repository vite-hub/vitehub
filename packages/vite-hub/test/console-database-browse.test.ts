// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { defineComponent, h } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"
import { expect, it, onTestFinished, vi } from "vitest"

import ConsoleDatabaseGrid from "../src/console/runtime/components/console-database-grid.vue"
import Database from "../src/console/runtime/components/console-database.vue"
import type { ConsoleMenuItem } from "../src/console/runtime/components/console-overlay"
import { useConsoleToast } from "../src/console/runtime/client/toast"
import { stubConsoleRpc } from "./support/console-fetch"

const names = ["account", "invoices", "members", "orders", "products", "session", "users", "verification"]
const columns = [
  { key: "id", name: "id", type: "integer", primary: true },
  { key: "owner", name: "owner", type: "text", foreignKey: { column: "id", table: "users" } },
  { key: "note", name: "note", type: "text" },
]
const row = {
  id: { kind: "number", value: "7" },
  owner: { kind: "text", value: "user_1" },
  note: { kind: "null", value: "NULL" },
}

function page(input: { offset?: number, rows?: unknown[], search?: string, table?: string, total?: number } = {}) {
  return { ok: true as const, value: {
    database: "main", databases: ["main"], direction: "asc", limit: 50, offset: input.offset ?? 0,
    search: input.search ?? "", table: input.table ?? "orders", total: input.total ?? 1, relationships: [],
    tables: names.map(name => ({ name, columns })), rows: input.rows ?? [row],
  } }
}

const Sidebar = defineComponent({
  name: "ConsoleDashboardSidebar",
  setup: (_, { slots }) => () => h("aside", slots.default?.({ collapsed: false })),
})

async function mountPage(path = "/databases/main/orders") {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { name: "vitehub-console-databases", path: "/databases/:database/:table", component: {} },
  ] })
  await router.push(path)
  const wrapper = mount(Database, {
    attachTo: document.body,
    props: {
      agentsBase: "/agents", databaseBase: "/_vitehub/api/database", definitionsBase: "/definitions",
      kvBase: "/kv", searchBase: "/search", sectionsBase: "/sections", view: "data",
    },
    global: { plugins: [router], stubs: {
      Icon: true, ConsoleSearch: true, ConsoleDashboardSidebar: Sidebar, ConsoleDialog: true, ConsoleSelect: true, ConsoleTooltip: false,
    } },
  })
  onTestFinished(() => wrapper.unmount())
  await vi.waitFor(() => expect(wrapper.find("table").exists()).toBe(true))
  const grid = () => wrapper.getComponent(ConsoleDatabaseGrid).vm as unknown as { cellMenu: (row: number, column?: string) => ConsoleMenuItem[], rows: unknown[] }
  const menu = (column?: string): ConsoleMenuItem[] => grid().cellMenu(0, column)
  return { grid, menu, router, wrapper }
}

function tables(wrapper: Awaited<ReturnType<typeof mountPage>>["wrapper"]): string[] {
  return wrapper.findAll("aside nav .font-mono").map(item => item.text())
}

it("searches the table list and opens the first match with Enter", async () => {
  const calls = stubConsoleRpc(page(), page({ table: "products" }))
  const { router, wrapper } = await mountPage()
  const search = wrapper.get('input[aria-label="Search tables"]')
  expect(tables(wrapper)).toEqual(names)

  await search.setValue("zzz")
  expect(tables(wrapper)).toEqual([])
  expect(wrapper.get("aside nav").text()).toContain("No table matches “zzz”.")

  await search.setValue(" PROD ")
  expect(tables(wrapper)).toEqual(["products"])
  await search.trigger("keydown", { key: "Enter" })
  await flushPromises()
  expect(router.currentRoute.value.params.table).toBe("products")
  expect(calls[1]?.input).toMatchObject({ table: "products" })
})

it("shows no search for a short table list", async () => {
  const short = page()
  short.value.tables = short.value.tables.slice(0, 7)
  stubConsoleRpc(short)
  const { wrapper } = await mountPage()
  expect(wrapper.find('input[aria-label="Search tables"]').exists()).toBe(false)
})

it("clears a filter that matches no row", async () => {
  const calls = stubConsoleRpc(page({ rows: [], search: "zzz", total: 0 }), page())
  const { router, wrapper } = await mountPage("/databases/main/orders?q=zzz")
  expect(wrapper.get("tbody").text()).toContain("No rows match “zzz”.")
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  await wrapper.get("tbody button").trigger("click")
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({})
  await vi.advanceTimersByTimeAsync(250)
  await flushPromises()
  expect(calls[1]?.input).not.toHaveProperty("search")
  expect(wrapper.get("td").text()).toBe("7")
})

it("names the page and returns from a page past the end", async () => {
  const calls = stubConsoleRpc(page({ offset: 500, rows: [], total: 120 }), page({ offset: 0, total: 120 }))
  const { wrapper } = await mountPage("/databases/main/orders?offset=500")
  expect(wrapper.get("footer").text()).not.toContain("Page")
  await wrapper.get("tbody button").trigger("click")
  await flushPromises()
  expect(calls[1]?.input).toMatchObject({ offset: 0 })
  await vi.waitFor(() => expect(wrapper.get("footer").text()).toContain("Page 1 of 3"))
})

it("builds the row menu from the cell under the pointer", async () => {
  const cut = { ...row, owner: { kind: "text", truncated: true, value: "user_1" } }
  stubConsoleRpc(page(), page({ rows: [cut], table: "users" }))
  const { grid, menu, router } = await mountPage()
  const labels = (column?: string) => menu(column).map(item => item.label)
  expect(labels("owner")).toEqual(["View row", "Copy cell", "Copy row as JSON", "Filter by this value", "Open in users"])
  expect(labels("id")).toEqual(["View row", "Copy cell", "Copy row as JSON", "Filter by this value"])
  expect(labels("note")).toEqual(["View row", "Copy row as JSON"])
  expect(labels()).toEqual(["View row", "Copy row as JSON"])

  const copied: string[] = []
  vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => { copied.push(text) } } })
  menu("owner").find(item => item.label === "Copy row as JSON")!.onSelect!(new Event("select"))
  expect(JSON.parse(copied[0]!)).toEqual({ id: 7, owner: "user_1", note: null })

  menu("owner").find(item => item.label === "Open in users")!.onSelect!(new Event("select"))
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe("/databases/main/users?q=user_1")
  await vi.waitFor(() => expect(grid().rows).toEqual([{ id: "7", owner: "user_1…", note: null }]))
  expect(labels("owner")).toEqual(["View row"])
})

it("opens the row menu on a row and leaves the browser menu elsewhere", async () => {
  stubConsoleRpc(page())
  const { wrapper } = await mountPage()
  const onCell = new MouseEvent("contextmenu", { bubbles: true, button: 2, cancelable: true })
  wrapper.findAll("td")[1]!.element.dispatchEvent(onCell)
  await flushPromises()
  expect(onCell.defaultPrevented).toBe(true)
  expect([...document.body.querySelectorAll(".console-menu__item-label")].map(item => item.textContent)).toContain("Open in users")

  const onHeader = new MouseEvent("contextmenu", { bubbles: true, button: 2, cancelable: true })
  wrapper.get("th").element.dispatchEvent(onHeader)
  expect(onHeader.defaultPrevented).toBe(false)

  const onBlank = new MouseEvent("contextmenu", { bubbles: true, button: 2, cancelable: true })
  wrapper.get('[data-slot="database-grid"]').element.dispatchEvent(onBlank)
  expect(onBlank.defaultPrevented).toBe(false)
})

it("drops the table filter when the next database has a short table list", async () => {
  const short = page({ table: "account" })
  short.value.tables = short.value.tables.slice(0, 3)
  stubConsoleRpc(page(), short)
  const { router, wrapper } = await mountPage()
  await wrapper.get('input[aria-label="Search tables"]').setValue("zzz")
  await router.push("/databases/main/account")
  await vi.waitFor(() => expect(tables(wrapper)).toEqual(names.slice(0, 3)))
})

it("says so when the clipboard is missing", async () => {
  stubConsoleRpc(page())
  const { menu } = await mountPage()
  vi.stubGlobal("navigator", {})
  menu("owner").find(item => item.label === "Copy cell")!.onSelect!(new Event("select"))
  await vi.waitFor(() => expect(useConsoleToast().toasts.value.map(toast => toast.title)).toContain("Couldn't copy. Try again."))
})
