import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { defineSchedule } from "../src/definition.ts"
import { inspectScheduleConsoleRecords, scheduleConsoleSection } from "../src/inspect.ts"
import { readScheduleConsoleRecords } from "../src/runtime/console.ts"
import { installProcessScheduleRuntime } from "../src/runtime/process.ts"
import { resetScheduleRuntime, setScheduleRuntimeRegistry } from "../src/runtime/state.ts"
import { createMemoryScheduleRunStore } from "../src/runtime/store.ts"
import { deferred, installManagedProcessRuntime, scheduleProject } from "./support/setup.ts"

afterEach(() => {
  resetScheduleRuntime()
})

describe("Schedule Console runtime records", () => {
  it("does not advertise manual execution for a Definition without cron", async () => {
    const root = await scheduleProject("vitehub-schedule-startable-console-", {
      "server/schedules/reminder.ts": "export default defineSchedule({ run: () => {}, manual: true })\n",
    })
    const records = await inspectScheduleConsoleRecords({ projectRoot: root, rootDir: root, serverRootDir: root })
    const reminder = records.find(record => record.id === "definition:reminder")
    expect(reminder).toMatchObject({ cells: { manual: "Disabled", timing: "Started by code" }, runnable: false })
    expect(reminder?.fields).not.toContainEqual({ label: "Manual", value: "Enabled" })
  })

  it("shows the time zone and cron that the process runtime uses, from any expression", async () => {
    const root = await scheduleProject("vitehub-schedule-console-", {
      "server/schedules/brief.ts": "const zone = 'Europe/Madrid'\nexport default defineSchedule({ cron: '15 6 * * 1-5', timeZone: zone, run: () => {} })\n",
    })
    const [built] = await inspectScheduleConsoleRecords({ projectRoot: root, rootDir: root, serverRootDir: root })
    expect(built!.fields).toContainEqual({ label: "Time zone", value: "Not a static string" })

    const zone = "Europe/Madrid"
    const cron = ["15", "6", "*", "*", "1-5"].join(" ")
    await installManagedProcessRuntime({
      interval: "1m",
      registry: { brief: async () => defineSchedule({ cron, run: () => {}, timeZone: zone }) },
    })
    expect(await readScheduleConsoleRecords()).toEqual([{
      cells: { schedule: "brief", timing: "15 6 * * 1-5 (Europe/Madrid)" },
      fields: [{ label: "Cron", value: "15 6 * * 1-5" }, { label: "Time zone", value: "Europe/Madrid" }],
      id: built!.id,
    }])
  })

  it("shows UTC for a Schedule without a time zone", async () => {
    await installManagedProcessRuntime({
      registry: { report: async () => ({ default: defineSchedule({ cron: "0 9 * * *", run: () => {} }) }) },
    })
    expect(await readScheduleConsoleRecords()).toEqual([{
      cells: { schedule: "report", timing: "0 9 * * *" },
      fields: [{ label: "Cron", value: "0 9 * * *" }, { label: "Time zone", value: "UTC" }],
      id: "definition:report",
    }])
  })

  it("reads the scheduled snapshot without loading the registry again", async () => {
    const handler = vi.fn()
    const load = vi.fn()
      .mockResolvedValueOnce(defineSchedule({ cron: "0 8 * * *", run: handler, timeZone: "Europe/Madrid" }))
      .mockResolvedValue(defineSchedule({ cron: "0 9 * * *", run: handler, timeZone: "UTC" }))
    const controller = await installManagedProcessRuntime({
      now: () => new Date("2026-07-15T06:00:00.000Z"),
      registry: { report: load },
    })
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce())
    const expected = [{
      cells: { schedule: "report", timing: "0 8 * * * (Europe/Madrid)" },
      fields: [{ label: "Cron", value: "0 8 * * *" }, { label: "Time zone", value: "Europe/Madrid" }],
      id: "definition:report",
    }]
    expect(await readScheduleConsoleRecords()).toEqual(expected)
    expect(await readScheduleConsoleRecords()).toEqual(expected)
    expect(load).toHaveBeenCalledOnce()
    await controller.close()
    expect(await readScheduleConsoleRecords()).toEqual([])
  })

  it("keeps the build-time records for a registry without a Process Runtime", async () => {
    const load = vi.fn(async () => defineSchedule({ cron: "0 9 * * *", run: () => {} }))
    setScheduleRuntimeRegistry({ report: load })
    expect(await readScheduleConsoleRecords()).toEqual([])
    expect(load).not.toHaveBeenCalled()
  })

  it("restores the active snapshot when a replacement runtime fails to install", async () => {
    await installManagedProcessRuntime({
      registry: { report: async () => defineSchedule({ cron: "0 9 * * *", run: () => {} }) },
    })
    const expected = await readScheduleConsoleRecords()
    await expect(installProcessScheduleRuntime({
      registry: { invalid: async () => ({ cron: "bad", run: () => {} }) },
      scheduleRunStore: createMemoryScheduleRunStore(),
    })).rejects.toThrow("five-field cron expression")
    expect(await readScheduleConsoleRecords()).toEqual(expected)
  })

  it("keeps the active snapshot while a replacement loads and reconciles", async () => {
    const controller = await installManagedProcessRuntime({
      registry: { report: async () => defineSchedule({ cron: "0 9 * * *", run: () => {}, timeZone: "Europe/Madrid" }) },
    })
    const expected = await readScheduleConsoleRecords()
    const loading = deferred()
    const reconciliation = deferred()
    const reconciling = deferred()
    const scheduleRunStore = createMemoryScheduleRunStore()
    vi.spyOn(scheduleRunStore, "listRuns").mockImplementation(async () => {
      reconciling.resolve()
      await reconciliation.promise
      return []
    })
    const installing = installManagedProcessRuntime({
      registry: { replacement: async () => {
        await loading.promise
        return defineSchedule({ cron: "0 10 * * *", run: () => {} })
      } },
      scheduleRunStore,
    })
    onTestFinished(() => {
      loading.resolve()
      reconciliation.resolve()
    })

    expect(await readScheduleConsoleRecords()).toEqual(expected)
    loading.resolve()
    await reconciling.promise
    expect(await readScheduleConsoleRecords()).toEqual(expected)
    reconciliation.resolve()
    const replacement = await installing
    expect(await readScheduleConsoleRecords()).toEqual([{
      cells: { schedule: "replacement", timing: "0 10 * * *" },
      fields: [{ label: "Cron", value: "0 10 * * *" }, { label: "Time zone", value: "UTC" }],
      id: "definition:replacement",
    }])
    await replacement.close()
    expect(await readScheduleConsoleRecords()).toEqual(expected)
    await controller.close()
    expect(await readScheduleConsoleRecords()).toEqual([])
  })

  it.each(["previous", "replacement"] as const)("keeps only live snapshots when closing the %s controller first", async (first) => {
    const controller = await installManagedProcessRuntime({
      registry: { report: async () => defineSchedule({ cron: "0 9 * * *", run: () => {} }) },
    })
    const previous = await readScheduleConsoleRecords()
    const replacement = await installManagedProcessRuntime({
      registry: { replacement: async () => defineSchedule({ cron: "0 10 * * *", run: () => {} }) },
    })
    const expected = await readScheduleConsoleRecords()
    if (first === "previous") {
      await controller.close()
      expect(await readScheduleConsoleRecords()).toEqual(expected)
      await replacement.close()
    }
    else {
      await replacement.close()
      expect(await readScheduleConsoleRecords()).toEqual(previous)
      await controller.close()
    }
    expect(await readScheduleConsoleRecords()).toEqual([])
  })

  it("keeps the build-time records when this process runs no Schedules", async () => {
    expect(await readScheduleConsoleRecords()).toEqual([])
  })

  it("names the runtime reader in the Console section", () => {
    expect(scheduleConsoleSection).toMatchObject({ runtime: { export: "readScheduleConsoleRecords", module: expect.stringMatching(/[\\/]schedule[\\/](?:src|dist)[\\/]runtime[\\/]console\.(?:ts|js)$/) } })
  })
})

describe("Schedule operations during Process Runtime installation", () => {
  it("holds a Console read until the runtime installs and does not hold other work", async () => {
    const gate = deferred()
    const store = createMemoryScheduleRunStore()
    const listRuns = store.listRuns.bind(store)
    store.listRuns = async (options) => {
      await gate.promise
      return listRuns(options)
    }
    const installation = installManagedProcessRuntime({
      catchUp: "2m",
      registry: { brief: async () => defineSchedule({ cron: "* * * * *", run: () => {} }) },
      scheduleRunStore: store,
    })

    let read = false
    const records = readScheduleConsoleRecords().then((value) => { read = true; return value })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(read).toBe(false)

    gate.resolve()
    await installation
    expect(await records).toHaveLength(1)
  })

  it("fails a Console read with the installation error", async () => {
    const failure = new Error("store unavailable")
    const installation = installProcessScheduleRuntime({
      registry: { brief: async () => { throw failure } },
      scheduleRunStore: createMemoryScheduleRunStore(),
    })
    await installation.catch(() => {})
    await expect(readScheduleConsoleRecords()).rejects.toBe(failure)
  })

  it("logs how long the installation took", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    onTestFinished(() => info.mockRestore())
    await installManagedProcessRuntime({ registry: {} })
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^\[vitehub:schedule\] runtime installed in \d+ ms$/))
  })
})
