import { describe, expect, it } from "vitest"

import { capabilityInspectionSpecComponents, checkConsoleViewSpec, parseConsoleViewSpec } from "../src/console-view-spec.ts"
import { assertConsoleSectionOperations, collectOperationConsoleSections, consoleSectionOperationProblem } from "../src/operation-console-sections.ts"

import type { CollectedConsoleSection, ConsoleSectionOperationSource } from "../src/operation-console-sections.ts"

const detailSpec = {
  elements: {
    events: { children: ["event"], props: { title: "Events" }, repeat: { key: "id", statePath: "/events" }, type: "Section" },
    event: { props: { label: { $item: "/label" }, value: { $item: "/at" } }, type: "KeyValue" },
    root: { children: ["summary", "events"], props: {}, type: "Stack" },
    summary: { props: { text: { $state: "/summary" } }, type: "Text" },
  },
  root: "root",
}

function reportsSection(view: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) {
  return {
    description: "Reports that the fixture plugin generated.",
    icon: "i-lucide-file-text",
    id: "reports",
    label: "Reports",
    view: {
      columns: [{ key: "title", label: "Title" }, { format: "status", key: "state", label: "State", tones: { failed: "error" } }],
      detail: { kind: "spec", operation: "reports.get", spec: detailSpec, version: 1 },
      kind: "operation-view",
      notice: "Reports come from the fixture store.",
      operation: "reports.list",
      ...view,
    },
    ...fields,
  }
}

function plugin(name: string, consoleSections: unknown) {
  return { name, vitehub: { consoleSections } }
}

const notReserved = () => false

async function collect(sections: unknown, reserved: (id: string) => boolean = notReserved) {
  return await collectOperationConsoleSections([plugin("fixture-reports", sections)], reserved)
}

describe("collectOperationConsoleSections", () => {
  it("collects a read-only section with a spec detail, from a list or a factory", async () => {
    const expected = [{ plugin: "fixture-reports", section: reportsSection() }]
    expect(await collect([reportsSection()])).toEqual(expected)
    expect(await collect(async () => [reportsSection()])).toEqual(expected)
    expect(await collect(() => undefined)).toEqual([])
  })

  it("keeps the entries layout for plain columns without a detail panel", async () => {
    const view = { columns: [{ key: "title", label: "Title" }], layout: "entries" }
    expect(await collect([reportsSection({ ...view, detail: undefined })])).toMatchObject([{ section: { view } }])
    await expect(collect([reportsSection(view)])).rejects.toThrow("no detail panel")
    await expect(collect([reportsSection({ layout: "entries", detail: undefined })])).rejects.toThrow("plain columns")
    await expect(collect([reportsSection({ layout: "other" })])).rejects.toThrow("layout")
  })

  it("does not grant a section the operations of another plugin with the same name", async () => {
    const other = { name: "fixture-reports", vitehub: { operations: [{ module: "other/operations" }] } }
    await expect(collectOperationConsoleSections([plugin(other.name, [reportsSection()]), other], notReserved)).rejects.toThrow("same name")
  })

  it("counts the same section of two instances of one plugin once, and sorts by id", async () => {
    const audits = reportsSection({ detail: undefined, operation: "audits.list" }, { id: "audits", label: "Audits" })
    const collected = await collectOperationConsoleSections([plugin("fixture-reports", [reportsSection(), audits]), plugin("fixture-reports", [reportsSection()])], notReserved)
    expect(collected.map(entry => entry.section.id)).toEqual(["audits", "reports"])
  })

  it.each([
    ["a reserved id", reportsSection(), "belongs to ViteHub"],
    ["an id that is not a route segment", reportsSection({}, { id: "Reports" }), "lowercase route segment"],
    ["an unknown field", reportsSection({}, { pages: [] }), "sets `pages`"],
    ["actions", reportsSection({ actions: [{ input: {}, label: "Delete", operation: "reports.delete" }] }), "sets `actions`"],
    ["a link", reportsSection({ link: { template: "/reports/{id}" } }), "sets `link`"],
    ["filters", reportsSection({ filters: [] }), "sets `filters`"],
    ["a switch column", reportsSection({ columns: [{ format: "switch", key: "enabled", label: "On", switch: { input: {}, operation: "reports.set" } }] }), "sets `switch`"],
    ["a comment thread", reportsSection({ detail: { kind: "comment-thread" } }), "has the kind \"comment-thread\""],
    ["an unknown detail version", reportsSection({ detail: { kind: "spec", operation: "reports.get", spec: detailSpec, version: 2 } }), "has the version 2"],
    ["a Tools element", reportsSection({ detail: { kind: "spec", operation: "reports.get", spec: { elements: { root: { props: { names: [] }, type: "Tools" } }, root: "root" }, version: 1 } }), "has the type \"Tools\""],
    ["an operation of another namespace", reportsSection({ operation: "audits.list" }), "named \"reports.<verb>\""],
    ["a detail operation of another namespace", reportsSection({ detail: { kind: "spec", operation: "audits.get", spec: detailSpec, version: 1 } }), "`view.detail.operation`"],
    ["an icon that is not a class name", reportsSection({}, { icon: "<svg/>" }), "ViteHub or Lucide class name"],
    ["an icon set outside the Console bundle", reportsSection({}, { icon: "i-other-file" }), "ViteHub or Lucide class name"],
  ])("refuses %s", async (_case, section, problem) => {
    const reserved = (id: string) => _case === "a reserved id" && id === "reports"
    await expect(collect([section], reserved)).rejects.toMatchObject({ code: "INTERNAL_CONSOLE_SECTION_INVALID", message: expect.stringContaining(problem) })
  })

  it("refuses a section id that two plugins declare, and a value that is not a list", async () => {
    await expect(collectOperationConsoleSections([plugin("fixture-reports", [reportsSection()]), plugin("fixture-other", [reportsSection()])], notReserved))
      .rejects.toThrow("the plugin \"fixture-reports\" declares it too")
    await expect(collect({ id: "reports" })).rejects.toThrow("must be a list of sections")
  })
})

describe("consoleSectionOperationProblem", () => {
  const entry: CollectedConsoleSection = { plugin: "fixture-reports", section: reportsSection() as CollectedConsoleSection["section"] }
  const read = (name: string, fields: Partial<ConsoleSectionOperationSource["operations"][number]> = {}) => ({ kind: "read" as const, name, section: "reports", ...fields })
  const own = (...operations: ConsoleSectionOperationSource["operations"]) => ({ operations, plugin: "fixture-reports" })

  it("grants the component and the list together, only to the same plugin", async () => {
    const view = { kind: "component", component: "reports.ui", operation: "reports.list", notice: "Weekly." }
    const [section] = await collect([{ ...reportsSection(), view }])
    expect(section?.section.view).toEqual({ ...view, kind: "operation-view", columns: [] })
    expect(consoleSectionOperationProblem(section!, [own(read("reports.list"), read("reports.ui"))])).toBeUndefined()
    expect(consoleSectionOperationProblem(section!, [own(read("reports.list"))])).toContain("reports.ui")
    expect(consoleSectionOperationProblem(section!, [own(read("reports.list"), read("reports.ui", { kind: "write" }))])).toContain("write")
    for (const change of [{ component: "other.ui" }, { component: view.operation }, { actions: [] }, { detail: {} }]) {
      await expect(collect([{ ...reportsSection(), view: { ...view, ...change } }])).rejects.toMatchObject({ code: "INTERNAL_CONSOLE_SECTION_INVALID" })
    }
  })

  it("accepts read operations of the same plugin in the section", () => {
    expect(consoleSectionOperationProblem(entry, [own(read("reports.list"), read("reports.get"))])).toBeUndefined()
  })

  it.each([
    ["a missing detail operation", [own(read("reports.list"))], "\"reports.get\", which no operation of the plugin defines"],
    ["a write", [own(read("reports.list"), read("reports.get", { kind: "write" }))], "is a `write` operation"],
    ["another section", [own(read("reports.list", { section: "audits" }), read("reports.get"))], "needs `section: \"reports\"`"],
    ["invoke", [own(read("reports.list", { invoke: true }), read("reports.get"))], "runs app code with `invoke`"],
    ["an operation of another plugin", [own(read("reports.list")), { operations: [read("reports.get")], plugin: "fixture-other" }], "the plugin \"fixture-other\" defines"],
    ["an app operation in the section", [own(read("reports.list"), read("reports.get")), { operations: [read("reports.purge", { kind: "write" })] }], "the app has the operation \"reports.purge\""],
  ])("refuses %s", (_case, sources, problem) => {
    expect(consoleSectionOperationProblem(entry, sources)).toContain(problem)
    expect(() => assertConsoleSectionOperations([entry], sources)).toThrow(expect.objectContaining({ code: "INTERNAL_CONSOLE_SECTION_INVALID" }))
  })

  it("leaves a missing operation to the server when some modules did not load", () => {
    expect(consoleSectionOperationProblem(entry, [own(read("reports.list"))], false)).toBeUndefined()
    expect(consoleSectionOperationProblem(entry, [own(read("reports.list", { kind: "write" }))], false)).toContain("is a `write` operation")
  })
})

describe("checkConsoleViewSpec", () => {
  it("returns a copy without unknown fields of a valid spec", () => {
    expect(parseConsoleViewSpec(detailSpec)).toEqual(detailSpec)
  })

  it.each([
    ["an empty root", { elements: { "": { props: {}, type: "Stack" } }, root: "" }],
    ["an event handler", { elements: { root: { on: { press: { action: "delete" } }, props: {}, type: "Stack" } }, root: "root" }],
    ["a visibility condition", { elements: { root: { props: {}, type: "Stack", visible: { $state: "/open" } } }, root: "root" }],
    ["an unknown prop", { elements: { root: { props: { href: "https://example.com" }, type: "Text" } }, root: "root" }],
    ["an unknown binding", { elements: { root: { props: { text: { $cond: "/x" } }, type: "Text" } }, root: "root" }],
    ["a cycle", { elements: { a: { children: ["b"], props: {}, type: "Stack" }, b: { children: ["a"], props: {}, type: "Stack" } }, root: "a" }],
    ["a missing child", { elements: { root: { children: ["gone"], props: {}, type: "Stack" } }, root: "root" }],
    ["an unsafe id", JSON.parse("{\"elements\":{\"__proto__\":{\"props\":{},\"type\":\"Stack\"}},\"root\":\"__proto__\"}")],
  ])("refuses %s", (_case, spec) => {
    expect(checkConsoleViewSpec(spec).ok).toBe(false)
  })

  it.each([20, 21])("counts the root in the depth of a %i-level spec", (depth) => {
    const elements = Object.fromEntries(Array.from({ length: depth }, (_, index) =>
      [String(index), { type: "Stack", props: {}, children: index + 1 < depth ? [String(index + 1)] : [] }]))
    expect(checkConsoleViewSpec({ elements, root: "0" }).ok).toBe(depth === 20)
  })

  it("refuses more than 128 elements", () => {
    const children = Array.from({ length: 128 }, (_, index) => `text${index}`)
    const elements = Object.fromEntries([["root", { children, props: {}, type: "Stack" }], ...children.map(id => [id, { props: { text: id }, type: "Text" }])])
    expect(checkConsoleViewSpec({ elements, root: "root" }).ok).toBe(false)
  })

  it("allows Tools only for capability inspection", () => {
    const spec = { elements: { root: { props: { names: ["search"] }, type: "Tools" } }, root: "root" }
    expect(checkConsoleViewSpec(spec).ok).toBe(false)
    expect(checkConsoleViewSpec(spec, capabilityInspectionSpecComponents).ok).toBe(true)
  })
})
