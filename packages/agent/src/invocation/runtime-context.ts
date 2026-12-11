/**
 * Small helpers that build the runtime context of an Invocation: the resolved runtime context, the callback context
 * without `runtimeConfig`, the trace id, and the Agent export of a registry module.
 * This module has no state.
 */
import { createExecutionContext } from "@vite-hub/runtime"
import type { AgentRuntimeContext, AgentRegistryModule, AgentInput, AgentRuntimeConfig, ResolvedAgentRuntimeContext, AgentRunMetadata } from "../types.ts"

export function resolveRegistryModule<TContext extends AgentRuntimeContext>(
  module: AgentRegistryModule<TContext>,
): AgentInput<TContext> | undefined {
  return typeof module === "object" && module !== null && "default" in module
    // SAFETY: Registry module default exports carry the AgentInput contract for TContext.
    ? module.default as AgentInput<TContext> | undefined
    // SAFETY: Direct registry module values carry the AgentInput contract for TContext.
    : module as AgentInput<TContext>
}

export function createResolvedRuntimeContext<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentRuntimeContext<TRuntimeConfig>,
): ResolvedAgentRuntimeContext<TRuntimeConfig> {
  // SAFETY: createExecutionContext preserves the TRuntimeConfig fields of AgentRuntimeContext.
  return createExecutionContext(context) as ResolvedAgentRuntimeContext<TRuntimeConfig>
}

export function createTraceId(run?: AgentRunMetadata): string {
  return run?.runId || globalThis.crypto?.randomUUID?.() || `agent-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function createAgentCallbackContext<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentRuntimeContext<TRuntimeConfig>,
): Omit<ResolvedAgentRuntimeContext<TRuntimeConfig>, "runtimeConfig"> {
  const { runtimeConfig: _runtimeConfig, ...callbackContext } = createResolvedRuntimeContext(context)
  return callbackContext
}
