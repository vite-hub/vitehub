/**
 * The step log of an inline Chat turn: what the Chat route tells the Invocation journal about the turn.
 *
 * The Chat route puts an `InlineChatTurn` on the runtime context of each inline turn. With `stepLog` on the
 * journal, the turn then keeps a step log, like a Workflow turn. The retry that the server sends after a
 * restart gets the steps of the interrupted turn in `steps`. The journal writes them to the record of the
 * retry and the model loop continues after them.
 * A turn that the shutdown drain interrupts stays `running` when it has steps and `retryPending()` is true,
 * so the store keeps the steps for the next process.
 * This module does not read or write steps and does not decide which turn the server retries.
 */
import type { AgentInvocationStep } from "../invocations.ts"

export const inlineChatTurn: unique symbol = Symbol("vitehub.inlineChatTurn")

export interface InlineChatTurn {
  /** True after the shutdown drain interrupted the turn, when the next process retries it. */
  retryPending(): boolean
  /** The steps of the interrupted turn that this turn retries. */
  steps?: readonly AgentInvocationStep[]
}

export type InlineChatTurnContext = { [inlineChatTurn]?: InlineChatTurn }
