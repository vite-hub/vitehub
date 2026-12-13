/*
 * Console sections that Vite plugins declare in `vitehub.consoleSections`, next to `vitehub.operations`.
 *
 * - The build collects them with `collectOperationConsoleSections`, which checks their shape, refuses reserved and
 *   repeated ids, and checks the detail spec. It throws `INTERNAL_CONSOLE_SECTION_INVALID` instead of dropping one.
 * - `consoleSectionOperationProblem` checks the operations of a section against the operations of the app: the build
 *   runs it with the modules it could load, and the server runs it before it installs the operations.
 * - A section only reads: no actions, filters, links, switches, pagination, or comment threads.
 *
 * This module imports nothing from Node, so the Nitro runtime can run it.
 */
import { checkConsoleViewSpec } from "./console-view-spec.ts"
import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { isRecord, isRecordOrFunction } from "./object.ts"
import { operationPluginName } from "./operations.ts"

import type { ViteHubConsoleOperationColumn, ViteHubConsoleOperationSection } from "./console.ts"
import type { AnyOperation } from "./operation-definition.ts"

/** A section that a plugin declares, checked and copied. */
export interface CollectedConsoleSection {
  plugin: string
  section: ViteHubConsoleOperationSection
}

/** Operations of one plugin, or of the app without `plugin`, as the operation registry takes them. */
export interface ConsoleSectionOperationSource {
  operations: readonly Pick<AnyOperation, "invoke" | "kind" | "name" | "section">[]
  plugin?: string
}

const sectionIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const verbPattern = /^[a-z][a-z0-9-]*$/
const columnFormats: ReadonlySet<unknown> = new Set(["datetime", "excerpt", "status"])
const tones: ReadonlySet<unknown> = new Set(["error", "info", "neutral", "success", "warning"])

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function extraKey(value: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(value).find(key => !allowed.includes(key))
}

function sectionOperation(id: string, value: unknown, place: string, problem: SectionProblem): string {
  if (typeof value !== "string" || !value.startsWith(`${id}.`) || !verbPattern.test(value.slice(id.length + 1))) {
    throw problem(`${place} must be an operation named "${id}.<verb>", such as "${id}.list"; received ${JSON.stringify(value)}.`)
  }
  return value
}

type SectionProblem = (problem: string) => Error

function checkColumn(column: unknown, index: number, problem: SectionProblem): ViteHubConsoleOperationColumn {
  if (!isRecord(column) || !text(column.key) || !text(column.label)) throw problem(`column ${index} needs a \`key\` and a \`label\`.`)
  const extra = extraKey(column, ["format", "key", "label", "tones"])
  if (extra) throw problem(`column ${JSON.stringify(column.key)} sets \`${extra}\`, which a plugin section does not support. A plugin section only reads.`)
  if (column.format !== undefined && !columnFormats.has(column.format)) {
    throw problem(`column ${JSON.stringify(column.key)} has the format ${JSON.stringify(column.format)}. Use "datetime", "excerpt", or "status".`)
  }
  const toneMap = isRecord(column.tones) ? column.tones : undefined
  if (column.tones !== undefined && (!toneMap || !Object.values(toneMap).every(tone => tones.has(tone)))) {
    throw problem(`column ${JSON.stringify(column.key)} needs \`tones\` that map values to "error", "info", "neutral", "success", or "warning".`)
  }
  return {
    key: column.key,
    label: column.label,
    ...(column.format === "datetime" || column.format === "excerpt" || column.format === "status" ? { format: column.format } : {}),
    ...(toneMap ? { tones: Object.fromEntries(Object.entries(toneMap).flatMap(([key, tone]) => tone === "error" || tone === "info" || tone === "neutral" || tone === "success" || tone === "warning" ? [[key, tone]] : [])) } : {}),
  }
}

function checkSection(section: unknown, reserved: (id: string) => boolean, problem: SectionProblem): ViteHubConsoleOperationSection {
  if (!isRecord(section)) throw problem("a section must be an object.")
  const id = section.id
  if (typeof id !== "string" || !sectionIdPattern.test(id)) throw problem(`the id must be a lowercase route segment, such as "reports"; received ${JSON.stringify(id)}.`)
  if (reserved(id)) throw problem(`the id "${id}" belongs to ViteHub. Choose another id.`)
  const extra = extraKey(section, ["description", "icon", "id", "label", "view"])
  if (extra) throw problem(`it sets \`${extra}\`. A plugin section has id, label, description, icon, and view.`)
  if (!text(section.label) || !text(section.description)) throw problem("it needs a `label` and a `description`.")
  if (typeof section.icon !== "string" || !/^i-(?:lucide|vitehub)(?:-[a-z0-9]+)+$/.test(section.icon)) {
    throw problem(`the icon must be a ViteHub or Lucide class name, such as "i-lucide-file-text". Received ${JSON.stringify(section.icon)}.`)
  }
  const view = section.view
  if (isRecord(view) && view.kind === "component") {
    const field = extraKey(view, ["component", "kind", "notice", "operation"])
    if (field) throw problem(`a component view does not support \`${field}\`.`)
    if (!text(view.notice)) throw problem("a component view needs a notice.")
    const component = sectionOperation(id, view.component, "view.component", problem)
    const operation = sectionOperation(id, view.operation, "view.operation", problem)
    if (operation === component) throw problem("use separate operations for the component and its items.")
    return {
      description: section.description, icon: section.icon, id, label: section.label,
      view: { columns: [], component, kind: "operation-view", notice: view.notice, operation },
    }
  }
  if (!isRecord(view) || view.kind !== "operation-view") throw problem("use an operation-view with columns or a component view with a component operation. Both need notice and operation.")
  const viewExtra = extraKey(view, ["columns", "detail", "kind", "layout", "notice", "operation"])
  if (viewExtra) throw problem(`its view sets \`${viewExtra}\`, which a plugin section does not support. A plugin section only reads.`)
  if (!text(view.notice)) throw problem("its view needs a `notice`.")
  if (!Array.isArray(view.columns) || !view.columns.length) throw problem("its view needs at least one column.")
  const columns = view.columns.map((column, index) => checkColumn(column, index, problem))
  const operation = sectionOperation(id, view.operation, "`view.operation`", problem)
  const described: ViteHubConsoleOperationSection = {
    description: section.description,
    icon: section.icon,
    id,
    label: section.label,
    view: { columns, kind: "operation-view", notice: view.notice, operation },
  }
  if (view.layout !== undefined) {
    if (view.layout !== "entries") throw problem('its layout must be "entries" or omitted for a table.')
    if (view.detail !== undefined || columns.some(column => column.format)) throw problem("the entries layout needs plain columns and no detail panel.")
    described.view.layout = "entries"
  }
  if (view.detail === undefined) return described
  const detail = isRecord(view.detail) ? view.detail : undefined
  if (detail?.kind !== "spec") throw problem(`its detail has the kind ${JSON.stringify(detail?.kind)}. A plugin section shows \`{ kind: "spec", version: 1, operation, spec }\`.`)
  const detailExtra = extraKey(detail, ["kind", "operation", "spec", "version"])
  if (detailExtra) throw problem(`its detail sets \`${detailExtra}\`. A detail has kind, version, operation, and spec.`)
  if (detail.version !== 1) throw problem(`its detail has the version ${JSON.stringify(detail.version)}. This ViteHub knows version 1.`)
  const spec = checkConsoleViewSpec(detail.spec)
  if (!spec.ok) throw problem(`its detail spec is invalid: ${spec.reason}`)
  described.view.detail = { kind: "spec", operation: sectionOperation(id, detail.operation, "`view.detail.operation`", problem), spec: spec.spec, version: 1 }
  return described
}

function invalid(plugin: string, section: unknown, problem: string): Error {
  return internalErrorDiagnostics.INTERNAL_CONSOLE_SECTION_INVALID({ plugin, problem, section: String(section) })
}

/**
 * Reads `plugin.vitehub.consoleSections` from resolved Vite plugins, sorted by id. `reserved` tells the ids that ViteHub
 * routes or sections use. The same section from two instances of one plugin counts once.
 */
export async function collectOperationConsoleSections(plugins: readonly unknown[], reserved: (id: string) => boolean): Promise<CollectedConsoleSection[]> {
  const collected = new Map<string, CollectedConsoleSection>()
  for (const plugin of plugins) {
    if (!isRecordOrFunction(plugin) || !Object.hasOwn(plugin, "vitehub")) continue
    const declared: unknown = Reflect.get(Object(Reflect.get(plugin, "vitehub")), "consoleSections")
    if (declared === undefined) continue
    const owner = operationPluginName(plugin)
    const entries: unknown = declared instanceof Function ? await declared() : declared
    if (entries === undefined) continue
    if (!Array.isArray(entries)) throw invalid(owner, "", "`vitehub.consoleSections` must be a list of sections or a function that returns one.")
    if (entries.length && plugins.some(other => other !== plugin && isRecordOrFunction(other) && operationPluginName(other) === owner
      && isRecord(other.vitehub) && other.vitehub.operations !== undefined)) {
      throw invalid(owner, "", "another plugin with the same name contributes operations. Give the plugin a unique name.")
    }
    const sections: readonly unknown[] = entries
    for (const entry of sections) {
      const id = isRecord(entry) ? entry.id : undefined
      const section = checkSection(entry, reserved, problem => invalid(owner, id, problem))
      const previous = collected.get(section.id)
      if (previous && (previous.plugin !== owner || JSON.stringify(previous.section) !== JSON.stringify(section))) {
        throw invalid(owner, section.id, previous.plugin === owner ? "the plugin declares it twice." : `the plugin "${previous.plugin}" declares it too.`)
      }
      collected.set(section.id, { plugin: owner, section })
    }
  }
  return [...collected.values()].sort((left, right) => left.section.id.localeCompare(right.section.id))
}

/**
 * Why the operations of a section do not fit it, or `undefined` when they do. Each operation that the section calls must
 * be a `read` operation of the same plugin with `section: <id>` and no `invoke`, and no other source may have an
 * operation of that section or namespace. `complete: false` means some modules did not load: a missing operation is then
 * not a problem yet, and the server checks the section again.
 */
export function consoleSectionOperationProblem(entry: CollectedConsoleSection, sources: readonly ConsoleSectionOperationSource[], complete = true): string | undefined {
  const { id, view } = entry.section
  const names = [view.operation, ...(view.component ? [view.component] : []), ...(view.detail?.kind === "spec" ? [view.detail.operation] : [])]
  for (const name of names) {
    const source = sources.find(candidate => candidate.operations.some(operation => operation.name === name))
    const operation = source?.operations.find(candidate => candidate.name === name)
    if (!source || !operation) {
      if (complete) return `it calls "${name}", which no operation of the plugin defines. Add it to \`vitehub.operations\`.`
      continue
    }
    if (source.plugin !== entry.plugin) return `it calls "${name}", which ${source.plugin ? `the plugin "${source.plugin}"` : "the app"} defines. A section calls operations of its own plugin.`
    if (operation.kind !== "read") return `it calls "${name}", which is a \`${operation.kind}\` operation. A section calls \`read\` operations.`
    if (operation.section !== id) return `it calls "${name}", which needs \`section: "${id}"\` so that access to the section grants it.`
    if (operation.invoke) return `it calls "${name}", which runs app code with \`invoke\`. A section calls operations without it.`
  }
  for (const source of sources) {
    if (source.plugin === entry.plugin) continue
    const foreign = source.operations.find(operation => operation.section === id || operation.name.startsWith(`${id}.`))
    if (foreign) return `${source.plugin ? `the plugin "${source.plugin}"` : "the app"} has the operation "${foreign.name}" in the same section, so access to the section would grant it.`
  }
}

/** Throws `INTERNAL_CONSOLE_SECTION_INVALID` for the first section whose operations do not fit it. */
export function assertConsoleSectionOperations(entries: readonly CollectedConsoleSection[], sources: readonly ConsoleSectionOperationSource[], unresolved?: ReadonlySet<string>): void {
  for (const entry of entries) {
    const problem = consoleSectionOperationProblem(entry, sources, !unresolved?.has(entry.plugin))
    if (problem) throw invalid(entry.plugin, entry.section.id, problem)
  }
}
