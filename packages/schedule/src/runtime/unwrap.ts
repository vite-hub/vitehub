import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import type { ScheduleDefinition } from "../types.ts"

export function unwrapDefinitionExport(loaded: unknown): Record<string, unknown> | undefined {
  if (!isRecord(loaded)) return undefined
  const candidate = Object.hasOwn(loaded, "default") ? loaded.default : loaded
  return isRecord(candidate) && Object.hasOwn(candidate, "run") && typeof candidate.run === "function" ? candidate : undefined
}

export function unwrapStaticDefinition(loaded: unknown): (ScheduleDefinition & { cron: string }) | undefined {
  const candidate = unwrapDefinitionExport(loaded)
  return candidate && Object.hasOwn(candidate, "cron") && typeof candidate.cron === "string"
    // SAFETY: The checks above prove the runtime shape of a static ScheduleDefinition with cron and run.
    ? candidate as unknown as ScheduleDefinition & { cron: string }
    : undefined
}
