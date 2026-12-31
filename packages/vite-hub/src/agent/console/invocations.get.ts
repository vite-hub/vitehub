import { getConsoleInvocations } from "../../console/runtime/server/invocations.ts"
import { consoleHttpError } from "../../console/runtime/server/http-error.ts"
import { invocationUsage } from "./usage.ts"

import type {
  AgentInvocationListOptions,
  AgentInvocationListResult,
  AgentInvocationRecord,
  AgentInvocationRecordStatus,
  AgentInvocationSummary,
  AgentInvocations,
} from "@vite-hub/agent"
import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts"

type ConsoleInvocationSummary = AgentInvocationSummary & {
  usage?: ReturnType<typeof invocationUsage>
}

interface ConsoleInvocationCursor {
  done?: string | null
  history?: string | null
  queued?: string | null
  working?: string | null
}

const defaultListLimit = 50
const maximumListLimit = 100

function invalidCursor() {
  return consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0058({ message: "Invalid invocation cursor" }))
}

function parseCursorJson(value: string): unknown {
  try {
    return JSON.parse(value)
  }
  catch {
    throw invalidCursor()
  }
}

function decodeCursor(value: string | undefined): ConsoleInvocationCursor {
  if (!value) return {}
  const parsed = parseCursorJson(value)
  if (!(parsed instanceof Object) || Array.isArray(parsed)) throw invalidCursor()
  const keys = ["working", "queued", "done", "history"] as const
  if (!keys.some(key => Reflect.has(parsed, key))) throw invalidCursor()
  const cursor: ConsoleInvocationCursor = {}
  for (const key of keys) {
    if (!Reflect.has(parsed, key)) continue
    const position = Reflect.get(parsed, key)
    if (position !== null && typeof position !== "string") throw invalidCursor()
    cursor[key] = position
  }
  return cursor
}

function encodeCursor(cursor: ConsoleInvocationCursor): string | undefined {
  if (!("working" in cursor || "queued" in cursor || "done" in cursor || "history" in cursor)) return
  return JSON.stringify(cursor)
}

async function listLifecyclePage(
  status: readonly AgentInvocationRecordStatus[] | undefined,
  limit: number,
  cursor: string | null | undefined,
  agentName: string | undefined,
  capabilityId: string | undefined,
  triggeredBy: string | undefined,
): Promise<AgentInvocationListResult> {
  const options: AgentInvocationListOptions = { limit }
  if (status) options.status = status
  if (agentName) options.agentName = agentName
  if (capabilityId) options.capabilityId = capabilityId
  if (triggeredBy) options.triggeredBy = triggeredBy
  if (cursor !== null && cursor !== undefined) options.cursor = cursor
  return getConsoleInvocations().list(options)
}

function usageObservationNames(summaries: readonly AgentInvocationSummary[]): string[] {
  const names = new Set<string>(["agent.invocation.finish", "agent.usage.recorded"])
  for (const summary of summaries) {
    if (summary.origin === "otlp") {
      names.add("agent.model.call.finish")
      names.add("agent.model.call.error")
      names.add("otlp.usage")
    }
    if (summary.status === "cancelled") names.add("agent.invocation.cancelled")
    if (summary.status === "failed") names.add("agent.invocation.error")
  }
  return [...names]
}

async function readSummaries(
  invocations: AgentInvocations,
  ids: readonly string[],
): Promise<readonly AgentInvocationSummary[]> {
  if (typeof invocations.getSummaries === "function") return await invocations.getSummaries(ids)
  return (await Promise.all(ids.map(id => invocations.getSummary(id)))).filter(summary => summary !== undefined)
}

async function summariesWithUsage(
  invocations: AgentInvocations,
  summaries: readonly AgentInvocationSummary[],
): Promise<ConsoleInvocationSummary[]> {
  const legacy = summaries.filter(summary => summary.usage === undefined && summary.usageIncomplete === undefined)
  if (legacy.length === 0) return [...summaries]
  const observationNames = usageObservationNames(legacy)
  const records: readonly AgentInvocationRecord[] = typeof invocations.getMany === "function"
    ? await invocations.getMany(legacy.map(summary => summary.id), { observationNames })
    : (await Promise.all(legacy.map(summary => invocations.get(summary.id, { observationNames }))))
        .filter(record => record !== undefined)
  const byId = new Map(records.map(record => [record.id, record]))
  return summaries.map((summary) => {
    if (summary.usage !== undefined || summary.usageIncomplete !== undefined) return summary
    const invocation = byId.get(summary.id)
    if (!invocation) return summary
    const usage = invocationUsage(invocation)
    return {
      ...summary,
      ...(usage ? { usage } : {}),
    }
  })
}

interface ConsoleInvocationListQuery {
  agent?: string
  capability?: string
  cursor?: string
  id?: readonly string[]
  limit?: number
  status?: readonly AgentInvocationRecordStatus[]
  triggeredBy?: string
}

/** One page of Agent Invocations, newest first, for the `invocations.list` operation. */
export async function listConsoleInvocations(query: ConsoleInvocationListQuery): Promise<AgentInvocationListResult> {
  const ids = query.id ?? []
  if (ids.length > 100) {
    throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0059({ message: "Too many invocation ids" }))
  }
  if (ids.length > 0) {
    const invocations = getConsoleInvocations()
    const summaries = (await readSummaries(invocations, ids)).filter(summary => !query.status || query.status.includes(summary.status))
    return {
      invocations: await summariesWithUsage(invocations, summaries),
    }
  }
  const cursor = decodeCursor(query.cursor || undefined)
  const agentName = query.agent?.trim() || undefined
  if (agentName && agentName.length > 512) {
    throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0060({ message: "Invalid Agent name" }))
  }
  const capabilityId = query.capability?.trim() || undefined
  if (capabilityId && capabilityId.length > 512) {
    throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0061({ message: "Invalid Capability id" }))
  }
  const triggeredBy = query.triggeredBy?.trim() || undefined
  if (triggeredBy && triggeredBy.length > 512) {
    throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0061({ message: "Invalid triggering person" }))
  }
  const limit = query.limit
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw consoleHttpError(400, viteHubErrorDiagnostics.VITE_HUB_R0062({ message: "Invalid invocation limit" }))
  }
  const pageLimit = Math.min(limit ?? defaultListLimit, maximumListLimit)
  if (query.status) {
    if (query.cursor && !("history" in cursor)) throw invalidCursor()
    const page = await listLifecyclePage(query.status, pageLimit, cursor.history, agentName, capabilityId, triggeredBy)
    return {
      invocations: await summariesWithUsage(getConsoleInvocations(), page.invocations),
      ...(page.cursor === undefined ? {} : { cursor: encodeCursor({ history: page.cursor }) }),
    }
  }
  const emptyPage: AgentInvocationListResult = { invocations: [] }
  const initialPage = !("working" in cursor || "queued" in cursor || "done" in cursor || "history" in cursor)
  let remainingLimit = pageLimit
  const deferredGroups = new Set<keyof ConsoleInvocationCursor>()
  const pages: Record<keyof ConsoleInvocationCursor, AgentInvocationListResult> = {
    done: emptyPage,
    history: emptyPage,
    queued: emptyPage,
    working: emptyPage,
  }
  const groups: readonly [keyof ConsoleInvocationCursor, readonly AgentInvocationRecordStatus[] | undefined][] = [
    ["queued", ["pending"]],
    ["working", ["running"]],
    ["done", ["cancelled", "completed", "failed"]],
    ["history", undefined],
  ]
  const primaryPending = initialPage || "working" in cursor || "queued" in cursor || "done" in cursor
  if (primaryPending) deferredGroups.add("history")
  const pendingGroups = groups
    .filter(([key]) => (initialPage ? key !== "history" : key in cursor && (key !== "history" || !primaryPending)))
    .sort(([left], [right]) => Number(cursor[right] === null) - Number(cursor[left] === null))
  const pendingKeys = new Set(pendingGroups.map(([key]) => key))
  if (pendingGroups.length > 1 && pageLimit >= pendingGroups.length) {
    const baseLimit = Math.floor(pageLimit / pendingGroups.length)
    const extraLimit = pageLimit % pendingGroups.length
    const initialPages = await Promise.all(pendingGroups.map(([key, statuses], index) =>
      listLifecyclePage(statuses, baseLimit + (index < extraLimit ? 1 : 0), cursor[key], agentName, capabilityId, triggeredBy),
    ))
    for (let index = 0; index < pendingGroups.length; index++) {
      pages[pendingGroups[index]![0]] = initialPages[index]!
    }
    const returnedIds = new Set(Object.values(pages).flatMap(current => current.invocations.map(invocation => invocation.id)))
    remainingLimit = Math.max(0, pageLimit - returnedIds.size)
  }
  else {
    let remainingGroups = pendingGroups.length
    for (const [key, statuses] of pendingGroups) {
      if (remainingLimit === 0) {
        deferredGroups.add(key)
        remainingGroups--
        continue
      }
      const limit = Math.ceil(remainingLimit / remainingGroups)
      const page = await listLifecyclePage(statuses, limit, cursor[key], agentName, capabilityId, triggeredBy)
      pages[key] = page
      const returnedIds = new Set(Object.values(pages).flatMap(current => current.invocations.map(invocation => invocation.id)))
      remainingLimit = Math.max(0, pageLimit - returnedIds.size)
      remainingGroups--
    }
  }
  for (const [key, statuses] of pendingGroups) {
    if (remainingLimit === 0) break
    const page = pages[key]
    if (page.cursor === undefined) continue
    const backfillBudget = remainingLimit
    const backfill = await listLifecyclePage(statuses, backfillBudget, page.cursor, agentName, capabilityId, triggeredBy)
    pages[key] = {
      ...backfill,
      invocations: [...page.invocations, ...backfill.invocations],
    }
    const groupIndex = groups.findIndex(([groupKey]) => groupKey === key)
    const recheckLaterGroups = async (budget: number) => {
      const currentIds = new Set(Object.values(pages).flatMap(current => current.invocations.map(invocation => invocation.id)))
      let rollback = false
      for (const [laterKey, laterStatuses] of groups.slice(groupIndex + 1)) {
        if (laterKey === "history" || !pendingKeys.has(laterKey)) continue
        const laterPage = pages[laterKey]
        const recheckLimit = Math.min(pageLimit, laterPage.invocations.length + budget)
        if (recheckLimit === 0) continue
        const refreshed = await listLifecyclePage(
          laterStatuses,
          recheckLimit,
          cursor[laterKey],
          agentName,
          capabilityId,
          triggeredBy,
        )
        const previousIds = new Set(laterPage.invocations.map(invocation => invocation.id))
        const added = refreshed.invocations.filter(invocation => !previousIds.has(invocation.id))
        if (added.length === 0) continue
        const allowedNewIds = new Set(added
          .filter(invocation => !currentIds.has(invocation.id))
          .slice(0, budget)
          .map(invocation => invocation.id))
        const keptInvocations = refreshed.invocations.filter(invocation =>
          previousIds.has(invocation.id)
          || currentIds.has(invocation.id)
          || allowedNewIds.has(invocation.id),
        )
        const trimmed = keptInvocations.length < refreshed.invocations.length
        const newIds = keptInvocations.filter(invocation => allowedNewIds.has(invocation.id))
        rollback ||= newIds.length > 0
        budget = Math.max(0, budget - newIds.length)
        for (const invocation of keptInvocations) currentIds.add(invocation.id)
        pages[laterKey] = {
          ...refreshed,
          ...trimmed ? { cursor: undefined } : {},
          invocations: keptInvocations,
        }
        if (trimmed) deferredGroups.add(laterKey)
      }
      return rollback
    }
    const refillEarlierGroup = async () => {
      const otherIds = new Set(Object.entries(pages)
        .filter(([pageKey]) => pageKey !== key)
        .flatMap(([, current]) => current.invocations.map(invocation => invocation.id)))
      const refillLimit = Math.max(0, pageLimit - otherIds.size)
      if (refillLimit === 0) {
        pages[key] = { ...emptyPage }
        deferredGroups.add(key)
      }
      else {
        pages[key] = await listLifecyclePage(statuses, refillLimit, cursor[key], agentName, capabilityId, triggeredBy)
      }
      return refillLimit
    }
    if (await recheckLaterGroups(backfillBudget)) {
      const refillLimit = await refillEarlierGroup()
      if (await recheckLaterGroups(refillLimit)) {
        await refillEarlierGroup()
      }
    }
    const returnedIds = new Set(Object.values(pages).flatMap(current => current.invocations.map(invocation => invocation.id)))
    remainingLimit = Math.max(0, pageLimit - returnedIds.size)
  }
  const { done, history, queued, working } = pages
  const next: ConsoleInvocationCursor = {}
  if (working.cursor !== undefined) next.working = working.cursor
  else if (deferredGroups.has("working")) next.working = cursor.working ?? null
  if (queued.cursor !== undefined) next.queued = queued.cursor
  else if (deferredGroups.has("queued")) next.queued = cursor.queued ?? null
  if (done.cursor !== undefined) next.done = done.cursor
  else if (deferredGroups.has("done")) next.done = cursor.done ?? null
  if (history.cursor !== undefined) next.history = history.cursor
  else if (deferredGroups.has("history")) next.history = cursor.history ?? null
  const nextCursor = encodeCursor(next)
  const historyIds = new Set(history.invocations.map(invocation => invocation.id))
  const doneIds = new Set(done.invocations.map(invocation => invocation.id))
  const workingIds = new Set(working.invocations.map(invocation => invocation.id))
  const invocations = getConsoleInvocations()
  const result: AgentInvocationListResult = {
    invocations: await summariesWithUsage(invocations, [
      ...working.invocations.filter(invocation => !doneIds.has(invocation.id) && !historyIds.has(invocation.id)),
      ...queued.invocations.filter(invocation => !workingIds.has(invocation.id) && !doneIds.has(invocation.id) && !historyIds.has(invocation.id)),
      ...done.invocations.filter(invocation => !historyIds.has(invocation.id)),
      ...history.invocations,
    ]),
    remainingStatuses: [...new Set<AgentInvocationRecordStatus>([
      ...("working" in next ? ["running" as const] : []),
      ...("queued" in next ? ["pending" as const] : []),
      ...("done" in next ? ["cancelled" as const, "completed" as const, "failed" as const] : []),
      ...("history" in next
        ? ["cancelled" as const, "completed" as const, "failed" as const]
        : []),
    ])],
  }
  if (nextCursor) result.cursor = nextCursor
  return result
}
