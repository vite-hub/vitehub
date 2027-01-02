import { createHash } from "node:crypto"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { agentInvocationRerunInput } from "@vite-hub/agent"
import * as v from "valibot"

import { consoleAgentInvokerProfiles, getConsoleAgentDefinition } from "../../console/runtime/server/agents.ts"
import { getConsoleInvocations } from "../../console/runtime/server/invocations.ts"
import { withConsoleAccess, type ConsoleAccessRoute } from "../../console/runtime/server/access.ts"
import { assertConsoleRequest, consoleRequestError, consoleRequestJSON, consoleRequestURL } from "../../console/runtime/server/request.ts"
import { consoleHttpError } from "../../console/runtime/server/http-error.ts"
import { invocationUsage } from "./usage.ts"

import type { ConsoleRequestEvent } from "../../console/runtime/server/request.ts"
import type { AgentInvocationCancelResult, AgentInvocationDeleteOutcome, AgentInvocationRecord, AgentInvocationRerunUnavailableReason, AgentInvocationSummary } from "@vite-hub/agent"
import type { TraceEventLogEntry } from "@vite-hub/runtime"
import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts"

type ConsoleInvocationRerun =
  | { available: true, invokerProfileId?: string, prompt: string }
  | { available: false, reason: AgentInvocationRerunUnavailableReason | "invocation-ingested" | "invoker-profile-unavailable" | "invocation-not-terminal" }

interface ConsoleInvocationActions {
  cancel: { available: boolean }
  delete: { available: boolean, reason?: "store-delete-unavailable" }
  rerun: ConsoleInvocationRerun
}

interface ConsoleInvocationDetail {
  appendObservations?: boolean
  invocation?: AgentInvocationSummary & { actions?: ConsoleInvocationActions, usage?: ReturnType<typeof invocationUsage> }
  invocationUpdatedAt?: string
  observationCursor: string
  observations: readonly TraceEventLogEntry[]
  summaryCursor: string
}

function formatSummaryCursor(
  invocation: AgentInvocationSummary & { actions?: ConsoleInvocationActions, usage?: ReturnType<typeof invocationUsage> },
): { cursor: string, stableHash: string } {
  const { updatedAt, ...stable } = invocation
  const stableHash = createHash("sha256").update(JSON.stringify(stable)).digest("base64url").slice(0, 16)
  return {
    cursor: `${stableHash}|${updatedAt}`,
    stableHash,
  }
}

function formatObservationCursor(count: number, digest: string): string {
  return `${count.toString(36)}-${digest}`
}

const observationCursorBatchSize = 32

function observationCursors(observations: readonly TraceEventLogEntry[], prefixCount?: number): { cursor: string, prefix?: string } {
  const hash = createHash("sha256").update("[")
  let prefix = prefixCount === 0 ? formatObservationCursor(0, hash.copy().update("]").digest("hex")) : undefined
  for (let start = 0; start < observations.length;) {
    const end = Math.min(start + observationCursorBatchSize, prefixCount !== undefined && prefixCount > start ? prefixCount : observations.length)
    if (start > 0) hash.update(",")
    hash.update(JSON.stringify(observations.slice(start, end)).slice(1, -1))
    if (end === prefixCount && end < observations.length) prefix = formatObservationCursor(end, hash.copy().update("]").digest("hex"))
    start = end
  }
  const cursor = formatObservationCursor(observations.length, hash.update("]").digest("hex"))
  if (prefixCount === observations.length) prefix = cursor
  return { cursor, prefix }
}

const cancelActionSchema = v.strictObject({ action: v.literal("cancel") })

const deleteActionSchema = v.strictObject({ action: v.literal("delete") })
const terminalStatuses: ReadonlySet<AgentInvocationSummary["status"]> = new Set(["cancelled", "completed", "failed"])

function notFound(): Error {
  return consoleHttpError(404, viteHubErrorDiagnostics.VITE_HUB_R0054({ message: "Invocation not found" }))
}

function actionError(statusCode: number, statusMessage: string): Error {
  return consoleHttpError(statusCode, viteHubErrorDiagnostics.VITE_HUB_R0046({ message: statusMessage }))
}

function journalOnlyActions(invocation: AgentInvocationRecord): ConsoleInvocationActions {
  return {
    cancel: { available: false },
    delete: getConsoleInvocations().supportsDelete
      ? { available: terminalStatuses.has(invocation.status) }
      : { available: false, reason: "store-delete-unavailable" },
    rerun: { available: false, reason: "invocation-ingested" },
  }
}

function invocationActions(invocation: AgentInvocationRecord): ConsoleInvocationActions | undefined {
  if (invocation.origin === "otlp") return journalOnlyActions(invocation)
  const agent = invocation.agentName ? getConsoleAgentDefinition(invocation.agentName) : undefined
  if (!agent) return invocation.agentName && getConsoleAgentDefinition(invocation.agentName, "journal") ? journalOnlyActions(invocation) : undefined
  const input = terminalStatuses.has(invocation.status)
    ? agentInvocationRerunInput(invocation)
    : { available: false, reason: "invocation-not-terminal" } as const
  const profile = input.available && input.invokerProfileId
    ? consoleAgentInvokerProfiles(agent).find(candidate => candidate.id === input.invokerProfileId)
    : undefined
  const rerun: ConsoleInvocationRerun = input.available && input.invokerProfileId && !profile
    ? { available: false, reason: "invoker-profile-unavailable" }
    : input
  return {
    cancel: { available: true },
    delete: getConsoleInvocations().supportsDelete
      ? { available: terminalStatuses.has(invocation.status) }
      : { available: false, reason: "store-delete-unavailable" },
    rerun,
  }
}

function requestedInvocationId(event: ConsoleRequestEvent): string {
  const pathId = consoleRequestURL(event).pathname.split("/").at(-1)
  if (!pathId) return ""
  try {
    return decodeURIComponent(pathId)
  }
  catch {
    throw consoleRequestError(400, "Malformed invocation id.")
  }
}

async function deleteConsoleInvocationAction(event: ConsoleRequestEvent, body: unknown): Promise<{ id: string, outcome: AgentInvocationDeleteOutcome }> {
  assertConsoleRequest(event, ["POST"])
  const id = requestedInvocationId(event)
  if (!v.safeParse(deleteActionSchema, body).success) throw actionError(400, "Unsupported invocation action.")
  const invocations = getConsoleInvocations()
  const summary = await invocations.getSummary(id)
  if (!summary) throw notFound()
  if (summary.origin !== "otlp" && (!summary.agentName || !getConsoleAgentDefinition(summary.agentName, "journal"))) throw actionError(403, "Deleting this invocation requires Console invoke access for its Agent.")
  if (!invocations.supportsDelete) throw actionError(409, "This invocation store does not support deletion.")
  const outcome = await invocations.delete(id)
  if (outcome === "not-found") throw notFound()
  if (outcome === "not-terminal") throw actionError(409, "Only completed, failed, or cancelled invocations can be deleted.")
  return { id, outcome }
}

async function cancelConsoleInvocationAction(event: ConsoleRequestEvent, body: unknown): Promise<AgentInvocationCancelResult> {
  assertConsoleRequest(event, ["POST"])
  const id = requestedInvocationId(event)
  if (!v.safeParse(cancelActionSchema, body).success) throw actionError(400, "Unsupported invocation action.")
  const invocations = getConsoleInvocations()
  const summary = await invocations.getSummary(id)
  if (!summary) throw notFound()
  if (summary.origin === "otlp") throw actionError(409, "An ingested invocation cannot be cancelled.")
  if (!summary.agentName || !getConsoleAgentDefinition(summary.agentName)) throw actionError(403, "Cancelling this invocation requires Console invoke access for its Agent.")
  const result = await invocations.cancel(id)
  if (result.outcome === "not-found") throw notFound()
  if (result.outcome === "unavailable") throw actionError(503, "The invocation journal did not record the cancel request.")
  return result
}

async function readInvocationAction(event: ConsoleRequestEvent): Promise<unknown> {
  assertConsoleRequest(event, ["POST"])
  try {
    return await consoleRequestJSON(event)
  }
  catch (error) {
    if (error instanceof Error && "statusCode" in error) throw error
    throw actionError(400, "Malformed invocation action.")
  }
}

/** Delete one terminal invocation after the Console checks invoke access for its Agent. */
export async function deleteConsoleInvocation(event: ConsoleRequestEvent): Promise<{ id: string, outcome: AgentInvocationDeleteOutcome }> {
  return deleteConsoleInvocationAction(event, await readInvocationAction(event))
}

/** Request an abort for an invocation, including a stale local execution, after the Console checks invoke access for its Agent. */
export async function cancelConsoleInvocation(event: ConsoleRequestEvent): Promise<AgentInvocationCancelResult> {
  return cancelConsoleInvocationAction(event, await readInvocationAction(event))
}

/** Read one invocation with its observations and the actions that Console access allows. */
export async function getConsoleInvocationDetail(event: ConsoleRequestEvent): Promise<ConsoleInvocationDetail> {
  assertConsoleRequest(event, ["GET"])
  const invocation = await getConsoleInvocations().get(requestedInvocationId(event))
  if (!invocation) throw notFound()
  const { observations, ...summary } = invocation
  const usage = invocationUsage(invocation)
  const actions = invocationActions(invocation)
  const requestURL = consoleRequestURL(event)
  const countValue = requestURL.searchParams.get("observationCount")
  const requestedCursor = requestURL.searchParams.get("observationCursor")
  const observationCount = countValue === null ? undefined : Number(countValue)
  const hasRequestedPrefix = invocation.observationsTruncated !== true
    && requestedCursor !== null
    && observationCount !== undefined
    && Number.isSafeInteger(observationCount)
    && observationCount >= 0
    && observationCount <= observations.length
  const cursors = observationCursors(observations, hasRequestedPrefix ? observationCount : undefined)
  const canAppend = hasRequestedPrefix && requestedCursor === cursors.prefix
  const fullInvocation = { ...summary, ...(actions ? { actions } : {}), ...(usage ? { usage } : {}) }
  const summaryState = formatSummaryCursor(fullInvocation)
  const requestedSummaryCursor = requestURL.searchParams.get("summaryCursor")
  const summaryUnchanged = canAppend && requestedSummaryCursor === summaryState.cursor
  const summaryStableOnlyUpdatedAt = canAppend
    && !summaryUnchanged
    && requestedSummaryCursor !== null
    && requestedSummaryCursor.startsWith(`${summaryState.stableHash}|`)
  const detail: ConsoleInvocationDetail = {
    observationCursor: cursors.cursor,
    observations: canAppend
      ? observations.slice(observationCount)
      : observations,
    summaryCursor: summaryState.cursor,
  }
  if (canAppend) detail.appendObservations = true
  if (summaryStableOnlyUpdatedAt) detail.invocationUpdatedAt = summary.updatedAt
  else if (!summaryUnchanged) detail.invocation = fullInvocation
  return detail
}

const invocationHandler = async (event: ConsoleRequestEvent): Promise<ConsoleInvocationDetail | Awaited<ReturnType<typeof deleteConsoleInvocation>> | AgentInvocationCancelResult> => {
  assertConsoleRequest(event, ["GET", "POST"])
  if (getStandardContext(event).req.method !== "POST") return getConsoleInvocationDetail(event)
  const body = await readInvocationAction(event)
  return v.safeParse(cancelActionSchema, body).success
    ? cancelConsoleInvocationAction(event, body)
    : deleteConsoleInvocationAction(event, body)
}

const guardedHandler: ConsoleAccessRoute<typeof invocationHandler> = withConsoleAccess(invocationHandler, { runtime: ["agents"], section: "agents" })
export default guardedHandler
