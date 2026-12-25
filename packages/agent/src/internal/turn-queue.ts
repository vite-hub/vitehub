/**
 * Contract of the Agent turn queue. On Vercel, a Workflow turn of an Agent travels as one message of this queue when
 * all function instances share the Invocation store of the Agent. A delivery runs the turn. When the function dies,
 * Vercel delivers the message again, and the new delivery continues the turn from its step log or ends it as interrupted.
 */
import { seal, unseal } from "@vite-hub/env/server"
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

/** Sends of each message, the first one included. */
export const agentTurnQueueSendLimit = 3

/** The wait before the second send. The wait before the third send is two times longer. */
export const agentTurnQueueResendDelayMs = 250

export interface AgentTurnQueueMessage {
  /** The name of the Agent in the generated registry. */
  agent: string
  host?: "netlify"
  expiresRunId?: string
  sealed?: string
  id: string
  /** The Workflow name of the Agent. */
  name: string
  payload: AgentWorkflowInvocationPayload
}

function turnPurpose(message: AgentTurnQueueMessage): string {
  return JSON.stringify(["agent-turn", message.host ?? "vercel", message.agent, message.name, message.id, ...(message.expiresRunId === undefined ? [] : [message.expiresRunId])])
}

export async function openAgentTurn(message: AgentTurnQueueMessage): Promise<AgentWorkflowInvocationPayload> {
  const [error, payload] = await unseal(turnPurpose(message), message.sealed ?? "")
  if (error) throw error
  // SAFETY: Only the sender with the same app secret and turn identity can seal this Workflow payload.
  return payload as AgentWorkflowInvocationPayload
}

/** Sends one turn to the queue. It returns the `[error, result]` of `useQueue().send()`. */
export type AgentTurnQueueSend = (message: AgentTurnQueueMessage, options: { idempotencyKey: string, delay?: "25h" | "5m", retention?: "2d" }) => Promise<readonly [error: ResultError | undefined, result?: unknown]>

/**
 * Schedules the expiry check before sending the turn. Each message has its own retry limit and keeps its
 * idempotency key across attempts so the queue can discard duplicates.
 */
export async function sendAgentTurn(send: AgentTurnQueueSend, message: AgentTurnQueueMessage, idempotencyKey: string): Promise<ResultError | undefined> {
  const sealed = await seal(turnPurpose(message), JSON.parse(JSON.stringify(message.payload)))
  const envelope = { ...message, payload: {}, sealed }
  const expiry = {
    agent: message.agent,
    host: message.host,
    expiresRunId: message.payload.run?.runId ?? message.id,
    id: message.id,
    name: message.name,
    payload: {},
  }
  const journalAgentName = message.payload.journalAgentName ?? message.payload.agentIdentity?.name
  const expirySeal = await seal(turnPurpose(expiry), journalAgentName ? { journalAgentName } : {})
  const expiryError = await sendWithRetry(send, { ...expiry, sealed: expirySeal }, { delay: "25h", idempotencyKey: `expire-${idempotencyKey}`, retention: "2d" })
  if (expiryError) return expiryError
  return sendWithRetry(send, envelope, { idempotencyKey })
}

async function sendWithRetry(send: AgentTurnQueueSend, ...args: Parameters<AgentTurnQueueSend>): Promise<ResultError | undefined> {
  for (let sends = 1; ; sends++) {
    const [error] = await send(...args)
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
