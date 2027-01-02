import { externalAgentDriver } from "@vite-hub/agent/server/internal"

import { consoleAgentInvokerProfiles, getConsoleAgentDefinition, getConsoleAgents } from "../../console/runtime/server/agents.ts"
import { getConsoleInvocations } from "../../console/runtime/server/invocations.ts"

interface ConsoleAgentsResult {
  agents: readonly string[]
  invocationAgents: readonly string[]
  invocation?: Record<string, { profiles: ReturnType<typeof consoleAgentInvokerProfiles> }>
  runners?: Record<string, string>
}

/** The Agents of the `agents.list` operation. */
export async function listConsoleAgents(): Promise<ConsoleAgentsResult> {
  const registeredNames = [...new Set(getConsoleAgents())].sort()
  const invocationAgents = [...new Set(await getConsoleInvocations().listAgentNames())].sort()
  const invocation = Object.fromEntries(registeredNames.flatMap((name) => {
    const agent = getConsoleAgentDefinition(name)
    return agent ? [[name, { profiles: consoleAgentInvokerProfiles(agent) }]] : []
  }))
  const result: ConsoleAgentsResult = { agents: registeredNames, invocationAgents }
  if (Object.keys(invocation).length) result.invocation = invocation
  const runners = Object.fromEntries(registeredNames.flatMap((name) => {
    const runner = externalAgentDriver(getConsoleAgentDefinition(name, "inspect"))?.runner
    return runner ? [[name, runner]] : []
  }))
  if (Object.keys(runners).length) result.runners = runners
  return result
}
