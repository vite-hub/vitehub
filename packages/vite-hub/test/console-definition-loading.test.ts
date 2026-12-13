// @vitest-environment happy-dom
import { shallowMount } from "@vue/test-utils"
import { nextTick } from "vue"
import type { DefineComponent } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"
import { describe, expect, it, vi } from "vitest"

import { parseConsoleNavigation, seedConsoleNavigation } from "../src/console/runtime/client/sections"
import Definitions from "../src/console/runtime/components/console-definitions.vue"
import type { ConsoleContributedSection } from "../src/console/runtime/definitions"
import { ButtonStub } from "./console-button"
import { stubConsoleRpc } from "./support/console-fetch"

function pendingResponse() {
  let complete: (value: unknown) => void
  const value = new Promise(resolve => { complete = resolve })
  return { reply: { ok: true as const, value }, complete: complete! }
}

describe("Console definition loading", () => {
  it.each(["definition-catalog", "record-table"] as const)("announces each %s load and follows navigation while waiting", async (kind) => {
    const initial = pendingResponse()
    const refresh = pendingResponse()
    const changed = pendingResponse()
    seedConsoleNavigation("/sections", parseConsoleNavigation({ sections: ["schedules", "queues"] }))
    const calls = stubConsoleRpc(initial.reply, refresh.reply, changed.reply)
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/schedules", component: {} }] })
    const key = kind === "definition-catalog" ? "definition" : "record"
    await router.push({ path: "/schedules", query: { filter: "active" } })
    await router.push({ query: { [key]: "weekly", filter: "active" } })
    await router.push({ query: { [key]: "daily", filter: "active" } })
    const details = (id: string): ConsoleContributedSection => ({
      id, label: id, icon: "i-lucide-list", description: id,
      view: kind === "definition-catalog" ? { kind, notice: "Metadata" } : { kind, notice: "Records", columns: [] },
    })
    const names = ["daily", "weekly"]
    const response = kind === "definition-catalog"
      ? { section: "schedules", kind, definitions: names.map(name => ({ name, file: `server/schedules/${name}.ts`, source: "static", fields: [] })) }
      : { section: "schedules", kind, records: names.map(id => ({ id, cells: {}, fields: [] })) }
    type DefinitionsComponent = DefineComponent<{
      agentsBase: string, definitionsBase: string, details: ConsoleContributedSection,
      kvBase: string, searchBase: string, sectionsBase: string,
    }>
    const wrapper = shallowMount<typeof Definitions, DefinitionsComponent>(Definitions, {
      props: {
        agentsBase: "/agents", definitionsBase: "/_vitehub/api/definitions", kvBase: "/kv",
        searchBase: "/search", sectionsBase: "/sections", details: details("schedules"),
      },
      global: { plugins: [router], stubs: {
        ConsolePageHeader: { template: "<header><slot name='right' /></header>" },
        ConsoleDashboardPanel: { template: "<div><slot /></div>" },
        ConsoleTooltip: { props: ["text"], template: "<slot />" },
        Button: ButtonStub,
        ConsoleDashboardSidebar: { template: "<aside><slot name='header' :collapsed='false' /></aside>" },
        ConsoleDialog: { props: ["open", "description"], template: '<div v-if="open" role="dialog">{{ description }}</div>' },
      } },
    })
    try {
      const status = wrapper.get('[role="status"]')
      expect(status.text()).toBe("")
      expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
      await nextTick()
      expect(status.text()).toBe("Loading…")
      router.back()
      await vi.waitFor(() => expect(router.currentRoute.value.query[key]).toBe("weekly"))
      initial.complete(response)
      await vi.waitFor(() => expect(status.text()).toBe(""))
      if (kind === "definition-catalog") expect(wrapper.get("main header").text()).toContain("weekly.ts")
      else expect(wrapper.get('[role="dialog"]').text()).toBe("weekly")

      await wrapper.get(`button[aria-label="Refresh ${kind === "definition-catalog" ? "definitions" : "records"}"]`).trigger("click")
      expect(status.text()).toBe("Loading…")
      router.back()
      await vi.waitFor(() => expect(router.currentRoute.value.query[key]).toBeUndefined())
      refresh.complete(response)
      await vi.waitFor(() => expect(status.text()).toBe(""))
      if (kind === "definition-catalog") expect(wrapper.get("main header").text()).toContain("daily.ts")
      else expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(router.currentRoute.value.query).toEqual({ filter: "active" })

      await wrapper.setProps({ details: details("queues") })
      expect(status.text()).toBe("Loading…")
      changed.complete({ ...response, section: "queues" })
      await vi.waitFor(() => expect(status.text()).toBe(""))
      expect(wrapper.get('[role="status"]').element).toBe(status.element)
      expect(calls).toEqual(["schedules", "schedules", "queues"].map(section => ({ operation: "definitions.list", input: { section } })))
    }
    finally {
      wrapper.unmount()
    }
  })
})
