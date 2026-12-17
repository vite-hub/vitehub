import { loadAgentHost } from "#vitehub/agent/registry"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { loadAgent } from "../index.ts"
import { runAgentInline } from "../internal/agent-run.ts"
import { agentTurnQueueRetryLimit } from "../internal/turn-queue.ts"
import { hasAgentDefinition } from "../invocation/workflow-binding.ts"
import { agentInvocationClaimState, agentInvocationId, terminalStatus } from "../invocations.ts"
import { runAgentWorkflowDefinition } from "./workflow.ts"

import type { AgentTurnQueueMessage } from "../internal/turn-queue.ts"

/**
 * Runs one delivery of the Agent turn queue. The queue can deliver a message more than once, and the Invocation journal
 * holds the result of the turn. A delivery of a turn that already ended does nothing. A delivery of a turn that another
 * delivery still runs does not call the model: it throws at once an error that the queue retries. The turn of a Channel
 * replay carries the claim token of its sender, and the turn takes the claim with that token before it calls the model.
 * A delivery is acknowledged when the turn ended, also when it failed. A delivery that could not record an end throws
 * an error that the queue retries.
 */
export async function runQueuedAgentTurn(job: { attempts: number, payload: AgentTurnQueueMessage, signal?: AbortSignal }): Promise<void> {
  job.signal?.throwIfAborted()
  const { agent: agentName, id, name, payload } = job.payload
  await loadAgentHost()
  const agent = await loadAgent(agentName)
  const invocations = hasAgentDefinition(agent) ? agent.invocations : undefined
  const runId = payload.run?.runId ?? id
  const journalAgentName = payload.journalAgentName ?? payload.agentIdentity?.name
  const ended = async () => {
    const record = await invocations?.getByRunId(runId, journalAgentName)
    return record !== undefined && terminalStatus(record.status)
  }
  if (await ended()) return
  if (invocations && !payload.invocationClaimToken && await agentInvocationClaimState(invocations, await agentInvocationId(runId, journalAgentName)) === "held") throw agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT()
  try {
    const input = job.signal ? { ...payload.input, abortSignal: job.signal } : payload.input
    await runAgentWorkflowDefinition(agent, { driver: "vercel", id, lastAttempt: job.attempts > agentTurnQueueRetryLimit, name, payload: { ...payload, input } }, runAgentInline)
  }
  catch (error) {
    if (await ended()) return
    if (agentDiagnostics.is(error) && error.code === "AGENT_INVOCATION_CLAIM_CONFLICT") throw error
    throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ cause: error, step: "record the end of the queued Workflow turn" })
  }
  if (!await ended()) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "record the end of the queued Workflow turn" })
}
