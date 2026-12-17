import { loadAgentHost } from "#vitehub/agent/registry"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { loadAgent } from "../index.ts"
import { runAgentInline } from "../internal/agent-run.ts"
import { agentTurnQueueRetryLimit } from "../internal/turn-queue.ts"
import { hasAgentDefinition } from "../invocation/workflow-binding.ts"
import { terminalStatus } from "../invocations.ts"
import { runAgentWorkflowDefinition } from "./workflow.ts"

import type { AgentTurnQueueMessage } from "../internal/turn-queue.ts"

/**
 * Runs one delivery of the Agent turn queue. The queue can deliver a message more than once, and the Invocation journal
 * holds the result of the turn. A delivery of a turn that already ended does nothing. A delivery is acknowledged when
 * the turn ended, also when it failed. A delivery that could not record an end throws an error that the queue retries.
 */
export async function runQueuedAgentTurn(job: { attempts: number, payload: AgentTurnQueueMessage }): Promise<void> {
  const { agent: agentName, id, name, payload } = job.payload
  await loadAgentHost()
  const agent = await loadAgent(agentName)
  const ended = async () => {
    const record = hasAgentDefinition(agent)
      ? await agent.invocations?.getByRunId(payload.run?.runId ?? id, payload.journalAgentName ?? payload.agentIdentity?.name)
      : undefined
    return record !== undefined && terminalStatus(record.status)
  }
  if (await ended()) return
  let cause: unknown
  try {
    await runAgentWorkflowDefinition(agent, { driver: "vercel", id, lastAttempt: job.attempts > agentTurnQueueRetryLimit, name, payload }, runAgentInline)
  }
  catch (error) {
    cause = error
  }
  if (!await ended()) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ cause, step: "record the end of the queued Workflow turn" })
}
