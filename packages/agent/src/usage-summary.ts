export interface AgentUsageCost {
  display: string
  estimated: boolean
  source: string
  usd: string
}

export interface AgentInvocationUsage {
  cacheWriteTokens?: number
  cachedInputTokens?: number
  calls?: AgentInvocationUsage[]
  cost?: AgentUsageCost
  inputTokens?: number
  model?: string
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
}

export interface AgentUsageDecimal {
  scale: number
  units: bigint
}

/** An observation as the usage projection reads it. */
export interface AgentUsageObservation {
  name?: string
  attributes?: Readonly<Record<string, unknown>>
}

/**
 * A journal row that the usage projection reads: an Invocation summary and its usage observations.
 * An `AgentInvocationRecord` is a source. A source without `observations` is a row whose record could not be read.
 */
export interface AgentUsageSource {
  origin?: string
  id: string
  agentName?: string
  title?: string
  status: string
  createdAt: string
  completedAt?: string
  updatedAt: string
  annotations?: Readonly<Record<string, unknown>>
  observations?: readonly AgentUsageObservation[]
  usage?: AgentInvocationUsage
  usageIncomplete?: boolean
}

const modelAnnotation = "agent.model.id"

function readObject(value: unknown): Record<string, unknown> | undefined {
  return (typeof value === "object" || typeof value === "function") && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function detailNumber(details: unknown, ...keys: string[]): number | undefined {
  const value = readObject(details)
  if (!value) return
  for (const key of keys) {
    const resolved = finiteNumber(value[key])
    if (resolved !== undefined) return resolved
  }
}

export function usageDecimal(value: string | undefined): AgentUsageDecimal | undefined {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return
  const [whole, fraction = ""] = value.split(".")
  return { scale: fraction.length, units: BigInt(`${whole}${fraction}`) }
}

export function usageString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

export function addUsageDecimal(left: AgentUsageDecimal, right: AgentUsageDecimal): AgentUsageDecimal {
  const scale = Math.max(left.scale, right.scale)
  return {
    scale,
    units: left.units * 10n ** BigInt(scale - left.scale) + right.units * 10n ** BigInt(scale - right.scale),
  }
}

export function usageDecimalString(value: AgentUsageDecimal): string {
  if (value.scale === 0) return value.units.toString()
  const scale = 10n ** BigInt(value.scale)
  const whole = value.units / scale
  const fraction = (value.units % scale).toString().padStart(value.scale, "0").replace(/0+$/, "")
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

function allPresent<T>(values: Array<T | undefined>): values is T[] {
  return values.every(value => value !== undefined)
}

function sumNumber(values: Array<number | undefined>): number | undefined {
  if (!values.length || !allPresent(values)) return
  return values.reduce((total, value) => total + value, 0)
}

function sumCost(values: Array<AgentUsageCost | undefined>): AgentUsageCost | undefined {
  const decimals = values.map(value => usageDecimal(value?.usd))
  if (!decimals.length || !allPresent(decimals)) return
  const total = decimals.reduce(addUsageDecimal, { scale: 0, units: 0n })
  const estimated = values.some(value => value?.estimated === true)
  const sources = [...new Set(values.flatMap(value => (value?.source ? [value.source] : [])))]
  const usd = usageDecimalString(total)
  return {
    display: `${estimated ? "~" : ""}$${usd}`,
    estimated,
    source: sources.length === 1 && sources[0] ? sources[0] : "mixed",
    usd,
  }
}

function otlpModelUsageRecord(attributes: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const inputTokens = attributes["gen_ai.usage.input_tokens"]
  const outputTokens = attributes["gen_ai.usage.output_tokens"]
  return {
    model: attributes["gen_ai.request.model"] ?? attributes["gen_ai.response.model"],
    usage: {
      inputTokenDetails: {
        cacheReadTokens: attributes["gen_ai.usage.cache_read.input_tokens"],
        cacheWriteTokens: attributes["gen_ai.usage.cache_creation.input_tokens"],
      },
      inputTokens: typeof inputTokens === "number" ? inputTokens : undefined,
      outputTokens: typeof outputTokens === "number" ? outputTokens : undefined,
    },
  }
}

/** Projects a `usage.record` value: token counts, cost and per-call rows. */
export function usageNode(value: unknown, includeCalls = true, inheritedModel?: string): AgentInvocationUsage | undefined {
  const record = readObject(value)
  if (!record) return
  const usage = readObject(record.usage)
  const inputDetails = readObject(usage?.inputTokenDetails)
  const outputDetails = readObject(usage?.outputTokenDetails)
  const usageDetails = readObject(usage?.details)
  const cost = readObject(record.cost)
  const costUsd = usageString(cost?.usd)
  const costValue = usageDecimal(costUsd)
  const projectedCost: AgentUsageCost | undefined = costValue === undefined || costUsd === undefined
    ? undefined
    : {
        display: usageString(cost?.display) ?? `$${costUsd}`,
        estimated: cost?.estimated === true,
        source: usageString(cost?.source) ?? "provider",
        usd: costUsd,
      }
  const model = usageString(record.model)?.trim() || inheritedModel
  const rawCalls = includeCalls && Array.isArray(record.calls) ? record.calls : []
  const directCalls = rawCalls.map(call => usageNode(call, true, model))
  const calls = directCalls.flatMap(projected => projected?.calls?.length ? projected.calls : [projected ?? {}])
  const inputTokens = finiteNumber(usage?.inputTokens)
  const outputTokens = finiteNumber(usage?.outputTokens)
  const totalTokens = finiteNumber(usage?.totalTokens)
  const reasoningTokens = detailNumber(outputDetails, "reasoningTokens", "reasoningOutputTokens", "reasoning")
    ?? detailNumber(usageDetails, "reasoningOutputTokens")
  const cachedInputTokens = detailNumber(inputDetails, "cacheReadTokens", "cacheRead", "cachedTokens")
    ?? detailNumber(usageDetails, "cachedInputTokens")
  const cacheWriteTokens = detailNumber(inputDetails, "cacheWriteTokens", "cacheWrite")
  const projected: AgentInvocationUsage = {
    ...(model ? { model } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined
      ? { totalTokens }
      : inputTokens !== undefined && outputTokens !== undefined
        ? { totalTokens: inputTokens + outputTokens }
        : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(projectedCost ? { cost: projectedCost } : {}),
    ...(calls.length ? { calls } : {}),
  }
  if (reasoningTokens !== undefined) projected.reasoningTokens = reasoningTokens
  if (rawCalls.length && allPresent(directCalls)) {
    const assign = <Key extends keyof AgentInvocationUsage>(key: Key, value: AgentInvocationUsage[Key]) => {
      if (projected[key] === undefined && value !== undefined) projected[key] = value
    }
    assign("inputTokens", sumNumber(directCalls.map(call => call.inputTokens)))
    assign("outputTokens", sumNumber(directCalls.map(call => call.outputTokens)))
    assign("totalTokens", sumNumber(directCalls.map(call => call.totalTokens)))
    assign("cachedInputTokens", sumNumber(directCalls.map(call => call.cachedInputTokens)))
    assign("cacheWriteTokens", sumNumber(directCalls.map(call => call.cacheWriteTokens)))
    assign("reasoningTokens", sumNumber(directCalls.map(call => call.reasoningTokens)))
    assign("cost", sumCost(directCalls.map(call => call.cost)))
  }
  return Object.keys(projected).length ? projected : undefined
}

/**
 * Projects the usage record of a finish observation. A long result text also marks the observation truncated, but
 * the Agent keeps the scalar totals of `usage.record` when it bounds the observation. A truncated observation keeps
 * those totals and drops per-call rows, because a bounded call list can be incomplete.
 */
export function finishUsage(value: unknown, truncated: boolean, configuredModel?: string): AgentInvocationUsage | undefined {
  const projected = usageNode(value, !truncated, configuredModel)
  if (!truncated || !projected) return projected
  const { calls: _calls, ...scalar } = projected
  return scalar
}

/**
 * Adds the cost of the `agent.usage.recorded` observations to a finish usage without one. An imported session can
 * price its usage after the run. Every usage observation must carry a cost, or the cost stays unknown.
 */
export function withRecordedCost(
  usage: AgentInvocationUsage | undefined,
  observations: readonly AgentUsageObservation[],
): AgentInvocationUsage | undefined {
  if (!usage || usage.cost) return usage
  const costs: Array<AgentUsageCost | undefined> = []
  for (const observation of observations) {
    if (observation.name !== "agent.usage.recorded") continue
    const { attributes } = observation
    const usd = usageString(attributes?.["usage.costUsd"])
    if (!usd || attributes?.["usage.hasCost"] === false || usageDecimal(usd) === undefined) {
      costs.push(undefined)
      continue
    }
    const source = usageString(attributes?.["usage.costSource"])
    costs.push({ display: "", estimated: attributes?.["usage.costEstimated"] === true, source: source ?? "provider", usd })
  }
  const cost = sumCost(costs)
  return cost ? { ...usage, cost } : usage
}

export function configuredModelOf(source: Pick<AgentUsageSource, "annotations">): string | undefined {
  return usageString(readObject(source.annotations)?.[modelAnnotation])?.trim()
}

export function usageProjection(source: AgentUsageSource): { incomplete: boolean, usage?: AgentInvocationUsage } {
  const observations = source.observations ?? []
  if (source.origin === "otlp") {
    const calls = observations.flatMap(({ name, attributes }) => {
      if (name !== "agent.model.call.finish" && name !== "agent.model.call.error") return []
      return [readObject(attributes?.["usage.record"]) ?? otlpModelUsageRecord(attributes ?? {})]
    })
    const usage = withRecordedCost(usageNode({ calls }), observations)
    const incomplete = observations.some(event => event.name === "agent.invocation.error") || (calls.length > 0 && usage?.totalTokens === undefined)
    return { incomplete, usage }
  }
  for (let index = observations.length - 1; index >= 0; index--) {
    const observation = observations[index]
    if (!observation) continue
    if (observation.name === "otlp.usage") {
      const usage = withRecordedCost(usageNode(observation.attributes?.["usage.record"]), observations)
      return { incomplete: observation.attributes?.["usage.partial"] === true || Boolean(usage?.calls?.length && usage.totalTokens === undefined), usage }
    }
    const partial = (observation.name === "agent.invocation.cancelled" || observation.name === "agent.invocation.error")
      && observation.attributes?.["usage.partial"] === true
    const importedError = observation.name === "agent.invocation.error" && observation.attributes?.["runtime.name"] === "import"
    if (!partial && !importedError && observation.name !== "agent.invocation.finish") continue
    const incomplete = partial || observation.attributes?.["vitehub.observation.truncated"] === true
    const usage = finishUsage(observation.attributes?.["usage.record"], incomplete, configuredModelOf(source))
    return { incomplete, usage: partial ? usage : withRecordedCost(usage, observations) }
  }
  return { incomplete: false }
}

/** The usage of one Invocation record, from its OTLP model calls or last terminal usage observation. */
export function invocationUsage(source: AgentUsageSource): AgentInvocationUsage | undefined {
  return usageProjection(source).usage
}

/** Summarized usage fields persisted on an Invocation summary at write time. */
export function summaryUsageFields(source: AgentUsageSource): { usage?: AgentInvocationUsage, usageIncomplete: boolean } {
  const projection = usageProjection(source)
  return {
    ...(projection.usage ? { usage: projection.usage } : {}),
    usageIncomplete: projection.incomplete,
  }
}
