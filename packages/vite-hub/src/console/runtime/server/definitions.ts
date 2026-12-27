import { consoleSchedulesKey, consoleState } from "../../internal.ts"
import { isConsoleSectionId } from "../sections.ts"

import { parseConsoleDocumentSetup, parseConsoleRecordActivity, parseConsoleRecordLink } from "../definitions.ts"

import type { ConsoleContributedSection, ConsoleDefinitionField, ConsoleOperationView, ConsoleRecord, ConsoleSectionCatalog, ConsoleSectionContent } from "../definitions.ts"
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

function clonePlainValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(clonePlainValue)
  const copied: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) copied[key] = clonePlainValue(entry)
  }
  return copied
}

function clonePlainRecord(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const copied: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) copied[key] = clonePlainValue(entry)
  }
  return copied
}

function copyOperationView(view: ConsoleOperationView): ConsoleOperationView {
  return {
    ...view,
    columns: view.columns.map(column => ({
      ...column,
      ...(column.tones ? { tones: { ...column.tones } } : {}),
      ...(column.switch ? { switch: { input: { ...column.switch.input }, operation: column.switch.operation } } : {}),
    })),
    ...(view.actions
      ? {
          actions: view.actions.map(action => ({
            ...action,
            input: { ...action.input },
            ...(action.when ? { when: Object.fromEntries(Object.entries(action.when).map(([key, values]) => [key, [...values]])) } : {}),
          })),
        }
      : {}),
    ...(view.detail
      ? {
          detail: view.detail.kind === "comment-thread"
            ? { kind: "comment-thread" }
            : {
                ...view.detail,
                spec: {
                  root: view.detail.spec.root,
                  elements: Object.fromEntries(
                    Object.entries(view.detail.spec.elements).map(([id, element]) => [
                      id,
                      {
                        ...element,
                        props: clonePlainRecord(element.props),
                        ...(element.children ? { children: [...element.children] } : {}),
                        ...(element.repeat ? { repeat: { ...element.repeat } } : {}),
                      },
                    ]),
                  ),
                },
              },
        }
      : {}),
    ...(view.filters
      ? { filters: view.filters.map(filter => ({ ...filter, input: clonePlainRecord(filter.input) })) }
      : {}),
    ...(view.link
      ? { link: { ...view.link, ...(view.link.when ? { when: { ...view.link.when } } : {}) } }
      : {}),
    ...(view.pagination
      ? { pagination: { cursor: { ...view.pagination.cursor }, limit: view.pagination.limit } }
      : {}),
  }
}

function copySection(section: ConsoleContributedSection): ConsoleContributedSection {
  return {
    ...section,
    view: section.view.kind === "operation-view"
      ? copyOperationView(section.view)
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
