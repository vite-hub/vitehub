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
type SearchValues = {
  characters: number
  maximumCharacters: number
  values: Set<SearchValue>
}

interface DeltaSearchOutput {
  added: SearchValue[]
  addedSet: Set<SearchValue>
  baseValues: ReadonlySet<SearchValue>
  characters: number
  maximumCharacters: number
  serialized: string
}

export interface IncrementalSearchState {
  characters: number
  indexedCount: number
  observations: readonly TraceEventLogEntry[]
  serialized: string
  values: Set<SearchValue>
}

export interface IncrementalSearchDelta {
  added: SearchValue[]
  base?: IncrementalSearchState
  characters: number
  indexedCount: number
  observations: readonly TraceEventLogEntry[]
  serialized: string
  values?: Set<SearchValue>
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

function appendDeltaSearchValue(value: SearchValue, output: DeltaSearchOutput): void {
  if (output.characters >= output.maximumCharacters || output.baseValues.has(value) || output.addedSet.has(value)) return
  if (typeof value !== "string") {
    output.addedSet.add(value)
    output.added.push(value)
    const token = JSON.stringify(value).toLowerCase()
    output.serialized = output.serialized ? `${output.serialized},${token}` : token
    output.characters += String(value).length
    return
  }
  const remaining = output.maximumCharacters - output.characters
  const searchable = value.slice(0, Math.min(maximumSearchStringCharacters, remaining))
  if (!searchable || output.baseValues.has(searchable) || output.addedSet.has(searchable)) return
  output.addedSet.add(searchable)
  output.added.push(searchable)
  const token = JSON.stringify(searchable).toLowerCase()
  output.serialized = output.serialized ? `${output.serialized},${token}` : token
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

function appendDeltaContentStrings(
  value: unknown,
  output: DeltaSearchOutput,
  includeKeys: boolean,
  seen = new Set<object>(),
): void {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    appendDeltaSearchValue(value, output)
    return
  }
  if (!value || typeof value !== "object" || seen.has(value) || output.characters >= output.maximumCharacters) return
  seen.add(value)
  for (const [key, child] of Object.entries(value)) {
    if (includeKeys && !Array.isArray(value)) appendDeltaSearchValue(key, output)
    appendDeltaContentStrings(child, output, includeKeys, seen)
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

function appendDeltaSearchableObservation(observation: TraceEventLogEntry, output: DeltaSearchOutput): void {
  appendDeltaSearchValue(observation.name, output)
  appendDeltaSearchValue(observation.timestamp, output)
  appendDeltaSearchValue(observation.type, output)
  for (const [key, value] of Object.entries(observation.attributes ?? {})) {
    if (excludedObservationContent.has(key)) continue
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      appendDeltaSearchValue(key, output)
      appendDeltaSearchValue(value, output)
      continue
    }
    if (searchableObservationContent.has(key) || key.startsWith("error.")) {
      appendDeltaSearchValue(key, output)
      appendDeltaContentStrings(value, output, true)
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

export function isAppendedObservationPrefix(
  previous: readonly TraceEventLogEntry[],
  next: readonly TraceEventLogEntry[],
): boolean {
  const count = previous.length
  if (next.length < count) return false
  for (let index = 0; index < count; index++) {
    if (next[index] !== previous[index]) return false
  }
  return true
}

export function commitIncrementalSearchState(delta: IncrementalSearchDelta): IncrementalSearchState {
  if (delta.values) {
    return {
      characters: delta.characters,
      indexedCount: delta.indexedCount,
      observations: delta.observations,
      serialized: delta.serialized,
      values: delta.values,
    }
  }
  const values = delta.base!.values
  for (let index = 0; index < delta.added.length; index++) {
    values.add(delta.added[index]!)
  }
  return {
    characters: delta.characters,
    indexedCount: delta.indexedCount,
    observations: delta.observations,
    serialized: delta.serialized,
    values,
  }
}

export function incrementalSearchableAgentInvocationText(
  record: AgentInvocationRecord | Omit<AgentInvocationRecord, "cursor">,
  previous?: IncrementalSearchState,
): { delta: IncrementalSearchDelta, text: string } {
  const summaryValues: SearchValues = {
    characters: 0,
    maximumCharacters: maximumSummarySearchCharacters,
    values: new Set(),
  }
  appendContentStrings(searchableSummary(record), summaryValues, true)
  const summaryJson = JSON.stringify([...summaryValues.values]).toLowerCase()

  const observations = record.observations
  if (previous && isAppendedObservationPrefix(previous.observations, observations)) {
    const output: DeltaSearchOutput = {
      added: [],
      addedSet: new Set(),
      baseValues: previous.values,
      characters: previous.characters,
      maximumCharacters: maximumObservationSearchCharacters,
      serialized: previous.serialized,
    }
    for (let index = previous.indexedCount; index < observations.length; index++) {
      if (output.characters >= output.maximumCharacters) break
      appendDeltaSearchableObservation(observations[index]!, output)
    }
    return {
      delta: {
        added: output.added,
        base: previous,
        characters: output.characters,
        indexedCount: observations.length,
        observations,
        serialized: output.serialized,
      },
      text: `[${summaryJson},[${output.serialized}]]`,
    }
  }

  const freshValues = new Set<SearchValue>()
  const output: DeltaSearchOutput = {
    added: [],
    addedSet: freshValues,
    baseValues: freshValues,
    characters: 0,
    maximumCharacters: maximumObservationSearchCharacters,
    serialized: "",
  }
  for (let index = 0; index < observations.length; index++) {
    if (output.characters >= output.maximumCharacters) break
    appendDeltaSearchableObservation(observations[index]!, output)
  }
  return {
    delta: {
      added: [],
      characters: output.characters,
      indexedCount: observations.length,
      observations,
      serialized: output.serialized,
      values: freshValues,
    },
    text: `[${summaryJson},[${output.serialized}]]`,
  }
}

export function searchableAgentInvocationText(
  record: AgentInvocationRecord | Omit<AgentInvocationRecord, "cursor">,
): string {
  const summaryValues: SearchValues = {
    characters: 0,
    maximumCharacters: maximumSummarySearchCharacters,
    values: new Set(),
  }
  const observationValues: SearchValues = {
    characters: 0,
    maximumCharacters: maximumObservationSearchCharacters,
    values: new Set(),
  }
  appendContentStrings(searchableSummary(record), summaryValues, true)
  for (const observation of record.observations) {
    if (observationValues.characters >= observationValues.maximumCharacters) break
    appendSearchableObservation(observation, observationValues)
  }
  return JSON.stringify([[...summaryValues.values], [...observationValues.values]]).toLowerCase()
}
