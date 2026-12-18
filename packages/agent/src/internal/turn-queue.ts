/**
 * Contract of the Agent turn queue. On Vercel, a Workflow turn of an Agent travels as one message of this queue when
 * all function instances share the Invocation store of the Agent. A delivery runs the turn. When the function dies,
 * Vercel delivers the message again, and the new delivery continues the turn from its step log or ends it as interrupted.
 */
import type { ResultError } from "@vite-hub/runtime"

import type { AgentWorkflowInvocationPayload } from "../runtime/workflow.ts"

export const agentTurnQueueName = "vitehub/agent-turns"

/** Deliveries after the first one. The build sets `maxDeliveries` of the Vercel trigger from it. */
export const agentTurnQueueRetryLimit = 3

/**
 * Vercel delivers the message again this long after a dead function last renewed it. The time is longer than the
 * 30 second claim of an Invocation, so the new delivery owns the turn.
 */
export const agentTurnQueueVisibilityTimeoutSeconds = 60

/**
 * Wait before the queue delivers a failed delivery again, such as one that found the turn claimed by another delivery.
 * Such a delivery fails at once, so the wait is long enough that the last delivery still comes when a running turn
 * stops a few minutes later and can continue or end it.
 */
export const agentTurnQueueRetryDelaySeconds = 120

/** Sends of one turn, the first one included. */
export const agentTurnQueueSendLimit = 3

/** The wait before the second send. The wait before the third send is two times longer. */
export const agentTurnQueueResendDelayMs = 250

export interface AgentTurnQueueMessage {
  /** The name of the Agent in the generated registry. */
  agent: string
  id: string
  /** The Workflow name of the Agent. */
  name: string
  payload: AgentWorkflowInvocationPayload
}

/** Sends one turn to the queue. It returns the `[error, result]` of `useQueue().send()`. */
export type AgentTurnQueueSend = (message: AgentTurnQueueMessage, options: { idempotencyKey: string }) => Promise<readonly [error: ResultError | undefined, result?: unknown]>

/**
 * Sends one turn with an Agent-specific idempotency key. After an error it sends the turn again with the same key, so the
 * queue keeps one message when the first send did arrive. It stops after `agentTurnQueueSendLimit` sends, or at an
 * error with `retryable: false`. It returns the error of the last send.
 */
export async function sendAgentTurn(send: AgentTurnQueueSend, message: AgentTurnQueueMessage, idempotencyKey: string): Promise<ResultError | undefined> {
  for (let sends = 1; ; sends++) {
    const [error] = await send(message, { idempotencyKey })
    if (!error || sends === agentTurnQueueSendLimit || error.retryable === false) return error
    await new Promise(resolve => setTimeout(resolve, sends * agentTurnQueueResendDelayMs))
  }
}

const agentsWarnedOfOneInstanceStore = new Set<string>()

/**
 * Warns one time for each Agent whose turn stays in a production function that has the Agent turn queue, because only
 * one instance can read the Invocation store of the Agent. A development server does not warn.
 */
export function warnAgentTurnOfOneInstanceStore(agent: string): void {
  if (process.env.NODE_ENV !== "production" || agentsWarnedOfOneInstanceStore.has(agent)) return
  agentsWarnedOfOneInstanceStore.add(agent)
  console.warn(`[vitehub] Only one instance can read the Invocation store of the Agent ${JSON.stringify(agent)}, so its turn does not travel on the Agent turn queue. The turn runs in the function that accepted it, and it stops when that function stops. Use an Invocation store that all instances share.`)
}
