import * as v from "valibot"
import { hasSkillRevisions, skillRevisions } from "../../skills/revisions.ts"
import type { AgentInput } from "@vite-hub/agent"
import { inspectAgentSkillFiles } from "@vite-hub/agent/server/internal"
import { getConsoleAgentDefinition, getConsoleAgents } from "../../console/runtime/server/agents.ts"
import { consoleRequestError } from "../../console/runtime/server/request.ts"
import type { ConsoleSkillFile, ConsoleSkills } from "../../console/runtime/skills.ts"

const maxFileBytes = 512 * 1024

const pinnedSource = v.object({
  mount: v.string(),
  source: v.object({
    name: v.literal("skill"),
    fingerprint: v.object({ name: v.string(), revision: v.string() }),
  }),
})

function skillPins(agent: AgentInput) {
  return (agent.capabilities ?? []).flatMap(capability => {
    const key = capability.metadata?.sourceKey
    if (typeof key !== "string" || typeof capability.metadata?.skillPath !== "string") return []
    const binding: unknown = capability.workspaceSources?.[key]
    if (!v.is(pinnedSource, binding)) return []
    const { mount, source } = binding
    const { name, revision } = source.fingerprint
    const control = hasSkillRevisions(source) ? source[skillRevisions] : undefined
    return [{ name, revision, path: mount || ".", control }]
  })
}

export function hasConsoleSkills(agent: AgentInput) {
  return inspectAgentSkillFiles(agent).length > 0 || skillPins(agent).length > 0
}

async function describePin({ control, ...pin }: ReturnType<typeof skillPins>[number], agent: string, write: boolean) {
  if (!control) return pin
  const state = await control.read().catch(() => undefined)
  if (!state) return { ...pin, unavailable: true }
  pin.revision = state.revision
  if (!write || agent !== control.agent) return pin
  const choices = await control.list().catch(() => undefined)
  if (!choices) return { ...pin, unavailable: true }
  const previous = state.previous
  return { ...pin, choices, previous: previous && choices.includes(previous) ? previous : undefined }
}

export async function selectConsoleSkill(input: { agent: string, path: string, expected: string, revision: string }) {
  const definition = getConsoleAgentDefinition(input.agent, "inspect")
  if (!definition) throw consoleRequestError(404, "Agent not found.")
  const pin = skillPins(definition).find(item => item.path === input.path)
  if (!pin) throw consoleRequestError(404, "Skill not found.")
  if (pin.control?.agent !== input.agent) throw consoleRequestError(409, "This Agent cannot change that Skill.")
  const outcome = await pin.control.select(input.expected, input.revision).catch(() => {
    throw consoleRequestError(503, "Could not verify or save this revision. Check the library and store, then try again.")
  })
  if (outcome === "unavailable") throw consoleRequestError(400, "This revision is not available for this Skill.")
  if (outcome === "stale") throw consoleRequestError(409, "The revision changed. Refresh Skills before trying again.")
  return { revision: input.revision }
}

/** List bundled files and declared pins without loading a Source. Only bundled files allow previews. */
export async function inspectConsoleSkills(input: { agent?: string, path?: string }, write = false): Promise<ConsoleSkills | ConsoleSkillFile> {
  const agents = getConsoleAgents()
  const agent = input.agent ?? agents.find(name => {
    const definition = getConsoleAgentDefinition(name, "inspect")
    return definition && hasConsoleSkills(definition)
  }) ?? agents[0]
  const path = input.path
  if (agent === undefined && path === undefined) return { agents: [...agents], files: [] }
  if (agent === undefined || !agents.includes(agent)) throw consoleRequestError(404, "Agent not found.")
  const definition = getConsoleAgentDefinition(agent, "inspect")
  const files = definition ? inspectAgentSkillFiles(definition) : []
  if (path !== undefined) {
    const file = files.find(file => file.path === path)
    if (!file) throw consoleRequestError(404, "This file is not bundled with this Agent.")
    if (file.size > maxFileBytes) throw consoleRequestError(413, "This file is too large to preview. The Console limit is 512 KiB.")
    let content: string
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(file.read())
    }
    catch {
      throw consoleRequestError(415, "Binary files cannot be previewed as text.")
    }
    if (content.includes("\0")) throw consoleRequestError(415, "Binary files cannot be previewed as text.")
    return { path: file.path, content, size: file.size }
  }
  const pins = definition ? await Promise.all(skillPins(definition).map(pin => describePin(pin, agent, write))) : []
  return { agent, agents: [...agents], ...(pins.length ? { pins } : {}), files: files.map(file => ({ path: file.path, size: file.size })) }
}
