/**
 * The `traces.*` operations: runs of this app and runs ingested over OTLP, read as spans with one summary line each.
 * They read the same journal and the same section grant as `invocations.get`.
 */
import { agentTraceObservationNames, agentTraceSpans, agentTraceSummary, ingestOtlpTraces } from "@vite-hub/agent"

import { consoleHttpError } from "../../console/runtime/server/http-error.ts"
import { getConsoleInvocations, isEmptyConsoleJournal } from "../../console/runtime/server/invocations.ts"
import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts"

import type { AgentInvocationRecord, AgentInvocationRecordStatus, AgentInvocationSummary, AgentTraceSpan, AgentTraceSummary } from "@vite-hub/agent"

export interface ConsoleTrace {
  agent?: string
  id: string
  origin: "native" | "otlp"
  session?: string
  startedAt: string
  status: AgentInvocationRecordStatus
  summary: AgentTraceSummary
  /** The journal dropped some observations of this run, so the counts can be low. */
  truncated?: true
}

export interface ConsoleTraceListInput {
  agent?: string | undefined
  cursor?: string | undefined
  limit?: number | undefined
  origin?: "native" | "otlp" | undefined
  session?: string | undefined
  status?: AgentInvocationRecordStatus | undefined
}

const defaultListLimit = 20
const maximumListLimit = 50
const defaultSpanLimit = 100
const maximumSpanLimit = 200
const maximumListPages = 20

function bounded(value: number | undefined, fallback: number, maximum: number): number {
  return Math.min(Math.max(value ?? fallback, 1), maximum)
}

function originOf(record: Pick<AgentInvocationSummary, "origin">): ConsoleTrace["origin"] {
  return record.origin === "otlp" ? "otlp" : "native"
}

function traceOf(record: AgentInvocationRecord, spans: readonly AgentTraceSpan[]): ConsoleTrace {
  return {
    ...(record.agentName ? { agent: record.agentName } : {}),
    id: record.id,
    origin: originOf(record),
    ...(record.threadId ? { session: record.threadId } : {}),
    startedAt: record.startedAt ?? record.createdAt,
    status: record.status,
    summary: agentTraceSummary(record, spans),
    ...(record.observationsTruncated ? { truncated: true as const } : {}),
  }
}

async function readTrace(id: string, content = false): Promise<{ record: AgentInvocationRecord, spans: AgentTraceSpan[] }> {
  const record = await getConsoleInvocations().get(id, { observationNames: agentTraceObservationNames })
  if (!record) throw consoleHttpError(404, viteHubErrorDiagnostics.VITE_HUB_TRACE_NOT_FOUND({ id }))
  return { record, spans: agentTraceSpans(record.observations, { content }) }
}

function matches(summary: AgentInvocationSummary, input: ConsoleTraceListInput): boolean {
  return (!input.session || summary.threadId === input.session) && (!input.origin || originOf(summary) === input.origin)
}

/** One page of runs, newest first, filtered by Agent, session, origin, and status. */
export async function listConsoleTraces(input: ConsoleTraceListInput): Promise<{ cursor?: string, traces: ConsoleTrace[] }> {
  const limit = bounded(input.limit, defaultListLimit, maximumListLimit)
  const journal = getConsoleInvocations()
  const traces: ConsoleTrace[] = []
  let cursor = input.cursor
  for (let page = 0; page < maximumListPages && traces.length < limit; page += 1) {
    const result = await journal.list({
      ...(input.agent ? { agentName: input.agent } : {}),
      ...(cursor ? { cursor } : {}),
      limit: limit - traces.length,
      ...(input.status ? { status: input.status } : {}),
    })
    const ids = result.invocations.filter(summary => matches(summary, input)).map(summary => summary.id)
    const options = { observationNames: agentTraceObservationNames }
    const records = ids.length && typeof journal.getMany === "function"
      ? await journal.getMany(ids, options)
      : await Promise.all(ids.map(id => journal.get(id, options)))
    for (const record of records) {
      if (record) traces.push(traceOf(record, agentTraceSpans(record.observations)))
    }
    cursor = result.cursor
    if (!cursor) break
  }
  return { ...(cursor ? { cursor } : {}), traces }
}

/** One run with its summary. With `content`, also the prompt and result attributes of its root span, when the content policy kept them. */
export async function getConsoleTrace(input: { content?: boolean | undefined, id: string }): Promise<{ content?: Record<string, unknown>, trace: ConsoleTrace }> {
  const { record, spans } = await readTrace(input.id, input.content)
  const root = spans.find(span => span.kind === "agent" && !span.parentId)
  return { ...(input.content && root?.content ? { content: root.content } : {}), trace: traceOf(record, spans) }
}

/** One page of the spans of a run, oldest first. */
export async function listConsoleTraceSpans(input: { content?: boolean | undefined, cursor?: string | undefined, id: string, kind?: AgentTraceSpan["kind"] | undefined, limit?: number | undefined }): Promise<{ cursor?: string, spans: AgentTraceSpan[] }> {
  const { spans } = await readTrace(input.id, input.content)
  const selected = input.kind ? spans.filter(span => span.kind === input.kind) : spans
  const start = Math.max(Number.parseInt(input.cursor ?? "0", 10) || 0, 0)
  const end = start + bounded(input.limit, defaultSpanLimit, maximumSpanLimit)
  return { ...(end < selected.length ? { cursor: String(end) } : {}), spans: selected.slice(start, end) }
}

/** Writes the spans of one OTLP/JSON payload into the journal, as the ingest route does. */
export async function importConsoleTraces(input: { payload: Record<string, unknown> }): Promise<{ acceptedSpans: number, addedRuns: number, addedSpans: number, rejectedSpans: number, runIds: string[] }> {
  const journal = getConsoleInvocations()
  if (isEmptyConsoleJournal(journal)) throw consoleHttpError(409, viteHubErrorDiagnostics.VITE_HUB_TRACE_IMPORT_DISABLED())
  const result = await ingestOtlpTraces(journal, input.payload)
  if (!result.ok) throw consoleHttpError(result.code === "too-many-spans" || result.code === "payload-too-large" ? 413 : 400, viteHubErrorDiagnostics.VITE_HUB_TRACE_IMPORT_REJECTED({ reason: result.message }))
  return { acceptedSpans: result.acceptedSpans, addedRuns: result.addedRuns, addedSpans: result.addedSpans, rejectedSpans: result.rejectedSpans, runIds: result.runIds }
}
