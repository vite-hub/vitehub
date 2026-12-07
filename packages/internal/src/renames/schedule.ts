import type { RenameRow } from "./types.ts"

export const scheduleRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "schedule", name: "runSchedule", fix: "Use `useSchedule(name).run(options)`. An unknown name or `manual: false` is now an error in the tuple." },
  { kind: "removed-export", module: "schedule", name: "startSchedule", fix: "Use `useSchedule(name).start({ at | cron, payload })`." },
  { kind: "removed-export", module: "schedule", name: "getSchedule", fix: "Use `useSchedule(name).get(id)`." },
  { kind: "removed-export", module: "schedule", name: "listSchedules", fix: "Use `useSchedule(name).list({ limit, cursor })`. It returns `{ items, cursor }`." },
  { kind: "removed-export", module: "schedule", name: "cancelSchedule", fix: "Use `useSchedule(name).cancel(id)`." },
  { kind: "removed-export", module: "schedule", name: "StartableScheduleName", fix: "Use `ScheduleName`. One registry holds every Schedule Definition." },
  { kind: "removed-export", module: "schedule", name: "StartableScheduleRegistry", fix: "Use `ScheduleRegistry`. One registry holds every Schedule Definition." },
]
