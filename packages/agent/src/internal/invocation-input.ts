import type { AgentRunInput } from "../types.ts"

const callerAbortSignals = new WeakMap<object, boolean>()

export function markAgentInvocationCallerAbortSignal(input: AgentRunInput, supplied: boolean): void {
  callerAbortSignals.set(input, supplied)
}

/** Keep trusted provenance across a local clone that retains the same live signal. */
export function copyAgentInvocationCallerAbortSignal<TInput extends AgentRunInput>(source: AgentRunInput, target: TInput): TInput {
  const supplied = callerAbortSignals.get(source)
  if (source.abortSignal === target.abortSignal && supplied !== undefined) callerAbortSignals.set(target, supplied)
  return target
}

export function agentInvocationCallerAbortSignal(input: AgentRunInput): boolean {
  return callerAbortSignals.get(input) ?? input.abortSignal !== undefined
}
