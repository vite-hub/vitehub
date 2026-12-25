import { capabilityQuotaSymbol, defineCapability } from "../capability-runtime.ts"
import type { SettleAgentQuota } from "../capability-runtime.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { AgentCapabilityDefinition, AgentCapabilityRuntimeContext, AgentInvoker, AgentUsage, MaybePromise } from "../types.ts"

type TokenMeter = { meter: string, reserve: number }

export type QuotasOptions = (
  | { runs: string, tokens?: TokenMeter }
  | { runs?: string, tokens: TokenMeter }
) & {
  subject?: (context: AgentCapabilityRuntimeContext) => MaybePromise<string | null | undefined>
}

function defaultSubject(invoker: AgentInvoker) {
  const user = invoker.meta?.authUserId
  if (typeof user === "string") return user
  if (invoker.kind !== "anonymous" && invoker.kind !== "chat") return invoker.id
}

function tokenCount(usage: AgentUsage | undefined, reserve: number) {
  if (usage?.totalTokens !== undefined) return usage.totalTokens
  const { inputTokens, outputTokens } = usage ?? {}
  if (inputTokens === undefined && outputTokens === undefined) return
  if (inputTokens !== undefined && outputTokens !== undefined) return inputTokens + outputTokens
  return Math.max(reserve, inputTokens ?? 0, outputTokens ?? 0)
}

export function quotas({ runs, tokens, subject }: QuotasOptions): AgentCapabilityDefinition {
  if ((!runs && !tokens) || (tokens && (!tokens.meter || tokens.meter === runs || !Number.isSafeInteger(tokens.reserve) || tokens.reserve < 1))) {
    throw agentDiagnostics.AGENT_QUOTAS_METERS_INVALID()
  }
  return Object.assign(defineCapability({ id: "quotas", metadata: { kind: "quotas", runs, tokens }, instructionCoverage: false }), {
    async [capabilityQuotaSymbol](context: AgentCapabilityRuntimeContext): Promise<SettleAgentQuota> {
      const id = subject ? await subject(context) : defaultSubject(context.invoker)
      if (!id?.trim()) throw agentDiagnostics.AGENT_QUOTAS_SUBJECT_REQUIRED()
      // doctor-disable-next-line vitehub/prefer-vite-hub-imports -- vite-hub depends on this package, so it cannot import the vite-hub facade.
      const { quotas: plans } = await import("@vite-hub/quotas").catch((cause: unknown) => {
        throw agentDiagnostics.AGENT_QUOTAS_UNAVAILABLE({ cause })
      })
      const [error, hold] = await plans.reserve(id, {
        ...(runs && { [runs]: 1 }),
        ...(tokens && { [tokens.meter]: tokens.reserve }),
      })
      if (error) throw error
      const signal = context.abortSignal
      if (signal?.aborted) {
        await hold.release()
        signal.throwIfAborted()
      }
      return async (status, usage) => {
        const count = tokens && tokenCount(usage, tokens.reserve)
        if (status !== "completed" && !tokens) return await hold.release()
        if (status === "failed" && count === undefined) return await hold.release()
        const [failure] = await hold.commit({
          ...(runs && { [runs]: status === "completed" ? 1 : 0 }),
          ...(tokens && { [tokens.meter]: count ?? tokens.reserve }),
        })
        if (failure) throw failure
      }
    },
  })
}
