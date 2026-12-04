/*
 * Small value readers that several Channel modules share.
 * Owns: `maybeString()`, `maybeNumber()` and `maybeStrings()` for loose payload fields, `unseal()` and `cleanSecret()` for
 * sealed or plain secrets, `resolveEffectOption()` for delivery effect options, and the `isAdapter()` and `isResolver()`
 * guards for Chat SDK adapters.
 * Invariants: the readers are pure and return `undefined` for a value of the wrong shape. `resolveEffectOption()`
 * awaits a resolver and passes on its error.
 * Does not: import other Channel modules, read Server Env, or know a platform.
 */
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentCallbackContext,
  AgentChannelDeliveryEffectContext,
  AgentChatPlatformAdapter,
  AgentRuntimeConfig,
  MaybePromise,
  MaybeResolvable,
} from "../types.ts"

export function maybeString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

export function maybeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function maybeStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return
  const strings = value.filter((item): item is string => typeof item === "string" && Boolean(item))
  return strings.length ? strings : undefined
}

export async function resolveEffectOption<T, TRuntimeConfig extends AgentRuntimeConfig>(
  value: MaybeResolvable<T, AgentChannelDeliveryEffectContext<TRuntimeConfig>>,
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<T> {
  // SAFETY: This option boundary accepts only resolvers with the declared delivery context signature.
  if (typeof value === "function") return await (value as (context: AgentChannelDeliveryEffectContext<TRuntimeConfig>) => T | Promise<T>)(context)
  // SAFETY: A resolver record is invoked with the delivery context promised by the option contract.
  if (isRuntimeRecord(value) && typeof value.resolve === "function") return await (value.resolve as (context: AgentChannelDeliveryEffectContext<TRuntimeConfig>) => T | Promise<T>)(context)
  // SAFETY: Non-resolver option values already carry the generic option contract.
  return value as T
}

export function unseal(value: unknown): unknown {
  return isRuntimeRecord(value) && typeof value.unseal === "function" ? value.unseal() : value
}

export function cleanSecret(value: unknown): string | undefined {
  const secret = unseal(value)
  return typeof secret === "string" && secret.trim() ? secret.trim() : undefined
}

export function isAdapter(value: unknown): value is AgentChatPlatformAdapter {
  return isRuntimeRecord(value) && typeof value.postMessage === "function"
}

export function isResolver(value: unknown): value is { resolve: (context: AgentCallbackContext) => MaybePromise<AgentChatPlatformAdapter> } {
  return isRuntimeRecord(value) && typeof value.resolve === "function"
}
