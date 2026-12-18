/**
 * Contract of the Agent turn queue. On Vercel, a Workflow turn of an Agent travels as one message of this queue when
 * all function instances share the Invocation store of the Agent. A delivery runs the turn. When the function dies,
 * Vercel delivers the message again, and the new delivery continues the turn from its step log or ends it as interrupted.
 */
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

export interface AgentTurnQueueMessage {
  /** The name of the Agent in the generated registry. */
  agent: string
  id: string
  /** The Workflow name of the Agent. */
  name: string
  payload: AgentWorkflowInvocationPayload
}

/** Sends one turn to the queue. It returns the `[error, result]` of `useQueue().send()`. */
export type AgentTurnQueueSend = (message: AgentTurnQueueMessage, options: { idempotencyKey: string }) => Promise<readonly [error: unknown, result?: unknown]>
