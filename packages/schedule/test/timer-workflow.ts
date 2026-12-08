import { nextScheduleTimer, runScheduleTimer, scheduleTimerOccurrences, startScheduleTimer } from "../src/runtime/started.ts"

import type { ScheduleTimer } from "../src/runtime/started.ts"
import type { ScheduleDefinitionRegistry } from "../src/types.ts"

const retries = { backoff: "constant", delay: "1m", limit: 5 } as const

export interface ScheduleTimerStep {
  do: (name: string, options: { retries: typeof retries }, run: () => Promise<unknown>) => Promise<unknown>
  sleepUntil: (name: string, date: Date) => Promise<void>
}

export async function runScheduleTimerInstance(registry: ScheduleDefinitionRegistry, timer: ScheduleTimer, step: ScheduleTimerStep): Promise<void> {
  for (const at of scheduleTimerOccurrences(timer)) {
    await step.sleepUntil("wait", new Date(at))
    await step.do("run", { retries }, async () => await runScheduleTimer(registry, timer, at))
  }
  const next = nextScheduleTimer(timer)
  if (!next) return
  await step.sleepUntil("window", new Date(next.startAt))
  await step.do("next window", { retries }, async () => await startScheduleTimer(next))
}

export function scheduleTimerWorkflow(registry: ScheduleDefinitionRegistry): { run: (event: { payload: ScheduleTimer }, step: ScheduleTimerStep) => Promise<void> } {
  return { run: async (event, step) => await runScheduleTimerInstance(registry, event.payload, step) }
}
