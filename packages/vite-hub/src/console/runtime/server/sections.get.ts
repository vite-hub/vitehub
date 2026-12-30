import { allowedConsoleSections, consoleAccessAllows, consoleAccessWrites, type ConsoleAccess } from "./access.ts"
import { getConsoleContributedSections } from "./definitions.ts"
import { consoleState } from "../../internal.ts"
import { consoleSetupRoute } from "./development.ts"
import { consoleOperationRegistry } from "./operation-contributions.ts"
import { consoleRuntimeAgentHints, loadConsoleRuntimePart } from "./runtime.ts"
import { getConsoleProjectName, getConsoleSections } from "./sections.ts"

import type { ConsoleContributedSection } from "../definitions.ts"

function hasEntries(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  return value instanceof Object && Object.keys(value).length > 0
}

async function emptySections(sections: readonly string[]): Promise<Set<string>> {
  const empty = new Set<string>()
  if (sections.includes("env")) {
    await loadConsoleRuntimePart("env")
    if (!(await import("./env.ts")).getConsoleEnv().entries.length) empty.add("env")
  }
  if (import.meta.viteHubConsoleAgents !== false && (sections.includes("skills") || sections.includes("channels"))) {
    const hints = consoleRuntimeAgentHints()
    const needsChannels = sections.includes("channels")
    const needsSkills = sections.includes("skills") && hints?.hasColocatedSkills !== true
    if (hints?.count === 0) {
      if (needsChannels) empty.add("channels")
      if (sections.includes("skills")) empty.add("skills")
    }
    else if (needsChannels || needsSkills) {
      await loadConsoleRuntimePart("agents")
      const { getConsoleAgentDefinition, getConsoleAgents, loadConsoleAgents } = await import("./agents.ts")
      await loadConsoleAgents()
      const definitions = getConsoleAgents().map(name => getConsoleAgentDefinition(name, "inspect"))
      if (needsChannels && !definitions.some(definition => hasEntries(definition?.channels))) empty.add("channels")
      if (needsSkills) {
        const { hasConsoleSkills } = await import("../../../agent/console/skills.get.ts")
        if (!definitions.some(definition => definition && hasConsoleSkills(definition))) empty.add("skills")
      }
    }
  }
  return empty
}

export interface ConsoleSectionsResponse {
  contributions?: readonly ConsoleContributedSection[]
  /** Optional page actions and views available to this request. */
  operations?: readonly string[]
  projectName?: string
  /** Sections that the access may only read (`"<section>:read"`). The client hides their write actions. */
  readOnly?: readonly string[]
  /** `console.authorize` limited this request to some sections, so the others may be installed but hidden. */
  scoped?: true
  sections: readonly string[]
  /** The route of the dev Setup endpoints, only on a development server. */
  setup?: string
}

/** The sections that this access may use. The client hides the others. Each operation still checks its own section. */
export async function listConsoleSections(access: ConsoleAccess): Promise<ConsoleSectionsResponse> {
  await loadConsoleRuntimePart("definitions")
  const projectName = getConsoleProjectName()
  const allowed = allowedConsoleSections(access, consoleState().navigationSections ?? getConsoleSections())
  const empty = await emptySections(allowed)
  const sections = allowed.filter(section => !empty.has(section))
  const contributions = getConsoleContributedSections().filter(section => sections.includes(section.id)).map((section) => {
    if (section.view.kind !== "webhooks" || consoleAccessWrites(access, "webhooks")) return section
    const personalOnly = !consoleAccessAllows(access, "webhooks")
    return { ...section, view: { ...section.view, personalOnly, personalReadOnly: !consoleAccessWrites(access, "webhooks:personal") } }
  })
  const result: ConsoleSectionsResponse = { sections }
  const readOnly = sections.filter(section => !consoleAccessWrites(access, section === "content" ? "content:edit" : section))
  if (readOnly.length) result.readOnly = readOnly
  if (access.sections !== "all") result.scoped = true
  if (contributions.length) result.contributions = contributions
  const operations = consoleOperationRegistry().operations
    .filter(operation => operation.name === "events.deliveries"
      ? sections.includes("databases")
      : operation.invoke && typeof operation.section === "string" && consoleAccessWrites(access, operation.section))
    .map(operation => operation.name)
  if (operations.length) result.operations = operations
  if (projectName) result.projectName = projectName
  const setup = sections.includes("setup") ? consoleSetupRoute() : undefined
  if (setup) result.setup = setup
  return result
}
