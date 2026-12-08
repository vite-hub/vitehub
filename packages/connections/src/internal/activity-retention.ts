import { parseDuration } from "@vite-hub/runtime"

import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"

import type { ConnectionActivityRetention } from "../types.ts"

/** Activity limits with the defaults applied. */
export interface ResolvedActivityRetention {
  maxAgeMs: number
  maxRecords: number
}

/** Keep activity for 14 days and at most 10,000 events. */
export const defaultActivityRetention: Required<ConnectionActivityRetention> = {
  maxAge: "14d",
  maxRecords: 10_000,
}

/** Apply the defaults and check the limits. `false` keeps all activity. */
export function resolveActivityRetention(value: ConnectionActivityRetention | false | undefined): ResolvedActivityRetention | false {
  if (value === false) return false
  if (typeof value === "object" && value !== null && "maxAgeMs" in value) {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_CONFIG({ problem: "legacy-activity-retention", maxAgeMs: value.maxAgeMs })
  }
  const retention = {
    maxAgeMs: parseDuration(value?.maxAge ?? defaultActivityRetention.maxAge, "activityRetention.maxAge"),
    maxRecords: value?.maxRecords ?? defaultActivityRetention.maxRecords,
  }
  if (retention.maxAgeMs < 1) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_CONFIG({ name: "maxAge", problem: "activity-retention" })
  if (!Number.isSafeInteger(retention.maxRecords) || retention.maxRecords < 1) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_CONFIG({ name: "maxRecords", problem: "activity-retention" })
  return retention
}
