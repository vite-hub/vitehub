import { parseDuration, type Duration } from "@vite-hub/runtime/duration"

import type { WorkflowDuration } from "../types.ts"

/**
 * The milliseconds of a `WorkflowDuration`: a number of milliseconds (0 or more), or a `Duration` string such as
 * `"30m"`, `"30 seconds"`, or `"1 day"`. Every host and every option reads durations through this function. Pass
 * `option` to throw `RUNTIME_DURATION_INVALID` for a value that is not valid. Without it, such a value returns
 * `undefined`, so the caller can throw its own error.
 */
export function parseWorkflowDuration(value: unknown, option: string): number
export function parseWorkflowDuration(value: unknown): number | undefined
export function parseWorkflowDuration(value: unknown, option?: string): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (option !== undefined) {
    // SAFETY: parseDuration() checks the value at runtime and throws for every value that is not a `Duration`.
    return parseDuration(value as Duration, option)
  }
  if (typeof value !== "string") return undefined
  try {
    // SAFETY: parseDuration() checks the string at runtime.
    return parseDuration(value as Duration)
  }
  catch {
    return undefined
  }
}
