// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { assert, expect, it, onTestFinished, vi } from "vitest"

import { parseConsoleNavigation, seedConsoleNavigation } from "../src/console/runtime/client/sections"
import ConsoleDashboardPanel from "../src/console/runtime/components/console-dashboard-panel.vue"
import ConsoleDefinitions from "../src/console/runtime/components/console-definitions.vue"
import { stubConsoleRpc } from "./support/console-fetch"

it("shows a catalog failure in the page and loads the definitions on Try again", async () => {
  seedConsoleNavigation("/sections", parseConsoleNavigation({ sections: ["workflows"] }))
  const calls = stubConsoleRpc(
    { ok: false, code: "STORAGE_ERROR", message: "Storage unavailable", status: 503 },
    { ok: true, value: {
      section: "workflows", kind: "definition-catalog",
      definitions: [{ name: "digest", file: "server/workflows/digest.ts", source: "static", fields: [] }],
    } },
  )
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/workflows", component: {} }] })
  await router.push("/workflows")
  const wrapper = mount(ConsoleDefinitions, {
    global: {
      plugins: [router],
      stubs: { Icon: true, ConsoleSearch: true, ConsolePageHeader: true },
    },
    props: {
      agentsBase: "/agents",
      definitionsBase: "/_vitehub/api/definitions",
      details: { description: "Inspect Workflow Definitions.", icon: "i-lucide-git-branch", id: "workflows", label: "Workflows", view: { kind: "definition-catalog", notice: "" } },
      kvBase: "/kv",
      searchBase: "/search",
      sectionsBase: "/sections",
    },
  })
  onTestFinished(() => wrapper.unmount())

  const page = wrapper.getComponent(ConsoleDashboardPanel)
  await vi.waitFor(() => expect(page.text()).toContain("Couldn't load Workflows"))
  const alert = page.get('[role="alert"][data-slot="empty"]')
  expect(alert.text()).toContain("Storage unavailable")
  expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
  expect(wrapper.findAll("[data-slot=empty]")).toHaveLength(1)
  const retry = alert.findAll("button").find(button => button.text() === "Try again")
  assert.isDefined(retry, "The page must offer Try again for a 503")
  await retry.trigger("click")
  await vi.waitFor(() => expect(page.text()).toContain("server/workflows/digest.ts"))
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  const request = { operation: "definitions.list", input: { section: "workflows" } }
  expect(calls).toEqual([request, request])
})
