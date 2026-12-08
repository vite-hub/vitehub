import { vi } from "vitest"

import { isScheduleDue } from "../../src/runtime/due.ts"
import { createMemoryStartedScheduleStore, installStartedSchedules, runStartedSchedules } from "../../src/runtime/started.ts"
import { startedSchedulesTickName } from "../../src/runtime/started-name.ts"
import { resetScheduleRuntime, setScheduleRunStore } from "../../src/runtime/state.ts"
import { createMemoryScheduleRunStore } from "../../src/runtime/store.ts"
import { unwrapScheduleDefinition } from "../../src/runtime/static.ts"

import type { ScheduleCapabilities, ScheduleDriver } from "../../src/internal/capabilities.ts"
import type { ScheduleDefinition, ScheduleDefinitionRegistry } from "../../src/types.ts"

export interface ScheduleConformanceHost {
  name: ScheduleDriver
  capabilities: ScheduleCapabilities
  setup: (definitions: Record<string, ScheduleDefinition>) => Promise<void>
  fire: (at: Date) => void
  idle: () => Promise<void>
  teardown: () => Promise<void>
}

export function prepareHostRuntime(definitions: Record<string, ScheduleDefinition>, capabilities: ScheduleCapabilities): ScheduleDefinitionRegistry {
  resetScheduleRuntime()
  setScheduleRunStore(createMemoryScheduleRunStore())
  const registry: ScheduleDefinitionRegistry = Object.fromEntries(Object.entries(definitions).map(([name, definition]) => [name, async () => ({ default: definition })]))
  installStartedSchedules({ registry, store: createMemoryStartedScheduleStore() })
  if (capabilities.start) registry[startedSchedulesTickName] = async () => ({ default: { cron: "* * * * *", run: runStartedSchedules } })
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
