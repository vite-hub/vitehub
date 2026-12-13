// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { expect, it, onTestFinished, vi } from "vitest"

import Database from "../src/console/runtime/components/console-database.vue"
import { stubConsoleRpc } from "./support/console-fetch"

function page(search: string, offset: number) {
  return {
    database: "main", databases: ["main"], direction: "asc", limit: 50, offset, search,
    table: "users", total: offset + 1, relationships: [],
    tables: [{ name: "users", columns: [{ key: "name", name: "name", type: "text" }] }],
    rows: [{ name: { kind: "text", value: search } }],
  }
}

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { name: "vitehub-console-databases", path: "/databases/:database/:table", component: {} },
  ] })
  await router.push("/databases/main/users?q=Ada&offset=50")
  const wrapper = mount(Database, {
    props: {
      agentsBase: "/agents", databaseBase: "/_vitehub/api/database", definitionsBase: "/definitions",
      kvBase: "/kv", searchBase: "/search", sectionsBase: "/sections", view: "data",
    },
    global: { plugins: [router], stubs: {
      Icon: true, ConsoleSearch: true, ConsoleDashboardSidebar: true, ConsoleDialog: true,
      ConsolePageHeader: true, ConsoleSelect: true, ConsoleTooltip: true,
    } },
  })
  onTestFinished(() => wrapper.unmount())
  await vi.waitFor(() => expect(wrapper.get("td").text()).toBe("Ada"))
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  return { wrapper, router, input: wrapper.get('input[aria-label="Filter rows"]') }
}

it("requests only the new filter on page two and restores the old page with Back", async () => {
  const calls = stubConsoleRpc(
    { ok: true, value: page("Ada", 50) },
    { ok: true, value: page("Grace", 0) },
    { ok: true, value: page("Ada", 50) },
  )
  const { wrapper, router, input } = await mountPage()
  await input.setValue("G")
  await flushPromises()
  await vi.advanceTimersByTimeAsync(150)
  await input.setValue("Grace")
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ q: "Grace" })
  await vi.advanceTimersByTimeAsync(249)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  await flushPromises()
  expect(calls).toHaveLength(2)
  expect(calls[1]?.input).toMatchObject({ search: "Grace", offset: 0 })
  expect(wrapper.get("td").text()).toBe("Grace")

  router.back()
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ q: "Ada", offset: "50" })
  await vi.advanceTimersByTimeAsync(250)
  expect(calls.slice(2)).toEqual([calls[0]])
  expect(wrapper.get("td").text()).toBe("Ada")
})

it("sorts with the current filter and cancels the queued search", async () => {
  const calls = stubConsoleRpc({ ok: true, value: page("Ada", 50) }, { ok: true, value: page("Grace", 0) })
  const { wrapper, input } = await mountPage()
  await input.setValue("Grace")
  await flushPromises()
  await wrapper.get("th button").trigger("click")
  await flushPromises()
  expect(calls[1]?.input).toMatchObject({ search: "Grace", offset: 0, sort: "name" })
  await vi.advanceTimersByTimeAsync(250)
  expect(calls).toHaveLength(2)
  expect(wrapper.get("td").text()).toBe("Grace")
})
