import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

import { expect, it } from "vitest"
import { createMemoryHistory, createRouter } from "vue-router"

import { consoleSectionRouteName, describeConsoleSectionRoutes } from "../src/console/runtime/sections"

it("replaces stored descriptors and document pages in the active route", async () => {
  const component = {}
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ name: "vitehub-console", path: "/", component }],
  })
  const source = readFileSync(new URL("../src/console/runtime/client/main.js", import.meta.url), "utf8")
  const paths = source.slice(source.indexOf("const sectionsBase ="), source.indexOf("const router = createRouter("))
  const start = source.indexOf("const contributedRoutes")
  const end = source.indexOf("subscribeConsoleNavigation(sectionsBase, addContributedRoutes);")
  const addRoutes = runInNewContext(`${paths}\n${source.slice(start, end)}\naddContributedRoutes`, {
    router, consoleSectionRouteName, describeConsoleSectionRoutes,
    ConsoleAuth: component, ConsoleDocuments: component,
    ConsoleOperationView: component, ConsoleDefinitions: component,
    ConsoleAnalytics: component, ConsoleWebhooks: component, consoleSectionsPath: "/sections",
  })
  const apply = (details: object) => addRoutes({ sections: ["inventory"], contributions: { inventory: details } })
  apply({ id: "inventory", label: "Inventory", view: { kind: "operation-view", operation: "inventory.old" } })
  await router.push("/inventory?sort=name#row")
  apply({ id: "inventory", label: "Inventory", view: { kind: "operation-view", operation: "inventory.new" } })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(router.currentRoute.value.fullPath).toBe("/inventory?sort=name#row")
  expect(router.currentRoute.value.matched[0]!.props.default).toMatchObject({
    details: { view: { operation: "inventory.new" } },
  })
  apply({ id: "inventory", label: "Inventory", view: { kind: "document-editor" }, pages: [{ id: "old", label: "Old" }] })
  await router.push("/inventory/-/old")
  apply({ id: "inventory", label: "Inventory", view: { kind: "document-editor" }, pages: [{ id: "new", label: "New" }] })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(router.hasRoute("vitehub-console-inventory--old")).toBe(false)
  expect(router.resolve("/inventory/-/new").meta.consolePage).toBe("new")
  expect(router.currentRoute.value.name).toBe("vitehub-console")
  apply({ id: "inventory", label: "Inventory", view: { kind: "analytics" } })
  expect(router.hasRoute("vitehub-console-inventory")).toBe(true)
  addRoutes({ sections: [], contributions: {} })
  expect(router.hasRoute("vitehub-console-inventory")).toBe(false)
})
