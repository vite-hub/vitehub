export const agentWorkflowExecutionContextKey: unique symbol = Symbol.for("vitehub.agent.workflow-execution") as never

/** Set on the last delivery of a queued turn. An interrupted turn then ends as interrupted and does not continue. */
// SAFETY: A registered symbol is the same value in every copy of this module, so the constant has a unique symbol type.
export const agentWorkflowLastAttemptContextKey: unique symbol = Symbol.for("vitehub.agent.workflow-last-attempt") as never

export const replayCapabilitiesKey = Symbol.for("vitehub.agent.replay-capabilities")
