import { vi } from "vitest"

import { processScheduleCapabilities } from "../../src/capabilities.ts"
import { installProcessScheduleRuntime } from "../../src/runtime/process.ts"
import { getScheduleRunStore } from "../../src/runtime/state.ts"
import { prepareHostRuntime } from "./host.ts"
import { defineScheduleConformanceSuite } from "./spec.ts"

import type { ScheduleRuntimeController } from "../../src/runtime/process.ts"

const intervalMs = 1_000
let controller: ScheduleRuntimeController | undefined
let advancing: Promise<void> = Promise.resolve()

async function flush(): Promise<void> {
  for (let round = 0; round < 40; round++) await vi.advanceTimersByTimeAsync(0)
}

defineScheduleConformanceSuite({
  capabilities: processScheduleCapabilities,
  fire(at) {
    vi.setSystemTime(at)
    advancing = vi.advanceTimersByTimeAsync(intervalMs).then(() => undefined)
  },
  async idle() {
    await advancing
    await flush()
    const store = getScheduleRunStore()
    while ((await store.listRuns()).some(run => run.status === "queued" || run.status === "running")) {
      await vi.advanceTimersByTimeAsync(100)
      await flush()
    }
  },
  name: "process",
  async setup(definitions) {
    const registry = prepareHostRuntime(definitions, "process")
    controller = await installProcessScheduleRuntime({ catchUp: "0s", interval: `${intervalMs}ms`, registry, scheduleRunStore: getScheduleRunStore() })
  },
  async teardown() {
    await controller?.close()
    controller = undefined
  },
})
