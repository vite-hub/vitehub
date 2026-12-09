import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentCallbackContext,
  AgentChannelDeliveryEffectContext,
  AgentChatPlatformAdapter,
  AgentRuntimeConfig,
  MaybePromise,
  MaybeResolvable,
} from "../types.ts"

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

export function isAdapter(value: unknown): value is AgentChatPlatformAdapter {
  return isRuntimeRecord(value) && typeof value.postMessage === "function"
}

export function isResolver(value: unknown): value is { resolve: (context: AgentCallbackContext) => MaybePromise<AgentChatPlatformAdapter> } {
  return isRuntimeRecord(value) && typeof value.resolve === "function"
}
