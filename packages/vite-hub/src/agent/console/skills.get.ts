import * as v from "valibot"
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
    const binding = v.safeParse(pinnedSource, capability.workspaceSources?.[key])
    if (!binding.success) return []
    const { mount, source } = binding.output
    return [{ ...source.fingerprint, path: mount || "." }]
  })
}

export function hasConsoleSkills(agent: AgentInput) {
  return inspectAgentSkillFiles(agent).length > 0 || skillPins(agent).length > 0
}

/** List bundled files and declared pins without loading a Source. Only bundled files allow previews. */
export async function inspectConsoleSkills(input: { agent?: string, path?: string }): Promise<ConsoleSkills | ConsoleSkillFile> {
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
  const pins = definition ? skillPins(definition) : []
  return { agent, agents: [...agents], ...(pins.length ? { pins } : {}), files: files.map(file => ({ path: file.path, size: file.size })) }
}
