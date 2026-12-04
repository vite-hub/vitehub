import { agentDiagnostics } from "../agent-diagnostics.ts"

import type { createProviderAgentAdapter as createNodeProviderAgentAdapter, inspectAgentProvider as inspectNodeAgentProvider } from "../provider-agent.ts"

function providerAgentUnavailable(): never {
  throw agentDiagnostics.AGENT_R0928()
}

export const createProviderAgentAdapter: typeof createNodeProviderAgentAdapter = providerAgentUnavailable
export const inspectAgentProvider: typeof inspectNodeAgentProvider = providerAgentUnavailable
