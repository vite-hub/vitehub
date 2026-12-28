/**
 * The parent and child link between Invocations. An Invocation that starts inside the Driver or an outcome hook of
 * another Invocation is its child. The parent records `agent.invocation.child.start` and `agent.invocation.child.finish`.
 * The module holds the child to parent links in one WeakMap, keyed by the child Invocation context.
 * This module does not start or finish an Invocation.
 */
import type { AgentRuntimeConfig } from "../types.ts"
import { toTraceContext } from "./context.ts"
import type { InvocationRunContext } from "./context.ts"
import { activeAgentInvocationScope, agentInvocationLinkAttributes } from "../internal/invocation-scope.ts"
import type { AgentInvocationScope } from "../internal/invocation-scope.ts"
import { traceAgentEvent } from "../trace.ts"
import { agentErrorMessage } from "../agent-error.ts"

/** The scope in which an Invocation runs its Driver and outcome hooks. An Invocation started in it becomes a child. */
export function agentInvocationScope<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(invocation: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): AgentInvocationScope {
  const journal = invocation.invocationJournal
  return {
    ...(invocation.telemetryAgent.name ? { agentName: invocation.telemetryAgent.name } : {}),
    invocationId: invocation.telemetryInvocationId,
    ...(invocation.runtimeContext.trace?.id ? { traceId: invocation.runtimeContext.trace.id } : {}),
    ...(journal
      ? {
          journal: {
            id: journal.id,
            get traceId() { return journal.context.trace?.id },
          },
        }
      : {}),
    ...(invocation.run?.runId ? { runId: invocation.run.runId } : {}),
    trace: async event => await traceAgentEvent(toTraceContext(invocation), event),
  }
}

const agentInvocationParents = new WeakMap<object, AgentInvocationScope>()

/**
 * Links an Invocation to the one whose Driver or outcome hook started it. The parent records
 * `agent.invocation.child.start`, and the returned `agent.invocation.parent.*` attributes go on the child's
 * `agent.invocation.start`.
 */
export async function linkAgentInvocationParent<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(invocation: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>): Promise<Record<string, string>> {
  const parent = activeAgentInvocationScope()
  if (!parent) return {}
  agentInvocationParents.set(invocation, parent)
  await parent.trace({
    attributes: {
      ...agentInvocationLinkAttributes(agentInvocationScope(invocation), "agent.invocation.child"),
      "gen_ai.operation.name": "invoke_agent",
      ...(invocation.telemetryAgent.name ? { "gen_ai.agent.name": invocation.telemetryAgent.name } : {}),
    },
    name: "agent.invocation.child.start",
    type: "run",
  })
  return agentInvocationLinkAttributes(parent, "agent.invocation.parent")
}

/** Records the outcome of a child Invocation on its parent as `agent.invocation.child.finish`. */
export async function traceAgentInvocationChildFinish<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  invocation: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  status: "cancelled" | "completed" | "failed",
  durationMs: number,
  error?: unknown,
): Promise<void> {
  const parent = agentInvocationParents.get(invocation)
  if (!parent) return
  await parent.trace({
    attributes: {
      ...agentInvocationLinkAttributes(agentInvocationScope(invocation), "agent.invocation.child"),
      "agent.invocation.child.durationMs": durationMs,
      "agent.invocation.child.status": status,
      ...(error !== undefined ? { "error.message": agentErrorMessage(error) } : {}),
      "gen_ai.operation.name": "invoke_agent",
      ...(invocation.telemetryAgent.name ? { "gen_ai.agent.name": invocation.telemetryAgent.name } : {}),
    },
    name: "agent.invocation.child.finish",
    type: status === "failed" ? "error" : "run",
  })
}
