import * as v from "valibot"
import { afterEach, describe, expect, it } from "vitest"
import { defineOperation } from "@vite-hub/internal/operations"

import { discoverConsoleBuildCatalog, withConsoleDocumentEditorSections } from "../src/console/build.ts"
import { consoleStateKey } from "../src/console/internal.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDefinitions } from "../src/console/runtime/server/definitions.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { listConsoleSections } from "../src/console/runtime/server/sections.get.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { requestEvent } from "./console-event.ts"
import { consoleAccess } from "./support/console-access.ts"
import { tempDir } from "./support/temp-dir.ts"

import type { AnyOperation, OperationApp, OperationRegistry } from "@vite-hub/internal/operations"
import type { OperationConsoleSection } from "@vite-hub/internal/operation-definition"
import { operationResultOf } from "./support/operation-rpc.ts"

afterEach(() => {
  installConsoleOperations([])
  for (const key of [consoleStateKey, Symbol.for("vitehub.console.access")]) Reflect.deleteProperty(globalThis, key)
})

const reports = [
  { id: "r1", state: "done", summary: "First report", title: "Weekly" },
  { id: "r2", state: "failed", summary: "Second report", title: "Monthly" },
]

const listReports = defineOperation({
  description: "List the reports.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "reports.list",
  run: () => reports.map(({ id, state, title }) => ({ id, state, title })),
})

const getReport = defineOperation({
  description: "Read one report.",
  input: v.strictObject({ id: v.string() }),
  kind: "read",
  mcp: { catalog: true },
  name: "reports.get",
  run: ({ id }) => reports.find(report => report.id === id) ?? null,
})

const deleteReport = defineOperation({
  description: "Delete a report.",
  input: v.strictObject({ id: v.string() }),
  kind: "write",
  mcp: { catalog: true },
  name: "reports.delete",
  report: () => "Deleted the report.",
  run: () => null,
})

type ReportsSection = OperationConsoleSection & { view: Extract<OperationConsoleSection["view"], { kind: "operation-view" }> }

function reportsSection(fields: Partial<ReportsSection> = {}): ReportsSection {
  return {
    description: "Reports that the fixture plugin generated.",
    icon: "i-lucide-file-text",
    id: "reports",
    label: "Reports",
    view: {
      columns: [{ key: "title", label: "Title" }, { format: "status", key: "state", label: "State", tones: { failed: "error" } }],
      detail: {
        kind: "spec",
        operation: "reports.get",
        spec: { elements: { root: { children: ["summary"], props: {}, type: "Stack" }, summary: { props: { text: { $state: "/summary" } }, type: "Text" } }, root: "root" },
        version: 1,
      },
      kind: "operation-view",
      notice: "Reports come from the fixture store.",
      operation: "reports.list",
    },
    ...fields,
  }
}

function reportsPlugin(sections: readonly OperationConsoleSection[] = [reportsSection()], operations: readonly AnyOperation[] = [listReports, getReport]) {
  return {
    name: "fixture-reports",
    vitehub: {
      consoleSections: sections,
      operations: [{ export: "default", load: async () => operations, module: "fixture-reports/operations" }],
    },
  }
}

async function catalogOf(plugins: readonly unknown[]) {
  const root = await tempDir("vitehub-plugin-sections-")
  return await discoverConsoleBuildCatalog({ discoveryRoot: root, plugins, projectRoot: root, sections: ["env"] })
}

async function accessFor(grant: string) {
  installConsoleAccess({ authorize: () => ({ sections: [grant] }), mode: "open" })
  return await consoleAccess(requestEvent(new Request("https://app.example/_vitehub/api/sections")))
}

function app(sections: readonly string[]): OperationApp {
  return { access: { mode: "open", sections }, user: { id: "reader" } }
}

async function call(registry: OperationRegistry, name: string, input: unknown, reader: OperationApp) {
  return operationResultOf(await registry.call(name, input, { app: reader, caller: "ui" }))
}

describe("plugin Console sections in the build", () => {
  it("packages a viewer from the app and only serves it to a reader of its section", async () => {
    const root = await tempDir("vitehub-console-viewer-", {
      "node_modules/fixture-reports/package.json": JSON.stringify({ exports: { "./console": "./console.js" } }),
      "node_modules/fixture-reports/console.js": 'import { h } from "vue"; import "./viewer.css"; export default { render() { return h("p", "Weekly") } }',
      "node_modules/fixture-reports/viewer.css": ".report { color: green }",
    })
    const entry = "fixture-reports/console"
    const section = reportsSection({ view: { ...reportsSection().view, component: entry, detail: undefined } })
    const catalog = await discoverConsoleBuildCatalog({ discoveryRoot: root, plugins: [reportsPlugin([section])], projectRoot: root, sections: [] })
    const registry = installConsoleOperations([{ operations: [listReports, getReport], plugin: "fixture-reports" }], { sections: catalog.pluginSections, viewers: catalog.viewers })
    const reader = { ...app([]), access: await accessFor("reports:read") }
    const other = { ...app([]), access: await accessFor("other") }
    const input = { section: "reports", entry }
    const result = await call(registry, "sections.viewer", input, reader)
    expect(result).toMatchObject({ ok: true, value: { ...input, code: expect.stringContaining("export default function (Vue)"), css: expect.stringContaining(".report") } })
    expect(JSON.stringify(catalog.sectionOverrides)).not.toContain("Weekly")
    expect(await call(registry, "sections.viewer", input, other)).toMatchObject({ ok: false, status: 403 })
    expect(await call(registry, "sections.viewer", { ...input, entry: "other/console" }, reader)).toMatchObject({ ok: false, status: 404 })
    expect(installConsoleOperations([]).get("sections.viewer")).toBeUndefined()
  })

  it("registers a section with its detail in the catalog of the app", async () => {
    const catalog = await catalogOf([reportsPlugin()])
    expect(withConsoleDocumentEditorSections(["env"], catalog)).toContain("reports")
    expect(catalog.content.reports).toEqual({ kind: "operation-view" })
    expect(catalog.sectionOverrides?.reports).toEqual(reportsSection())
    expect(catalog.pluginSections).toEqual([{ plugin: "fixture-reports", section: reportsSection() }])
  })

  it("keeps the sections of one app out of another", async () => {
    const [withReports, without] = await Promise.all([catalogOf([reportsPlugin()]), catalogOf([])])
    expect(withReports.entries).toContain("reports")
    expect(without.entries).not.toContain("reports")
    expect(without.sectionOverrides?.reports).toBeUndefined()
    expect(without.pluginSections).toBeUndefined()
  })

  it.each(["logs", "comments", "workflows", "team-settings", "app-settings", "agent", "invocation", "databases-schema", "mcp-client-callback", "pending-section"])("refuses the reserved id %s", async (id) => {
    const section = reportsSection({ id, view: { ...reportsSection().view, detail: undefined, operation: `${id}.list` } })
    await expect(catalogOf([reportsPlugin([section])])).rejects.toMatchObject({ code: "INTERNAL_CONSOLE_SECTION_INVALID", message: expect.stringContaining("belongs to ViteHub") })
  })

  it("refuses a section backed only by CLI operations", async () => {
    const plugin = reportsPlugin()
    await expect(catalogOf([{ ...plugin, vitehub: { ...plugin.vitehub, operations: plugin.vitehub.operations.map(entry => ({ ...entry, runtime: false })) } }]))
      .rejects.toThrow("reports.list")
  })

  it("defers a missing operation only if its own plugin failed to load", async () => {
    const missing = { module: "unresolved/operations", load: async () => { throw new Error("Unavailable at build time") } }
    const plugin = reportsPlugin(undefined, [listReports])
    await expect(catalogOf([plugin, { name: "other", vitehub: { operations: [missing] } }])).rejects.toThrow("reports.get")
    const catalog = await catalogOf([{ ...plugin, vitehub: { ...plugin.vitehub, operations: [...plugin.vitehub.operations, missing] } }])
    expect(catalog.entries).toContain("reports")
  })

  it("refuses a section that lists with a write operation", async () => {
    const section = reportsSection({ view: { ...reportsSection().view, detail: undefined, operation: "reports.delete" } })
    await expect(catalogOf([reportsPlugin([section], [listReports, deleteReport])])).rejects.toThrow("is a `write` operation")
  })

  it("refuses a section whose detail operation another plugin defines", async () => {
    const other = { name: "fixture-other", vitehub: { operations: [{ export: "default", load: async () => [getReport], module: "fixture-other/operations" }] } }
    await expect(catalogOf([reportsPlugin(undefined, [listReports]), other])).rejects.toThrow("the plugin \"fixture-other\" defines")
  })

  it("preserves deterministic section and viewer order when building multiple plugin sections concurrently", async () => {
    const ids = ["gamma-reports", "alpha-reports", "delta-reports", "beta-reports"] as const
    const expectedOrder = ["alpha-reports", "beta-reports", "delta-reports", "gamma-reports"]
    const files: Record<string, string> = {}
    const sections = ids.map((id, index) => {
      files[`node_modules/fixture-${id}/package.json`] = JSON.stringify({ exports: { "./console": "./console.js" } })
      files[`node_modules/fixture-${id}/console.js`] = `import { h } from "vue"; export default { render() { return h("p", "${id}-${index}") } }`
      return reportsSection({
        id,
        label: id,
        view: {
          ...reportsSection().view,
          component: `fixture-${id}/console`,
          detail: undefined,
          operation: `${id}.list`,
        },
      })
    })
    const ops = ids.map(id => defineOperation({
      description: `List ${id}.`,
      input: v.strictObject({}),
      kind: "read",
      mcp: { catalog: true },
      name: `${id}.list`,
      run: () => [],
    }))
    const root = await tempDir("vitehub-console-parallel-order-", files)
    const catalog = await discoverConsoleBuildCatalog({
      discoveryRoot: root,
      plugins: [reportsPlugin(sections, ops)],
      projectRoot: root,
      sections: ["env"],
    })

    expect(catalog.entries).toEqual(expectedOrder)
    expect(catalog.viewers?.map(viewer => viewer.section)).toEqual(expectedOrder)
    expect(Object.keys(catalog.sectionOverrides ?? {})).toEqual(expectedOrder)
  })
})

describe("plugin Console sections on the server", () => {
  it("checks the sections before it installs the operations", async () => {
    const { pluginSections } = await catalogOf([reportsPlugin()])
    expect(() => installConsoleOperations([{ operations: [listReports], plugin: "fixture-reports" }, { operations: [getReport], plugin: "app" }], { sections: pluginSections }))
      .toThrow(expect.objectContaining({ code: "INTERNAL_CONSOLE_SECTION_INVALID" }))
    expect(installConsoleOperations([{ operations: [listReports, getReport], plugin: "fixture-reports" }], { sections: pluginSections }).get("reports.get")).toBeDefined()
  })

  it("lists the section and runs its operations only for a person who may read it", async () => {
    const catalog = await catalogOf([reportsPlugin()])
    const registry = installConsoleOperations([{ operations: [listReports, getReport], plugin: "fixture-reports" }], { sections: catalog.pluginSections })
    installConsoleSections("/app", withConsoleDocumentEditorSections(["env"], catalog))
    installConsoleDefinitions("/app", catalog.content, [catalog.sectionOverrides!.reports!])

    for (const grant of ["reports", "reports:read"]) {
      const listed = await listConsoleSections(await accessFor(grant))
      expect(listed.sections).toEqual(["reports"])
      expect(listed.contributions?.map(section => section.id)).toEqual(["reports"])
      expect(await call(registry, "reports.list", {}, app([grant]))).toEqual({ ok: true, value: [{ id: "r1", state: "done", title: "Weekly" }, { id: "r2", state: "failed", title: "Monthly" }] })
      expect(await call(registry, "reports.get", { id: "r2" }, app([grant]))).toMatchObject({ ok: true, value: { summary: "Second report" } })
    }

    const denied = await listConsoleSections(await accessFor("audits"))
    expect(denied.sections).toEqual([])
    expect(denied.contributions).toBeUndefined()
    expect(await call(registry, "reports.list", {}, app(["audits"]))).toMatchObject({ ok: false, status: 403 })
    expect(await call(registry, "reports.get", { id: "r1" }, app(["audits"]))).toMatchObject({ ok: false, status: 403 })
  })
})
