import type { AgentInvocationGetOptions, AgentInvocationRecord } from "../invocations.ts"

/**
 * Selects the `record` column with only the observations that the read options ask for. Only matching payloads leave SQLite.
 * Bind `args` before the other arguments of the statement.
 */
export function observationRecordProjection(options: AgentInvocationGetOptions = {}): { args: (number | string)[], sql: string } {
  const conditions: string[] = []
  const args: (number | string)[] = []
  if (options.observationNames) {
    conditions.push("json_extract(value, '$.name') IN (SELECT value FROM json_each(?))")
    args.push(JSON.stringify(options.observationNames))
  }
  if (options.afterSequence !== undefined) {
    conditions.push("json_extract(value, '$.sequence') > ?")
    args.push(options.afterSequence)
  }
  if (!conditions.length) return { args, sql: "record" }
  return {
    args,
    sql: `json_set(record, '$.observations', json((
  SELECT json_group_array(json(value)) FROM (
    SELECT value FROM json_each(record, '$.observations')
    WHERE ${conditions.join(" AND ")}
    ORDER BY CAST(key AS INTEGER)
  )
)))`,
  }
}

export function peakInputTokens(observations: AgentInvocationRecord["observations"]): number {
  let tokens = 0
  for (const observation of observations) {
    const value = observation.attributes?.["usage.inputTokens"]
    if (typeof value === "number" && Number.isFinite(value)) tokens = Math.max(tokens, value)
  }
  return tokens
}

export function inputTokensProjection(table: string): string {
  return `COALESCE(json_extract(summary, '$.inputTokens'), (
    SELECT MAX(0, COALESCE(MAX(tokens), 0)) FROM (
      SELECT json_extract(item.value, '$.attributes."usage.inputTokens"') AS tokens
      FROM json_each(record, '$.observations') AS item
      WHERE json_type(item.value, '$.attributes."usage.inputTokens"') IN ('real', 'integer')
      UNION ALL
      SELECT json_extract(observation, '$.attributes."usage.inputTokens"')
      FROM ${table}_observations WHERE invocation_sequence = ${table}.sequence
        AND json_type(observation, '$.attributes."usage.inputTokens"') IN ('real', 'integer')
    )
  )) AS input_tokens`
}
