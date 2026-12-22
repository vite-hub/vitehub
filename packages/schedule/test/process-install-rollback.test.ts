import { createMemoryLeaseStore } from "@vite-hub/runtime"
import { expect, it, onTestFinished, vi } from "vitest"

import { defineSchedule } from "../src/definition.ts"
import { deferred } from "./support/setup.ts"

it("keeps a newer install's registry when an older overlapping install fails", async () => {
  vi.resetModules()
  const { installProcessScheduleRuntime } = await import("../src/runtime/process.ts")
  const state = await import("../src/runtime/state.ts")
  const { createMemoryScheduleRunStore } = await import("../src/runtime/store.ts")
  const install = (registry: Parameters<typeof installProcessScheduleRuntime>[0]["registry"]) => installProcessScheduleRuntime({
    catchUp: "0s",
    leases: createMemoryLeaseStore(),
    registry,
    scheduleRunStore: createMemoryScheduleRunStore(),
  })

  const first = deferred<never>()
  const registryA = { a: () => first.promise }
  const registryB = { b: async () => defineSchedule({ cron: "0 0 1 1 *", run() {} }) }

  const installA = install(registryA)
  await vi.waitFor(() => expect(state.getScheduleRuntimeRegistry()).toBe(registryA))
  const controllerB = await install(registryB)
  onTestFinished(() => controllerB.close())
  first.reject(new Error("a failed"))
  await expect(installA).rejects.toThrow("a failed")

  expect(state.getScheduleRuntimeRegistry()).toBe(registryB)
  expect(await state.loadScheduleDefinition("b")).toBeDefined()
})
