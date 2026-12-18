/**
 * Measures Agent Invocation observations in UTF-8 bytes and names the attributes that truncation dropped.
 * The byte counts are those of the JSON that the Invocation store writes.
 */
import type { TraceEventLogEntry } from "@vite-hub/runtime"
import { AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE, AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE } from "./invocation-observation-stream.ts"

export function namedTruncationAttributes(attributes: TraceEventLogEntry["attributes"], dropped: readonly string[]): Record<string, string[]> {
  const recorded = attributes?.[AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE]
  if (attributes?.[AGENT_INVOCATION_OBSERVATION_TRUNCATED_ATTRIBUTE] === true && !Array.isArray(recorded)) return {}
  return {
    [AGENT_INVOCATION_TRUNCATED_ATTRIBUTES_ATTRIBUTE]: [...new Set([
      ...(Array.isArray(recorded) ? recorded.filter(key => typeof key === "string") : []),
      ...dropped,
    ])],
  }
}

const utf8Encoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return typeof Buffer === "function" ? Buffer.byteLength(value, "utf8") : utf8Encoder.encode(value).byteLength
}

export function serializedObservationsByteLength(observations: readonly TraceEventLogEntry[]): number | undefined {
  if (!observations.length) return 2
  try {
    return utf8ByteLength(JSON.stringify(observations))
  }
  catch {
    return undefined
  }
}
