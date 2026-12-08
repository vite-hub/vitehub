import { vi } from "vitest"

import { isScheduleDue } from "../../src/runtime/due.ts"
import { installStartedSchedules } from "../../src/runtime/started.ts"
import { resetScheduleRuntime, setScheduleRunStore } from "../../src/runtime/state.ts"
import { createMemoryScheduleRunStore } from "../../src/runtime/store.ts"
import { unwrapScheduleDefinition } from "../../src/runtime/static.ts"
import { installTimerWorkflow } from "./workflow-fakes.ts"

import type { ScheduleCapabilities, ScheduleDriver } from "../../src/internal/capabilities.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry } from "../../src/types.ts"
import type { TimerWorkflowDriver } from "./workflow-fakes.ts"

export interface ScheduleConformanceHost {
  name: ScheduleDriver
  capabilities: ScheduleCapabilities
  setup: (definitions: Record<string, ScheduleDefinition>) => Promise<void>
  fire: (at: Date) => void
  idle: () => Promise<void>
  teardown: () => Promise<void>
}

const timerDrivers: Partial<Record<ScheduleDriver, TimerWorkflowDriver>> = { cloudflare: "cloudflare", process: "inline", vercel: "vercel" }

export function prepareHostRuntime(definitions: Record<string, ScheduleDefinition>, driver: ScheduleDriver): ScheduleDefinitionRegistry {
  resetScheduleRuntime()
  setScheduleRunStore(createMemoryScheduleRunStore())
  const registry: ScheduleDefinitionRegistry = Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => ({ default: definition })]))
  const timers = timerDrivers[driver]
  if (timers) installTimerWorkflow(timers, registry)
  else installStartedSchedules({ registry })
  return registry
}

export async function loadDueDefinitions(registry: ScheduleDefinitionRegistry, at: Date): Promise<{ cron: string, definition: ScheduleDefinition & { cron: string }, name: string }[]> {
  const due: { cron: string, definition: ScheduleDefinition & { cron: string }, name: string }[] = []
  for (const [name, load] of Object.entries(registry)) {
    const definition = unwrapScheduleDefinition(await load())
    if (definition && isScheduleDue({ cron: definition.cron, id: name }, at)) due.push({ cron: definition.cron, definition, name })
  }
  return due
}

export function hostEnv(host: Exclude<ScheduleDriver, "process">): void {
  vi.stubEnv("VITEHUB_HOST", host)
}
