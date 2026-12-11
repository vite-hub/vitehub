/**
 * Decides if an Invocation failure is a cancellation: the error, or one of its causes, is the abort reason of the run.
 * The first decision for an error and an abort signal is kept, so a later cleanup step that sees the same error gets
 * the same answer. The module holds that memo in one WeakMap, keyed by the error object.
 * This module does not cancel an Invocation and does not trace the failure.
 */
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isAgentInvocationAbortError, markAgentInvocationCancellationFailure } from "../internal/invocation-cancellation.ts"

const invocationFailureCancellation = new WeakMap<object, WeakMap<AbortSignal, boolean>>()

export function invocationFailureWasCancelled(error: unknown, signal: AbortSignal | undefined): boolean {
  if (!signal) return false
  if (isRuntimeRecord(error)) {
    const classifications = invocationFailureCancellation.get(error) ?? new WeakMap<AbortSignal, boolean>()
    const classified = classifications.get(signal)
    if (classified !== undefined) return classified
    const cancelled = classifyInvocationFailureCancellation(error, signal)
    classifications.set(signal, cancelled)
    invocationFailureCancellation.set(error, classifications)
    return cancelled
  }
  return classifyInvocationFailureCancellation(error, signal)
}

function classifyInvocationFailureCancellation(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted) return false
  const seen = new Set<unknown>()
  const pending: unknown[] = [error]
  while (pending.length) {
    const current = pending.pop()
    if (current === signal.reason) return true
    if (!isRuntimeRecord(current) || seen.has(current)) continue
    seen.add(current)
    try {
      pending.push(Reflect.get(current, "cause"))
    }
    catch {
      // Error objects may throw from custom cause getters.
    }
    try {
      const errors: unknown = Reflect.get(current, "errors")
      if (Array.isArray(errors)) pending.push(...errors)
    }
    catch {
      // Aggregate errors may throw from custom errors getters.
    }
    if (current === error && isAgentInvocationAbortError(current)) {
      markAgentInvocationCancellationFailure(current, signal.reason)
      return true
    }
  }
  return false
}
