import { describe, expectTypeOf, it } from "vitest"

import type { OperationConsoleSection, OperationConsoleSections, OperationContributingPlugin } from "@vite-hub/runtime/operations"

const reports = {
  description: "Reports that the fixture plugin generated.",
  icon: "i-lucide-file-text",
  id: "reports",
  label: "Reports",
  view: {
    columns: [{ key: "title", label: "Title" }, { format: "status", key: "state", label: "State", tones: { failed: "error" } }],
    detail: {
      kind: "spec",
      operation: "reports.get",
      spec: {
        elements: {
          root: { children: ["summary"], props: {}, type: "Stack" },
          summary: { props: { text: { $state: "/summary" } }, type: "Text" },
        },
        root: "root",
      },
      version: 1,
    },
    kind: "operation-view",
    notice: "Reports come from the fixture store.",
    operation: "reports.list",
  },
} satisfies OperationConsoleSection

describe("plugin Console section types", () => {
  it("accepts a list or a factory next to operations", () => {
    const plugin = { name: "fixture-reports", vitehub: { consoleSections: [reports], operations: [] } } satisfies OperationContributingPlugin
    const factory: OperationConsoleSections = async () => [reports]
    expectTypeOf(plugin.vitehub.consoleSections).toExtend<OperationConsoleSections>()
    expectTypeOf(factory).toExtend<OperationConsoleSections>()
  })

  it("refuses writes, links, other details, and other components", () => {
    const view = reports.view
    // @ts-expect-error A plugin section has no actions.
    expectTypeOf({ ...reports, view: { ...view, actions: [] } } satisfies OperationConsoleSection).not.toBeAny()
    // @ts-expect-error A plugin section has no row links.
    expectTypeOf({ ...reports, view: { ...view, link: { template: "/reports/{id}" } } } satisfies OperationConsoleSection).not.toBeAny()
    // @ts-expect-error A plugin column cannot be a switch.
    expectTypeOf({ ...reports, view: { ...view, columns: [{ format: "switch", key: "on", label: "On" }] } } satisfies OperationConsoleSection).not.toBeAny()
    // @ts-expect-error A plugin detail is a spec.
    expectTypeOf({ ...reports, view: { ...view, detail: { kind: "comment-thread" } } } satisfies OperationConsoleSection).not.toBeAny()
    // @ts-expect-error A spec of version 2 does not exist yet.
    expectTypeOf({ ...reports, view: { ...view, detail: { ...view.detail, version: 2 } } } satisfies OperationConsoleSection).not.toBeAny()
    // @ts-expect-error Tools is only for Agent capability inspection.
    expectTypeOf({ ...reports, view: { ...view, detail: { ...view.detail, spec: { elements: { root: { props: {}, type: "Tools" } }, root: "root" } } } } satisfies OperationConsoleSection).not.toBeAny()
  })
})
