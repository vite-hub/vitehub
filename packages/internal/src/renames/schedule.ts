import type { RenameRow } from "./types.ts"

export const scheduleRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "schedule", name: "runSchedule", fix: "Use `useSchedule(name).run(options)`. An unknown name or `manual: false` is now an error in the tuple." },
  { kind: "removed-export", module: "schedule", name: "startSchedule", fix: "Use `useSchedule(name).start({ at | cron, payload })`." },
  { kind: "removed-export", module: "schedule", name: "getSchedule", fix: "Use `useSchedule(name).get(id)`." },
  { kind: "removed-export", module: "schedule", name: "listSchedules", fix: "Use `useSchedule(name).list({ limit, cursor })`. It returns `{ items, cursor }`." },
  { kind: "removed-export", module: "schedule", name: "cancelSchedule", fix: "Use `useSchedule(name).cancel(id)`." },
  { kind: "removed-export", module: "schedule", name: "StartableScheduleName", fix: "Use `ScheduleName`. One registry holds every Schedule Definition." },
  { kind: "removed-export", module: "schedule", name: "StartableScheduleRegistry", fix: "Use `ScheduleRegistry`. One registry holds every Schedule Definition." },
  { kind: "removed-export", module: "schedule", name: "ScheduleHandler", fix: "Use `ScheduleRunFunction`, the type of `run`." },
  { kind: "renamed-option", module: "schedule", call: "defineSchedule", from: "handler", to: "run" },
  { kind: "context-field", module: "schedule", call: "defineSchedule", option: "run", from: "runId", to: "id", fix: "Read `id`. It is the run ID." },
  { kind: "context-field", module: "schedule", call: "defineSchedule", option: "run", from: "idempotencyKey", fix: "To keep the same dedupe key, build it from the Schedule name and `scheduledAt`, such as `` `schedule:report:${scheduledAt.toISOString()}` ``. `id` is the run ID, and each manual run gets a new one." },
  { kind: "context-field", module: "schedule", call: "defineSchedule", option: "run", from: "attemptId", fix: "Read `id` for the run and `attempt` for the attempt number, which starts at `1`." },
  { kind: "context-field", module: "schedule", call: "defineSchedule", option: "run", from: "scheduleId", fix: "Put what `run` needs in the `payload` of `start()`, then read `payload`." },
  { kind: "context-field", module: "schedule", call: "defineSchedule", option: "run", from: "target", fix: "Use the Schedule name, the file name under `server/schedules/`." },
  { kind: "context-field", module: "schedule", call: "defineSchedule", option: "run", from: "cron", fix: "Read `cron` from the Definition. `scheduledAt` is the time of the occurrence." },
]
