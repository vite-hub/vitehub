import type { AgentInvocationRecord } from "../invocations.ts"
import type { TraceEventLogEntry } from "@vite-hub/runtime"

const searchableObservationContent = new Set([
  "channel.effect.content",
  "input.messages",
  "input.prompt",
  "message.content",
  "result.text",
  "vitehub.activity.progress",
])

const excludedObservationContent = new Set([
  "tool.input",
  "tool.output",
  "vitehub.activity.body",
])

type SearchValue = boolean | number | string
interface SearchValueSink {
  add(value: SearchValue): unknown
  has(value: SearchValue): boolean
}
type SearchValues = {
  characters: number
  maximumCharacters: number
  values: SearchValueSink
}

export interface IncrementalObservationSearch {
  characters: number
  json: string
  values: Set<SearchValue>
}

export interface IncrementalObservationSearchDelta {
  added: SearchValue[]
  characters: number
  json: string
}

const maximumSearchStringCharacters = 16 * 1024
const maximumSummarySearchCharacters = 32 * 1024
const maximumObservationSearchCharacters = 128 * 1024

function appendSearchValue(value: SearchValue, output: SearchValues): void {
  if (output.values.has(value) || output.characters >= output.maximumCharacters) return
  if (typeof value !== "string") {
    output.values.add(value)
    output.characters += String(value).length
    return
  }
  const remaining = output.maximumCharacters - output.characters
  const searchable = value.slice(0, Math.min(maximumSearchStringCharacters, remaining))
  if (!searchable || output.values.has(searchable)) return
  output.values.add(searchable)
  output.characters += searchable.length
}

function appendContentStrings(
  value: unknown,
  output: SearchValues,
  includeKeys: boolean,
  seen = new Set<object>(),
): void {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    appendSearchValue(value, output)
    return
  }
  if (!value || typeof value !== "object" || seen.has(value) || output.characters >= output.maximumCharacters) return
  seen.add(value)
  for (const [key, child] of Object.entries(value)) {
    if (includeKeys && !Array.isArray(value)) appendSearchValue(key, output)
    appendContentStrings(child, output, includeKeys, seen)
  }
}

function appendSearchableObservation(observation: TraceEventLogEntry, output: SearchValues): void {
  appendSearchValue(observation.name, output)
  appendSearchValue(observation.timestamp, output)
  appendSearchValue(observation.type, output)
  for (const [key, value] of Object.entries(observation.attributes ?? {})) {
    if (excludedObservationContent.has(key)) continue
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      appendSearchValue(key, output)
      appendSearchValue(value, output)
      continue
    }
    if (searchableObservationContent.has(key) || key.startsWith("error.")) {
      appendSearchValue(key, output)
      appendContentStrings(value, output, true)
    }
  }
}

function searchableSummary(
  record: AgentInvocationRecord | Omit<AgentInvocationRecord, "cursor">,
): Omit<AgentInvocationRecord, "cursor" | "observations"> {
  if ("cursor" in record) {
    const { cursor: _cursor, observations: _observations, ...summary } = record
    return summary
  }
  const { observations: _observations, ...summary } = record
  return summary
}

export function searchableSummaryText(
  record: AgentInvocationRecord | Omit<AgentInvocationRecord, "cursor">,
): string {
  const summaryValues = new Set<SearchValue>()
  appendContentStrings(searchableSummary(record), {
    characters: 0,
    maximumCharacters: maximumSummarySearchCharacters,
    values: summaryValues,
  }, true)
  return JSON.stringify([...summaryValues]).toLowerCase()
}

export function createIncrementalObservationSearch(
  observations: readonly TraceEventLogEntry[],
): IncrementalObservationSearch {
  const values = new Set<SearchValue>()
  const state: SearchValues = {
    characters: 0,
    maximumCharacters: maximumObservationSearchCharacters,
    values,
  }
  for (const observation of observations) {
    if (state.characters >= state.maximumCharacters) break
    appendSearchableObservation(observation, state)
  }
  return {
    characters: state.characters,
    json: JSON.stringify([...values]).toLowerCase(),
    values,
  }
}

export function diffIncrementalObservationSearch(
  base: IncrementalObservationSearch,
  addedObservations: readonly TraceEventLogEntry[],
): IncrementalObservationSearchDelta {
  if (!addedObservations.length || base.characters >= maximumObservationSearchCharacters) {
    return { added: [], characters: base.characters, json: base.json }
  }
  const delta = new Set<SearchValue>()
  const state: SearchValues = {
    characters: base.characters,
    maximumCharacters: maximumObservationSearchCharacters,
    values: {
      add(value) {
        delta.add(value)
      },
      has(value) {
        return base.values.has(value) || delta.has(value)
      },
    },
  }
  for (const observation of addedObservations) {
    if (state.characters >= state.maximumCharacters) break
    appendSearchableObservation(observation, state)
  }
  if (!delta.size) return { added: [], characters: base.characters, json: base.json }
  const added = [...delta]
  const serializedAdded = JSON.stringify(added)
  const json = base.values.size === 0
    ? serializedAdded.toLowerCase()
    : `${base.json.slice(0, -1)},${serializedAdded.slice(1).toLowerCase()}`
  return { added, characters: state.characters, json }
}

export function applyIncrementalObservationSearchDelta(
  base: IncrementalObservationSearch,
  delta: IncrementalObservationSearchDelta,
): IncrementalObservationSearch {
  if (!delta.added.length) return base
  for (const value of delta.added) base.values.add(value)
  base.characters = delta.characters
  base.json = delta.json
  return base
}

export function combineSearchableText(summaryJson: string, observationsJson: string): string {
  return `[${summaryJson},${observationsJson}]`
}

export function searchableAgentInvocationText(
  record: AgentInvocationRecord | Omit<AgentInvocationRecord, "cursor">,
): string {
  return combineSearchableText(
    searchableSummaryText(record),
    createIncrementalObservationSearch(record.observations).json,
  )
}
