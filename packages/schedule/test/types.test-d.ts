import { expectTypeOf, it } from "vitest"

import { defineSchedule } from "../src/index.ts"
import { executeStaticSchedule } from "../src/runtime.ts"
import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { hubSchedule } from "../src/vite.ts"
import "../src/runtime.ts"
import registry from "#vitehub/schedule/registry"
import type { Duration, LeaseStore } from "@vite-hub/runtime"
import type { ProcessScheduleRuntimeOptions, ScheduleRuntimeController } from "../src/runtime/process.ts"
import type { ScheduleProcessRuntimeOptions } from "../src/vite.ts"
import type { ScheduleDefinitionRegistry, ScheduleRunStore } from "../src/types.ts"

import type { ScheduleRunContext } from "../src/index.ts"

it("infers schedule run result types", () => {
  const schedule = defineSchedule({ cron: "0 9 * * *", run: async context => context.id })

  expectTypeOf(schedule.cron).toEqualTypeOf<string>()
  expectTypeOf(schedule.run).parameters.toEqualTypeOf<[ScheduleRunContext<undefined>]>()
  expectTypeOf(schedule.run).returns.toEqualTypeOf<string | Promise<string>>()
})

it("types the defineSchedule helper signature", () => {
  defineSchedule({
    cron: "0 9 * * *",
    manual: true,
    run: async (context) => {
      expectTypeOf(context.scheduledAt).toEqualTypeOf<Date>()
      expectTypeOf(context.waitUntil).toEqualTypeOf<(promise: PromiseLike<unknown>) => void>()
      context.waitUntil(Promise.resolve())
    },
  })

  const manual = defineSchedule({ cron: "0 9 * * *", manual: true, run: async context => context.id })
  expectTypeOf(manual.cron).toEqualTypeOf<string>()
  expectTypeOf(manual.options).toEqualTypeOf<{ manual?: boolean } | undefined>()

  // @ts-expect-error the positional form was removed.
  defineSchedule("0 9 * * *", () => {})

  defineSchedule({ run: async (context) => {
    expectTypeOf(context.payload).toEqualTypeOf<unknown>()
  } })

  // @ts-expect-error run is required.
  defineSchedule({ cron: "0 9 * * *" })

  // @ts-expect-error id is not a schedule definition option.
  defineSchedule({ cron: "0 9 * * *", run: () => {}, id: "daily-report" })

  // @ts-expect-error manual must be a boolean when provided.
  defineSchedule({ cron: "0 9 * * *", run: () => {}, manual: "yes" })

  // @ts-expect-error Runtime Schedules were removed.
  defineSchedule({ cron: "0 9 * * *", run: () => {}, allowRuntimeSchedules: true })

  expectTypeOf(defineSchedule({ cron: "0 9 * * *", run: () => {}, timeZone: "Europe/Copenhagen" }).timeZone).toEqualTypeOf<string | undefined>()
  defineSchedule({ cron: "0 9 * * *", timeZone: "Europe/Copenhagen", run: () => {} })

  // @ts-expect-error timeZone must be a string when provided.
  defineSchedule({ cron: "0 9 * * *", run: () => {}, timeZone: 1 })
})

it("types host waitUntil for Static Schedule execution", async () => {
  const waitUntil = (promise: PromiseLike<unknown>) => { void promise }

  await executeStaticSchedule({
    cron: "0 9 * * *",
    definition: defineSchedule({ cron: "0 9 * * *", run: async () => {} }),
    name: "daily-report",
    waitUntil,
  })
})

it("types the generated schedule registry module", () => {
  expectTypeOf(registry).toEqualTypeOf({} as ScheduleDefinitionRegistry)
})

it("types the Process Schedule Runtime", () => {
  expectTypeOf<ProcessScheduleRuntimeOptions>().toEqualTypeOf<{
    catchUp?: Duration
    concurrency?: number
    interval?: Duration
    leaseTtl?: Duration
    leases?: LeaseStore
    now?: () => Date
    onError?: (error: unknown) => void
    prefix?: string
    registry: ScheduleDefinitionRegistry
    scheduleRunStore: ScheduleRunStore
    timings?: Readonly<Record<string, { cron: string, timeZone?: string }>>
  }>()
  expectTypeOf(installProcessScheduleRuntime).parameter(0).toEqualTypeOf<ProcessScheduleRuntimeOptions>()
  expectTypeOf(installProcessScheduleRuntime).returns.toEqualTypeOf<Promise<ScheduleRuntimeController>>()
})

it("types generated Nitro Process Runtime options", () => {
  expectTypeOf<ScheduleProcessRuntimeOptions>().toEqualTypeOf<{
    catchUp?: Duration
    concurrency?: number
    driver: "process"
    interval?: Duration
    leaseTtl?: Duration
    prefix?: string
  }>()
  hubSchedule({ retention: "30 days", runtime: { catchUp: "0s", concurrency: 2, driver: "process", interval: "5s", prefix: "app:schedule" } })
  // @ts-expect-error retention is a Duration string such as "30 days".
  hubSchedule({ retention: "a month" })

  // @ts-expect-error Generated Process Runtime does not serialize test clocks.
  hubSchedule({ runtime: { driver: "process", now: () => new Date() } })
})
