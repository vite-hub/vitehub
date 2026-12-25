import { AsyncLocalStorage } from "node:async_hooks"

import type { TraceEvent } from "@vite-hub/runtime"

/** The Agent Invocation whose Driver or outcome hook is running. */
export interface AgentInvocationScope {
  readonly agentName?: string
  /** The telemetry ID of the Invocation. Its run span ID derives from it. */
  readonly invocationId?: string
  /** The journal record of the Invocation, when it has one. */
  readonly journal?: {
    readonly id: string
    readonly traceId: string | undefined
  }
  readonly runId?: string
  /** The trace of the Invocation. A child joins it. */
  readonly traceId?: string
  /** The tool call that is running. An Invocation that starts in it nests under that tool span. */
  readonly toolCallId?: string
  /** Records an event in the trace of the Invocation. */
  trace(event: TraceEvent): Promise<void>
}

const storageKey = Symbol.for("vitehub.agent.invocation-scope")
const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
// SAFETY: Only this module writes the global slot, always with this storage type.
const storage = (runtimeGlobal[storageKey] ||= new AsyncLocalStorage<AgentInvocationScope>()) as AsyncLocalStorage<AgentInvocationScope>

/** Runs `callback` with `scope` as the active Invocation, so an Invocation that it starts becomes a child of `scope`. */
export function runInAgentInvocationScope<T>(scope: AgentInvocationScope, callback: () => T): T {
  return storage.run(scope, callback)
}

/** The Invocation whose Driver or outcome hook is running, if any. */
export function activeAgentInvocationScope(): AgentInvocationScope | undefined {
  return storage.getStore()
}

/** The trace that an Invocation without its own trace joins when it starts inside the active Invocation. */
export function parentInvocationTrace(): { id: string, parentId: string } | undefined {
  const scope = activeAgentInvocationScope()
  const id = scope?.journal?.traceId ?? scope?.traceId
  const parentId = scope?.journal?.id ?? scope?.invocationId
  return id && parentId ? { id, parentId } : undefined
}

/** Attributes that name an Invocation: `<prefix>.id` (its record ID), `<prefix>.run.id`, `<prefix>.agent.name` and, for a parent, `<prefix>.invocation.id` and `<prefix>.tool.id`. */
export function agentInvocationLinkAttributes(scope: AgentInvocationScope, prefix: "agent.invocation.child" | "agent.invocation.parent"): Record<string, string> {
  return {
    ...(scope.journal ? { [`${prefix}.id`]: scope.journal.id } : {}),
    ...(scope.runId ? { [`${prefix}.run.id`]: scope.runId } : {}),
    ...(scope.agentName ? { [`${prefix}.agent.name`]: scope.agentName } : {}),
    ...(prefix === "agent.invocation.parent" && scope.invocationId ? { [`${prefix}.invocation.id`]: scope.invocationId } : {}),
    ...(prefix === "agent.invocation.parent" && scope.toolCallId ? { [`${prefix}.tool.id`]: scope.toolCallId } : {}),
  }
}
