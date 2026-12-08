import { vi } from "vitest"
import { defineWorkflow } from "@vite-hub/workflow"
import { resetWorkflowRuntime, setWorkflowRuntimeRegistry } from "@vite-hub/workflow/runtime/state"

import { installStartedSchedules } from "../src/runtime/started.ts"
import { scheduleTimerWorkflow } from "./timer-workflow.ts"
import { scheduleTimerWorkflowName } from "../src/runtime/started-name.ts"

import type { ScheduleDefinitionRegistry } from "../src/types.ts"

export function installInlineStartedSchedules(registry: ScheduleDefinitionRegistry): void {
  resetWorkflowRuntime()
  setWorkflowRuntimeRegistry({ [scheduleTimerWorkflowName]: async () => defineWorkflow(scheduleTimerWorkflow(registry)) })
  installStartedSchedules({ registry })
}

export async function advanceTo(at: Date | string): Promise<void> {
  const target = new Date(at).getTime()
  await vi.advanceTimersByTimeAsync(Math.max(0, target - Date.now()))
  for (let round = 0; round < 20; round++) await vi.advanceTimersByTimeAsync(0)
}
