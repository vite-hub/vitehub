export const consoleActiveInvocationPollMs = 5_000
export const consoleIdleInvocationPollMs = 30_000

/** Whether any loaded, remaining, or selected Invocation is still pending or running. */
export function hasActiveConsoleInvocations(
  invocations: readonly { status: string }[],
  remaining: readonly string[],
  detailStatus?: string,
): boolean {
  return detailStatus === "pending"
    || detailStatus === "running"
    || invocations.some(item => item.status === "pending" || item.status === "running")
    || remaining.some(status => status === "pending" || status === "running")
}

/**
 * Polling interval for the Console Agent Invocations list: paused when hidden or on a non-retryable failure, fast while
 * an Invocation is pending or running, and slow while idle.
 */
export function resolveConsoleInvocationListPollInterval(state: {
  enabled: boolean
  error: unknown
  hasActiveInvocations: boolean
  retryableError: boolean
}): false | number {
  if (!state.enabled) return false
  if (state.error) return state.retryableError ? consoleActiveInvocationPollMs : false
  return state.hasActiveInvocations ? consoleActiveInvocationPollMs : consoleIdleInvocationPollMs
}
