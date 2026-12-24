import { consoleSchedulesKey, consoleState } from "../../internal.ts"
import { isConsoleSectionId } from "../sections.ts"

import { parseConsoleDocumentSetup, parseConsoleRecordActivity, parseConsoleRecordLink } from "../definitions.ts"

import type { ConsoleContributedSection, ConsoleDefinitionField, ConsoleRecord, ConsoleSectionCatalog, ConsoleSectionContent } from "../definitions.ts"
import type { ScheduleDefinitionRegistry } from "@vite-hub/schedule"
import { viteHubErrorDiagnostics } from "../../../error-diagnostics.ts"

function copyFields(fields: readonly ConsoleDefinitionField[]): ConsoleDefinitionField[] {
  return fields.map(field => ({ label: field.label, value: field.value }))
}

function copyContent(content: ConsoleSectionContent): ConsoleSectionContent {
  if (content.kind === "console-app") return { kind: "console-app" }
  if (content.kind === "operation-view") return { kind: "operation-view" }
  if (content.kind === "auth-management") return { kind: "auth-management" };
  if (content.kind === "webhooks") return { kind: "webhooks" }
  if (content.kind === "analytics") return { kind: "analytics" }
  if (content.kind === "document-editor") {
    const setup = parseConsoleDocumentSetup(content.setup)
    return setup ? { collections: [], kind: "document-editor", setup } : { collections: [], kind: "document-editor" }
  }
  return content.kind === "definition-catalog"
    ? {
        definitions: content.definitions.map(definition => ({ ...definition, fields: copyFields(definition.fields) })),
        kind: "definition-catalog",
      }
    : {
        kind: "record-table",
        records: copyConsoleRecords(content.records),
      }
}

/** Copies request-time records so that the reader cannot change the response after it returns. */
export function copyConsoleRecords(records: readonly ConsoleRecord[]): ConsoleRecord[] {
  return records.map((record) => {
    const copied: ConsoleRecord = {
      cells: { ...record.cells },
      fields: copyFields(record.fields),
      id: record.id,
    }
    if (record.runnable === true) {
      copied.runnable = true
    }
    const link = parseConsoleRecordLink(record.link)
    if (link) copied.link = link
    const activity = parseConsoleRecordActivity(record.activity)
    if (activity.length) copied.activity = activity
    return copied
  })
}

function copySection(section: ConsoleContributedSection): ConsoleContributedSection {
  return {
    ...section,
    // SAFETY: An operation view holds only JSON, so the round trip copies it.
    view: section.view.kind === "operation-view"
      ? JSON.parse(JSON.stringify(section.view)) as typeof section.view
      : section.view.kind === "record-table"
        ? { columns: section.view.columns.map(column => ({ ...column })), kind: "record-table", notice: section.view.notice }
        : { kind: section.view.kind, notice: section.view.notice },
  }
}

/**
 * Installs the section catalog for one project. `content` holds the build-time data of each section. `sections` holds
 * the descriptors of the sections that owner packages contribute. `readers` holds the request-time readers of
 * record-table sections. The Console calls them on each definitions request.
 */
export function installConsoleDefinitions(
  projectRoot: string,
  content: ConsoleSectionCatalog["content"],
  sections: ConsoleSectionCatalog["sections"] = [],
  readers: NonNullable<ConsoleSectionCatalog["readers"]> = {},
): ConsoleSectionCatalog {
  const installed: ConsoleSectionCatalog = {
    content: Object.fromEntries(
      Object.entries(content)
        .filter(([section]) => isConsoleSectionId(section))
        .map(([section, value]) => [section, copyContent(value)]),
    ),
    readers: Object.fromEntries(Object.entries(readers).filter(([section]) => isConsoleSectionId(section))),
    sections: sections.filter(section => isConsoleSectionId(section.id)).map(copySection),
  }
  return consoleState().definitions = installed
}

export function getConsoleDefinitions(): ConsoleSectionCatalog {
  const catalog = consoleState().definitions
  if (!catalog) {
    throw viteHubErrorDiagnostics.VITE_HUB_C0002({ message: "[vitehub] Definition inspection has not been installed for this runtime." })
  }
  return catalog
}

/** Returns the installed descriptors of contributed sections, or an empty list when no catalog is installed. */
export function getConsoleContributedSections(): readonly ConsoleContributedSection[] {
  return consoleState().definitions?.sections ?? []
}

// SAFETY: installConsoleSchedules is the only writer of this slot of the global object.
const schedulesScope = globalThis as typeof globalThis & { [consoleSchedulesKey]?: ScheduleDefinitionRegistry }

/** Installs the Static Schedule Definitions that the Console may run. */
export function installConsoleSchedules(projectRoot: string, registry: ScheduleDefinitionRegistry): ScheduleDefinitionRegistry {
  return schedulesScope[consoleSchedulesKey] = { ...registry }
}

export function getConsoleSchedules(): ScheduleDefinitionRegistry {
  return schedulesScope[consoleSchedulesKey] ?? {}
}
