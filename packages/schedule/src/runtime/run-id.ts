type ScheduleRunSource = "direct" | "manual" | "started" | "static"

export function normalizeRunSource(source: ScheduleRunSource | undefined): ScheduleRunSource {
  return source ?? "direct"
}

/** Returns the Schedule Run id for one scheduled occurrence, with an optional unique suffix. */
export function toRunId(source: ScheduleRunSource | undefined, scheduleId: string, scheduledAt: Date, runIdSuffix?: string): string {
  return `srun_${normalizeRunSource(source)}_${encodeURIComponent(scheduleId)}_${scheduledAt.toISOString()}${runIdSuffix ? `_${runIdSuffix}` : ""}`
}
