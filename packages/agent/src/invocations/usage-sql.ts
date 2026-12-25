import type { AgentUsagePeriod, AgentUsageQuery } from "../usage.ts"
import { sqlTrimWhitespace } from "./sql-whitespace.ts"

export const agentUsageMetrics = ["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "cacheWriteTokens", "reasoningTokens"] as const
const metrics = agentUsageMetrics
export const agentUsageCostParts = ["w", "f1", "f2", "f3", "f4"] as const
const parts = agentUsageCostParts
const chunk = 1_000_000_000
export const agentUsageFractionDigits = 36
const fractionDigits = agentUsageFractionDigits

function text(json: string, path: string): string {
  return `CASE WHEN json_type(${json}, '${path}') = 'text' THEN json_extract(${json}, '${path}') END`
}

function trimmedText(json: string, path: string): string {
  return `NULLIF(trim(${text(json, path)}, '${sqlTrimWhitespace}'), '')`
}

function count(json: string, ...paths: string[]): string {
  const values = paths.map(path => `CASE WHEN json_type(${json}, '${path}') IN ('integer', 'real') AND json_extract(${json}, '${path}') >= 0 THEN json_extract(${json}, '${path}') END`)
  return values.length === 1 ? values[0]! : `COALESCE(${values.join(", ")})`
}

function flag(json: string, path: string): string {
  return `CASE WHEN json_type(${json}, '${path}') = 'true' THEN 1 ELSE 0 END`
}

const metricPaths: Record<typeof metrics[number], string[]> = {
  inputTokens: ["$.usage.inputTokens"],
  outputTokens: ["$.usage.outputTokens"],
  totalTokens: ["$.usage.totalTokens"],
  cachedInputTokens: ["$.usage.inputTokenDetails.cacheReadTokens", "$.usage.inputTokenDetails.cacheRead", "$.usage.inputTokenDetails.cachedTokens", "$.usage.details.cachedInputTokens"],
  cacheWriteTokens: ["$.usage.inputTokenDetails.cacheWriteTokens", "$.usage.inputTokenDetails.cacheWrite"],
  reasoningTokens: ["$.usage.outputTokenDetails.reasoningTokens", "$.usage.outputTokenDetails.reasoningOutputTokens", "$.usage.outputTokenDetails.reasoning", "$.usage.details.reasoningOutputTokens"],
}

function usageFields(json: string): string {
  return [
    ...metrics.map(metric => `${count(json, ...metricPaths[metric])} AS ${metric}0`),
    `${text(json, "$.cost.usd")} AS usdText`,
    `${flag(json, "$.cost.estimated")} AS estimated`,
  ].join(", ")
}

function ownValue(json: string, metric: typeof metrics[number]): string {
  const value = count(json, ...metricPaths[metric])
  return metric === "totalTokens" ? `COALESCE(${value}, ${count(json, ...metricPaths.inputTokens)} + ${count(json, ...metricPaths.outputTokens)})` : value
}

function validDecimal(value: string): string {
  return `${value} GLOB '[0-9]*' AND ${value} NOT GLOB '*[^0-9.]*' AND ${value} NOT GLOB '*.*.*' AND ${value} NOT GLOB '*.'`
}

function decimal(value: string): string {
  const dot = `instr(${value} || '.', '.')`
  return `CASE WHEN ${validDecimal(value)}
    AND length(ltrim(substr(${value}, 1, ${dot} - 1), '0')) <= 12
    AND length(rtrim(substr(${value}, ${dot} + 1), '0')) <= ${fractionDigits} THEN ${value} END`
}

function decimalParts(value: string, prefix: string): string {
  const dot = `instr(${value} || '.', '.')`
  const fraction = `substr(${value}, ${dot} + 1)`
  const padded = `substr(${fraction} || '${"0".repeat(fractionDigits)}', 1, ${fractionDigits})`
  return [
    `CAST(substr(${value}, 1, ${dot} - 1) AS INTEGER) AS ${prefix}w`,
    ...[1, 2, 3, 4].map(index => `CAST(substr(${padded}, ${index * 9 - 8}, 9) AS INTEGER) AS ${prefix}f${index}`),
    `length(${fraction}) AS ${prefix}scale`,
  ].join(", ")
}

function strippedScale(prefix: string): string {
  const digits = (index: number) => `length(rtrim(printf('%09d', ${prefix}f${index}), '0'))`
  return `CASE WHEN ${prefix}f4 <> 0 THEN 27 + ${digits(4)} WHEN ${prefix}f3 <> 0 THEN 18 + ${digits(3)}
    WHEN ${prefix}f2 <> 0 THEN 9 + ${digits(2)} WHEN ${prefix}f1 <> 0 THEN ${digits(1)} ELSE 0 END`
}

function carried(source: string, target: string): string {
  const total = (part: string, carry?: string) => carry ? `(${source}${part} + ${carry} / ${chunk})` : `${source}${part}`
  const f4 = total("f4")
  const f3 = total("f3", f4)
  const f2 = total("f2", f3)
  const f1 = total("f1", f2)
  return [
    `${total("w", f1)} AS ${target}w`,
    `${f1} % ${chunk} AS ${target}f1`,
    `${f2} % ${chunk} AS ${target}f2`,
    `${f3} % ${chunk} AS ${target}f3`,
    `${f4} % ${chunk} AS ${target}f4`,
  ].join(", ")
}

function partSums(source: string, target: string, when?: string): string {
  return parts.map(part => `SUM(${when ? `CASE WHEN ${when} THEN ${source}${part} END` : `${source}${part}`}) AS ${target}${part}`).join(", ")
}

function totalsObject(): string {
  return `json_patch(json_object('n', COUNT(*),
    ${metrics.map(metric => `'${metric}', SUM(${metric}), '${metric}Count', COUNT(${metric})`).join(", ")}),
    json_object('priced', SUM(hasCost), 'estimated', MAX(CASE WHEN hasCost THEN costEstimated ELSE 0 END),
    ${parts.map(part => `'${part}', CAST(SUM(CASE WHEN hasCost THEN cost${part} END) AS TEXT)`).join(", ")},
    'scale', MAX(CASE WHEN hasCost THEN costScale END)))`
}

function detailObject(): string {
  return `json_object('id', id, 'agentName', agent, 'title', title, 'status', status, 'createdAt', COALESCE(createdText, updatedColumn),
    'completedAt', completedText, 'updatedAt', COALESCE(updatedText, updatedColumn), 'model', configuredText, 'missing', missing,
    'finish', json(finish), 'recorded', json(recorded))`
}

function utcTimestamp(value: string): string {
  const date = `upper(substr(${value}, 1, 23))`
  const offset = (size: number) => `(CASE substr(${value}, -${size}, 1) WHEN '-' THEN 1 ELSE -1 END) * (CAST(substr(${value}, -${size - 1}, 2) AS INTEGER) * 60 + CAST(substr(${value}, -2) AS INTEGER))`
  const format = (time: string, modifier: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${time}, ${modifier})`
  return `CASE
    WHEN substr(${value}, 11, 1) GLOB '[Tt ]' AND substr(${value}, -6) GLOB '[+-][0-9][0-9]:[0-9][0-9]'
      THEN ${format(`upper(substr(${value}, 1, min(23, length(${value}) - 6)))`, `(${offset(6)}) || ' minutes'`)}
    WHEN substr(${value}, 11, 1) GLOB '[Tt ]' AND substr(${value}, -5) GLOB '[+-][0-9][0-9][0-9][0-9]'
      THEN ${format(`upper(substr(${value}, 1, min(23, length(${value}) - 5)))`, `(${offset(5)}) || ' minutes'`)}
    WHEN ${value} GLOB '????-??-??[Tt ]??:??:??.[0-9][0-9][0-9][0-9]*' THEN ${format(date, "'+0 seconds'")}
    ELSE ${format(`upper(${value})`, "'+0 seconds'")} END`
}

export function usageIdBindings(ids: readonly string[]): string[] | undefined {
  const maxBytes = 1_000_000
  const maxBindings = 90
  const encoder = new TextEncoder()
  const bindings: string[] = []
  let chunk: string[] = []
  let bytes = 2
  for (const id of ids) {
    const entry = JSON.stringify(id)
    const size = encoder.encode(entry).byteLength
    if (size + 2 > maxBytes) return undefined
    if (bytes + size + Number(chunk.length > 0) > maxBytes) {
      bindings.push(`[${chunk.join(",")}]`)
      if (bindings.length === maxBindings) return undefined
      chunk = []
      bytes = 2
    }
    bytes += size + Number(chunk.length > 0)
    chunk.push(entry)
  }
  bindings.push(`[${chunk.join(",")}]`)
  return bindings
}

export function agentUsageStatement(table: string, options: AgentUsageQuery, period: AgentUsagePeriod, idBindings?: readonly string[], mode?: "candidates" | "exact"): { sql: string, args: Array<string | number> } {
  const args: Array<string | number> = []
  const arg = (value: string | number) => {
    args.push(value)
    return `?${args.length}`
  }
  const bucketFormat = period.window.bucket === "hour" ? "%Y-%m-%dT%H:00:00.000Z" : "%Y-%m-%dT00:00:00.000Z"
  const from = arg(period.from)
  const filters = [
    `at >= ${from}`,
    `at <= ${arg(period.to)}`,
    ...(options.agentName !== undefined ? [`agent = ${arg(options.agentName)}`] : []),
  ]
  const status = options.status ? ` AND s.status = ${arg(options.status)}` : ""
  const earliestLocalDay = new Date(Date.parse(period.from) - 86_400_000).toISOString().slice(0, 10)
  const matchingIds = idBindings ? ` AND s.id IN (${idBindings.map(binding => `SELECT value FROM json_each(${arg(binding)})`).join(" UNION ALL ")})` : ""
  const costPart = (part: string) => `CASE costSource WHEN 'own' THEN own${part} WHEN 'calls' THEN calls${part} WHEN 'recorded' THEN recorded${part} END AS cost${part}`
  const head = `source AS MATERIALIZED (
  ${[`>= ${arg(earliestLocalDay)} AND (s.updated_at >= ${from} OR ${utcTimestamp("s.updated_at")} >= ${from})`, "= ''"].map(range => `SELECT s.id
  FROM ${table} s INDEXED BY ${table}_status_updated_at
  WHERE s.status IN ('completed', 'failed', 'cancelled')${status}${matchingIds} AND s.updated_at ${range}`).join("\n  UNION ALL\n  ")}
),
journal AS NOT MATERIALIZED (
  SELECT s.id, s.status, s.updated_at AS updatedColumn, s.agent_name AS agentColumn,
    CASE WHEN json_valid(s.record) THEN CASE WHEN json_type(s.record, '$.observations') = 'array' THEN s.record END END AS record
  FROM source JOIN ${table} s USING (id)
),
fields AS MATERIALIZED (
  SELECT id, status, updatedColumn, record IS NULL AS missing,
    COALESCE(${text("record", "$.agentName")}, agentColumn, '') AS agent,
    ${text("record", "$.title")} AS title,
    ${text("record", "$.createdAt")} AS createdText,
    ${text("record", "$.completedAt")} AS completedText,
    ${text("record", "$.updatedAt")} AS updatedText${mode === "candidates" ? "" : `,
    ${text("record", `$.annotations."agent.model.id"`)} AS configuredText`}
  FROM journal
),
dated AS MATERIALIZED (
  SELECT *, CASE WHEN missing THEN updatedColumn ELSE COALESCE(NULLIF(completedText, ''), NULLIF(updatedText, ''), createdText, '') END AS rawAt
  FROM fields
),
timed AS MATERIALIZED (
  SELECT *, ${utcTimestamp("rawAt")} AS at FROM dated
)`
  if (mode === "candidates") return { sql: `WITH ${head}\nSELECT id, agent, title FROM timed WHERE ${filters.join(" AND ")}`, args }
  const event = (keys: string[]) => `json_object('name', json_extract(j.value, '$.name'), 'attributes', json_object(${keys.map(key => `'${key}', j.value -> '$.attributes."${key}"'`).join(", ")}))`
  const events = `json_each(s.record, '$.observations') j WHERE j.type = 'object'`
  const otlpCall = `json(COALESCE(j.value -> '$.attributes."usage.record"', json_object(
    'model', COALESCE(json_extract(j.value, '$.attributes."gen_ai.request.model"'), json_extract(j.value, '$.attributes."gen_ai.response.model"')),
    'usage', json_object(
      'inputTokens', json_extract(j.value, '$.attributes."gen_ai.usage.input_tokens"'),
      'outputTokens', json_extract(j.value, '$.attributes."gen_ai.usage.output_tokens"'),
      'inputTokenDetails', json_object(
        'cacheReadTokens', json_extract(j.value, '$.attributes."gen_ai.usage.cache_read.input_tokens"'),
        'cacheWriteTokens', json_extract(j.value, '$.attributes."gen_ai.usage.cache_creation.input_tokens"'))))))`
  const evidence = `selected AS MATERIALIZED (
  SELECT *, strftime('${bucketFormat}', at) AS bucket FROM timed WHERE ${filters.join(" AND ")}
),
usageEvents AS MATERIALIZED (
  SELECT selected.id,
    CASE WHEN json_extract(s.record, '$.origin') = 'otlp' THEN
      (SELECT json_object('name', 'otlp.usage', 'attributes', json_object(
        'usage.partial', json(CASE WHEN MAX(json_extract(j.value, '$.name') = 'agent.invocation.error') THEN 'true' ELSE 'false' END),
        'usage.record', json_object('calls', json_group_array(${otlpCall})
          FILTER (WHERE json_extract(j.value, '$.name') IN ('agent.model.call.finish', 'agent.model.call.error')))))
       FROM ${events})
    ELSE (SELECT ${event(["usage.record", "vitehub.observation.truncated", "usage.partial"])}
      FROM ${events} AND (json_extract(j.value, '$.name') = 'agent.invocation.finish'
        OR (json_extract(j.value, '$.name') IN ('agent.invocation.cancelled', 'agent.invocation.error')
          AND json_type(j.value, '$.attributes."usage.partial"') = 'true'))
      ORDER BY j.key DESC LIMIT 1) END AS finish,
    (SELECT CASE WHEN count(*) > 0 THEN json_group_array(${event(["usage.costUsd", "usage.hasCost", "usage.costEstimated", "usage.costSource"])}) END
      FROM ${events} AND json_extract(j.value, '$.name') = 'agent.usage.recorded') AS recorded
  FROM selected JOIN ${table} s USING (id) WHERE NOT missing
),
evidence AS MATERIALIZED (
  SELECT selected.*, usageEvents.finish, usageEvents.recorded
  FROM selected LEFT JOIN usageEvents USING (id)
)`
  if (mode === "exact") return { sql: `WITH ${head}, ${evidence}\nSELECT ${detailObject()} AS data FROM evidence`, args }
  const after = period.after
    ? `WHERE at < ${arg(period.after.at)} OR (at = ${arg(period.after.at)} AND id < ${arg(period.after.id)})`
    : ""
  const partial = `CASE WHEN json_extract(finish, '$.name') NOT IN ('agent.invocation.finish', 'otlp.usage') THEN 1 ELSE 0 END`
  const sql = `WITH RECURSIVE ${head}, ${evidence},
projected AS MATERIALIZED (
  SELECT id, agent, status, at, bucket, missing, configuredText,
    CASE WHEN ${partial} = 0 THEN recorded END AS recorded,
    CASE WHEN json_extract(finish, '$.name') = 'otlp.usage' THEN ${flag("finish", `$.attributes."usage.partial"`)} ELSE 0 END AS partialOtlp,
    (${partial} OR ${flag("finish", `$.attributes."vitehub.observation.truncated"`)}) AS truncated,
    CASE WHEN json_type(finish, '$.attributes."usage.record"') = 'object' THEN json_extract(finish, '$.attributes."usage.record"') END AS rec
  FROM evidence
),
own AS MATERIALIZED (
  SELECT projected.*, COALESCE(${trimmedText("rec", "$.model")}, NULLIF(trim(configuredText, '${sqlTrimWhitespace}'), '')) AS model,
    CASE WHEN truncated = 0 AND json_type(rec, '$.calls') = 'array' THEN json_array_length(rec, '$.calls') ELSE 0 END AS callCount,
    ${usageFields("rec")}
  FROM projected
),
ownCost AS MATERIALIZED (
  SELECT own.*, ${decimal("usdText")} AS usd FROM own
),
ownParts AS MATERIALIZED (
  SELECT ownCost.*, ${decimalParts("usd", "own")} FROM ownCost
),
callTree(id, agent, bucket, rootModel, inherited, node, ${[...metrics, "cost"].map(metric => `covered${metric}`).join(", ")}) AS (
  SELECT o.id, o.agent, o.bucket, o.model, o.model, CASE WHEN c.type = 'object' THEN c.value END, ${[...metrics, "cost"].map(() => "0").join(", ")}
  FROM own o, json_each(o.rec, '$.calls') c WHERE o.callCount > 0
  UNION ALL
  SELECT t.id, t.agent, t.bucket, t.rootModel, COALESCE(${trimmedText("t.node", "$.model")}, t.inherited), CASE WHEN c.type = 'object' THEN c.value END,
    ${metrics.map(metric => `t.covered${metric} OR ${ownValue("t.node", metric)} IS NOT NULL`).join(", ")},
    t.coveredcost OR ${decimal(text("t.node", "$.cost.usd"))} IS NOT NULL
  FROM callTree t, json_each(t.node, '$.calls') c WHERE json_type(t.node, '$.calls') = 'array'
),
callNodes AS MATERIALIZED (
  SELECT id, agent, bucket, ${[...metrics, "cost"].map(metric => `covered${metric}`).join(", ")},
    CASE WHEN json_type(node, '$.calls') = 'array' AND json_array_length(node, '$.calls') > 0 THEN 1 ELSE 0 END AS hasCalls,
    CASE WHEN node IS NULL THEN COALESCE(rootModel, 'Unknown model') ELSE COALESCE(${trimmedText("node", "$.model")}, inherited, 'Unknown model') END AS modelKey,
    ${usageFields("node")}
  FROM callTree
),
callCost AS MATERIALIZED (
  SELECT callNodes.*, ${decimal("usdText")} AS usd FROM callNodes
),
nodes AS MATERIALIZED (
  SELECT id, agent, bucket, modelKey, hasCalls, ${[...metrics, "cost"].map(metric => `covered${metric}`).join(", ")},
    inputTokens0 AS inputTokens, outputTokens0 AS outputTokens, COALESCE(totalTokens0, inputTokens0 + outputTokens0) AS totalTokens,
    cachedInputTokens0 AS cachedInputTokens, cacheWriteTokens0 AS cacheWriteTokens, reasoningTokens0 AS reasoningTokens,
    usd, usd IS NULL AND (${validDecimal("usdText")}) AS wide, estimated, ${decimalParts("usd", "cost")}
  FROM callCost
),
callSums AS MATERIALIZED (
  SELECT id,
    ${metrics.map(metric => `SUM(CASE WHEN NOT covered${metric} THEN ${metric} END) AS ${metric}, SUM(NOT covered${metric} AND ${metric} IS NULL AND NOT hasCalls) AS ${metric}Gaps`).join(", ")},
    SUM(NOT coveredcost AND usd IS NULL AND NOT hasCalls) AS costGaps, MAX(CASE WHEN NOT coveredcost AND usd IS NOT NULL THEN estimated ELSE 0 END) AS estimated,
    ${partSums("cost", "sum", "NOT coveredcost")}
  FROM nodes GROUP BY id
),
callTotals AS MATERIALIZED (
  SELECT callSums.*, ${carried("sum", "calls")} FROM callSums
),
recordedItems AS MATERIALIZED (
  SELECT o.id,
    CASE WHEN json_type(j.value, '$.attributes."usage.hasCost"') = 'false' THEN NULL ELSE ${text("j.value", `$.attributes."usage.costUsd"`)} END AS usdText,
    ${flag("j.value", `$.attributes."usage.costEstimated"`)} AS estimated
  FROM ownCost o, json_each(o.recorded) j
  WHERE o.usd IS NULL AND o.rec IS NOT NULL
),
recordedCost AS MATERIALIZED (
  SELECT recordedItems.*, ${decimal("usdText")} AS usd FROM recordedItems
),
recordedParts AS MATERIALIZED (
  SELECT recordedCost.*, ${decimalParts("usd", "cost")} FROM recordedCost
),
recordedSums AS MATERIALIZED (
  SELECT id, COUNT(*) AS n, COUNT(usd) AS costCount, MAX(estimated) AS estimated, ${partSums("cost", "sum")}
  FROM recordedParts GROUP BY id
),
recordedTotals AS MATERIALIZED (
  SELECT recordedSums.*, ${carried("sum", "recorded")} FROM recordedSums
),
usageFill AS MATERIALIZED (
  SELECT o.*,
    o.rec IS NOT NULL AND (o.model IS NOT NULL OR ${metrics.map(metric => `o.${metric}0 IS NOT NULL`).join(" OR ")} OR o.usd IS NOT NULL OR o.callCount > 0) AS defined,
    o.callCount > 0 AND cs.costGaps = 0 AS callsPriced, cs.estimated AS callsEstimated, ${parts.map(part => `cs.calls${part}`).join(", ")},
    rs.n AS recordedN, rs.costCount AS recordedCostCount, rs.estimated AS recordedEstimated, ${parts.map(part => `rs.recorded${part}`).join(", ")},
    ${metrics.map(metric => `CASE WHEN o.callCount > 0 AND cs.${metric}Gaps = 0 THEN cs.${metric} END AS call${metric}`).join(", ")}
  FROM ownParts o LEFT JOIN callTotals cs ON cs.id = o.id LEFT JOIN recordedTotals rs ON rs.id = o.id
),
usageSource AS MATERIALIZED (
  SELECT *, CASE WHEN usd IS NOT NULL THEN 'own'
    WHEN callsPriced THEN 'calls'
    WHEN defined AND recordedN > 0 AND recordedCostCount = recordedN THEN 'recorded' END AS costSource
  FROM usageFill
),
usage AS MATERIALIZED (
  SELECT id, at, status, agent, bucket, missing, (truncated OR partialOtlp) AS truncated, defined, callCount, model,
    ${metrics.map(metric => metric === "totalTokens"
      ? `COALESCE(totalTokens0, inputTokens0 + outputTokens0, calltotalTokens) AS totalTokens`
      : `COALESCE(${metric}0, call${metric}) AS ${metric}`).join(", ")},
    costSource IS NOT NULL AS hasCost,
    CASE costSource WHEN 'own' THEN estimated WHEN 'calls' THEN callsEstimated WHEN 'recorded' THEN recordedEstimated ELSE 0 END AS costEstimated,
    ${parts.map(costPart).join(", ")},
    CASE costSource WHEN 'own' THEN ownscale ELSE NULL END AS ownScale
  FROM usageSource
),
costed AS MATERIALIZED (
  SELECT *, CASE WHEN hasCost THEN COALESCE(ownScale, ${strippedScale("cost")}) END AS costScale,
    CASE WHEN hasCost THEN ${strippedScale("cost")} END AS pairScale
  FROM usage
),
callPairSums AS MATERIALIZED (
  SELECT id, agent, bucket, modelKey, COUNT(*) AS n,
    ${metrics.map(metric => `SUM(${metric}) AS ${metric}, COUNT(${metric}) AS ${metric}Count`).join(", ")},
    COUNT(usd) AS costCount, MAX(estimated) AS estimated, ${partSums("cost", "sum")}
  FROM nodes WHERE NOT hasCalls GROUP BY id, modelKey
),
callPairTotals AS MATERIALIZED (
  SELECT callPairSums.*, ${carried("sum", "cost")} FROM callPairSums
),
pairs AS MATERIALIZED (
  SELECT agent, bucket, modelKey AS model,
    ${metrics.map(metric => `CASE WHEN ${metric}Count = n THEN ${metric} END AS ${metric}`).join(", ")},
    costCount = n AS hasCost, estimated AS costEstimated, ${parts.map(part => `cost${part}`).join(", ")}, ${strippedScale("cost")} AS costScale
  FROM callPairTotals
  UNION ALL
  SELECT agent, bucket, COALESCE(model, 'Unknown model'), ${metrics.join(", ")}, hasCost, costEstimated, ${parts.map(part => `cost${part}`).join(", ")}, pairScale
  FROM costed WHERE defined AND callCount = 0
),
page AS MATERIALIZED (
  SELECT id, at FROM selected ${after} ORDER BY at DESC, id DESC LIMIT 51
),
expensive AS MATERIALIZED (
  SELECT id, at, costw, printf('%09d%09d%09d%09d', costf1, costf2, costf3, costf4) AS fraction
  FROM costed WHERE hasCost AND NOT missing ORDER BY costw DESC, fraction DESC, at DESC, id DESC LIMIT 10
)
SELECT * FROM (
  SELECT 'total' AS kind, NULL AS key, NULL AS model,
    json_insert(${totalsObject()}, '$.partial', MAX(missing OR truncated OR totalTokens IS NULL), '$.exact',
      EXISTS (SELECT 1 FROM nodes WHERE wide) OR
      EXISTS (SELECT 1 FROM ownCost WHERE usd IS NULL AND (${validDecimal("usdText")})) OR
      EXISTS (SELECT 1 FROM recordedCost WHERE usd IS NULL AND (${validDecimal("usdText")}))) AS data
  FROM costed
  UNION ALL SELECT 'bucket', bucket, NULL, ${totalsObject()} FROM costed GROUP BY bucket
  UNION ALL SELECT 'agent', agent, NULL, json_insert(${totalsObject()}, '$.errors', SUM(status = 'failed'),
    '$.configuredModels', json_group_array(DISTINCT model) FILTER (WHERE NOT defined AND model IS NOT NULL)) FROM costed GROUP BY agent
  UNION ALL SELECT 'model', NULL, model, json_insert(${totalsObject()}, '$.agents', json_group_array(DISTINCT agent)) FROM pairs GROUP BY model
)
UNION ALL SELECT * FROM (
  SELECT 'bucketModel', bucket, model, ${totalsObject()} FROM pairs GROUP BY bucket, model
  UNION ALL SELECT * FROM (SELECT 'page', NULL, NULL, ${detailObject()} FROM page JOIN evidence USING (id) ORDER BY page.at DESC, id DESC)
  UNION ALL SELECT * FROM (SELECT 'expensive', NULL, NULL, ${detailObject()} FROM expensive JOIN evidence USING (id)
    ORDER BY costw DESC, fraction DESC, expensive.at DESC, id DESC)
)`
  return { sql, args }
}
