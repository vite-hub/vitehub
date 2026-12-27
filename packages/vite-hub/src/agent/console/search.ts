import { getConsoleInvocations } from "../../console/runtime/server/invocations.ts"
import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts"

import type { AgentInvocationRecord, AgentInvocationSummary } from "@vite-hub/agent"

export interface ConsoleSearchItem {
  agentName?: string
  context: string
  excerpt?: string
  id: string
  status: AgentInvocationSummary["status"]
  updatedAt: string
}

/** One page of `search.query`. `nextCursor` is the `cursor` of the next page, or `null` on the last page. */
export interface ConsoleSearchPage {
  items: ConsoleSearchItem[]
  nextCursor: string | null
}

const defaultSearchLimit = 12
const maxSearchLimit = 24
const maxSearchLength = 256
const invalidCursorCodes = new Set(["AGENT_R0621", "AGENT_R0635", "AGENT_R0920"])

function* propertyValues(value: object): Generator<unknown> {
  for (const key of Object.keys(value)) yield Reflect.get(value, key)
}

function findMatchingString(value: unknown, normalizedSearch: string, ancestors = new WeakSet<object>()): string | undefined {
  if (typeof value === "string") {
    return value.toLowerCase().includes(normalizedSearch) ? value : undefined
  }
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined
  if (Object.prototype.toString.call(value) === "[object String]") {
    const text = String(value)
    return text.toLowerCase().includes(normalizedSearch) ? text : undefined
  }
  if (ancestors.has(value)) return undefined
  ancestors.add(value)
  try {
    for (const child of Array.isArray(value) ? value : propertyValues(value)) {
      const match = findMatchingString(child, normalizedSearch, ancestors)
      if (match !== undefined) return match
    }
    return undefined
  }
  finally {
    ancestors.delete(value)
  }
}

export function consoleSearchExcerpt(record: AgentInvocationRecord, search: string | undefined): string | undefined {
  if (!search) return
  const normalizedSearch = search.toLowerCase()
  const match = findMatchingString(record.observations, normalizedSearch)
    ?? findMatchingString(record.annotations, normalizedSearch)
    ?? findMatchingString(record.error, normalizedSearch)
    ?? findMatchingString(record.origin, normalizedSearch)
    ?? findMatchingString(record.threadId, normalizedSearch)
  if (!match) return
  const text = match.replace(/\s+/g, " ").trim()
  const index = text.toLowerCase().indexOf(normalizedSearch)
  const start = Math.max(0, index - 56)
  const end = Math.min(text.length, index + search.length + 104)
  return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`
}

function searchItem(summary: AgentInvocationSummary, excerpt: string | undefined): ConsoleSearchItem {
  const item: ConsoleSearchItem = {
    context: summary.threadId || summary.origin || summary.channelId || summary.id,
    id: summary.id,
    status: summary.status,
    updatedAt: summary.updatedAt || summary.startedAt || summary.createdAt,
  }
  if (summary.agentName) item.agentName = summary.agentName
  if (excerpt) item.excerpt = excerpt
  return item
}

function searchRequestError(message: string): Error {
  return Object.assign(viteHubErrorDiagnostics.VITE_HUB_R0052({ message }), { status: 400, statusCode: 400, statusMessage: message })
}

/** Search the Agent Invocations of the Console. A search adds the matching excerpt of each Invocation. */
export async function searchConsoleInvocations(input: { cursor?: string, limit?: number, search?: string }): Promise<ConsoleSearchPage> {
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) throw searchRequestError("Console search limit must be a positive integer.")
  const search = input.search?.trim()
  if (search && search.length > maxSearchLength) throw searchRequestError(`Console search must be at most ${maxSearchLength} characters.`)
  if (input.cursor === "") throw searchRequestError("Console search cursor must be the nextCursor of the last page.")
  const invocations = getConsoleInvocations()
  const listQuery: Parameters<typeof invocations.list>[0] = { limit: Math.min(input.limit ?? defaultSearchLimit, maxSearchLimit) }
  if (input.cursor !== undefined) listQuery.cursor = input.cursor
  if (search) listQuery.search = search
  const page = await invocations.list(listQuery).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && invalidCursorCodes.has(String(error.code))) throw searchRequestError("Console search cursor must be the nextCursor of the last page.")
    throw error
  })
  let recordsById: Map<string, AgentInvocationRecord> | undefined
  if (search && page.invocations.length > 0) {
    const ids = page.invocations.map(summary => summary.id)
    const loaded = typeof invocations.getMany === "function"
      ? await invocations.getMany(ids)
      : (await Promise.all(ids.map(id => invocations.get(id)))).filter((record): record is AgentInvocationRecord => record !== undefined)
    recordsById = new Map(loaded.map(record => [record.id, record]))
  }
  const items = page.invocations.map((summary) => {
    const record = recordsById?.get(summary.id)
    return searchItem(summary, record ? consoleSearchExcerpt(record, search) : undefined)
  })
  return { items, nextCursor: page.cursor ?? null }
}
