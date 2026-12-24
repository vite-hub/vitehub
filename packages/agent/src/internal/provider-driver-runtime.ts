import type { createProviderAgentAdapter, inspectAgentProvider } from "../provider-agent.ts"

/** The provider Agent runtime that `codexDriver()` and `claudeCodeDriver()` load on first use. */
export interface ProviderAgentRuntime {
  createProviderAgentAdapter: typeof createProviderAgentAdapter
  inspectAgentProvider: typeof inspectAgentProvider
}

export type ProviderAgentRuntimeLoader = () => Promise<ProviderAgentRuntime>

/**
 * Keys the provider Agent runtime loader on a provider Driver. Only the Driver factories set it,
 * so an app that never calls one does not bundle the provider runtime.
 * The registered symbol stays the same when a host loads this module more than once.
 */
// SAFETY: Symbol.for returns the registry symbol used by this module; the unique type prevents unrelated keys.
export const providerAgentRuntime: unique symbol = Symbol.for("vitehub.agent.providerAgentRuntime") as never

/** The Driver that failed and the Driver that runs next, as `fallbackDriver()` reports them. */
export interface FallbackDriverEvent {
  error: unknown
  from: { kind: string, model?: string }
  to: { kind: string, model?: string }
}

export interface FallbackDriverOptions {
  /** Called each time a Driver fails and the next one runs, for example to log the error. */
  onFallback?: (event: FallbackDriverEvent) => void
}

/** What `fallbackDriver()` stores on the first Driver: the Drivers that run after it. */
export interface ProviderDriverFallbacks extends FallbackDriverOptions {
  drivers: readonly object[]
}

/** Keys the next Drivers on the Driver that `fallbackDriver()` returns. A symbol key stays on the Driver when a Channel changes its options. */
// SAFETY: The registry symbol is the one value of this unique type, so only fallbackDriver() can key a Driver with it.
export const providerDriverFallbacks: unique symbol = Symbol.for("vitehub.agent.providerDriverFallbacks") as never
