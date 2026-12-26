import type { AgentInvocationContextStore, AgentUsageRecord } from "../types.ts"

export const auxiliaryUsageAggregates = new WeakSet<AgentUsageRecord>()

const auxiliaryUsage = new WeakMap<AgentInvocationContextStore, AgentUsageRecord[]>()
const driverUsage = new WeakMap<AgentInvocationContextStore, AgentUsageRecord[]>()

function append(calls: WeakMap<AgentInvocationContextStore, AgentUsageRecord[]>, context: AgentInvocationContextStore, usage: AgentUsageRecord | undefined): void {
  if (!usage) return
  const recorded = calls.get(context) ?? []
  recorded.push(usage)
  calls.set(context, recorded)
}

/** Records a model call that a Capability makes besides the Driver, such as a title. */
export function recordAuxiliaryUsage(context: AgentInvocationContextStore, usage: AgentUsageRecord | undefined): void {
  append(auxiliaryUsage, context, usage)
}

/**
 * Records one model call of a Driver that reports each call instead of one result usage, such as one Jev request
 * of `driver.ask`. The calls of such a Driver are its complete usage.
 */
export function recordDriverUsage(context: AgentInvocationContextStore, usage: AgentUsageRecord | undefined): void {
  append(driverUsage, context, usage)
}

export function hasRecordedDriverUsage(context: AgentInvocationContextStore) {
  return driverUsage.has(context)
}

export function invocationUsageWithAuxiliaryCalls(context: AgentInvocationContextStore, primary: AgentUsageRecord | undefined): AgentUsageRecord | undefined {
  const driver = driverUsage.get(context) ?? []
  const auxiliary = auxiliaryUsage.get(context) ?? []
  if (!driver.length && !auxiliary.length) return primary
  const calls = [...(primary ? [primary] : driver.length ? [] : [{}]), ...driver, ...auxiliary]
  const usage = completeUsageTotals(calls)
  const models = new Set(calls.map(call => call.model))
  const model = !primary && models.size === 1 ? calls[0]?.model : undefined
  const aggregate = { calls, ...(model ? { model } : {}), usage, ...(primary?.cost ? { cost: primary.cost } : {}), ...(primary?.run ? { run: primary.run } : {}) }
  auxiliaryUsageAggregates.add(aggregate)
  return aggregate
}

export function completeUsageTotals(calls: AgentUsageRecord[]) {
  const usage: NonNullable<AgentUsageRecord["usage"]> = {}
  for (const key of ["inputTokens", "outputTokens", "totalTokens"] as const) {
    const values = calls.map(call => call.usage?.[key])
    if (values.every((value): value is number => value !== undefined && Number.isFinite(value))) {
      usage[key] = values.reduce((total, value) => total + value, 0)
    }
  }
  return usage
}

export function hasStreamTokenCounts(record: AgentUsageRecord): boolean {
  const usage = record.usage
  return usage?.totalTokens !== undefined || usage?.inputTokens !== undefined || usage?.outputTokens !== undefined || Boolean(record.calls?.some(hasStreamTokenCounts))
}

export function streamUsageAfterChunk(chunk: unknown, previous: AgentUsageRecord | undefined, reported: AgentUsageRecord) {
  if (!previous) return reported
  if (!hasStreamTokenCounts(reported)) return { ...previous, ...reported, calls: previous.calls, usage: previous.usage }
  if (!hasStreamTokenCounts(previous)) return { ...previous, ...reported }
  if (!chunk || typeof chunk !== "object" || !("type" in chunk) || chunk.type !== "finish-step") return reported
  const calls = [...(previous.calls?.length ? previous.calls : [previous]), reported]
  return { calls, usage: completeUsageTotals(calls) }
}
