import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { createScheduleNitroConfig } from "../src/vite.ts"
import { scheduleProject } from "./support/setup.ts"

type InternalOptions = NonNullable<Parameters<typeof createScheduleNitroConfig>[0]> & {
  leaseDatabaseImport?: string
  memoryProcessStores?: boolean
  runDatabase?: { from: string, name: string }
}

const runDatabase = { from: "@vite-hub/database/schedule-storage", name: "default" }

async function generate(options: Partial<InternalOptions> & { nitro?: unknown }, file: string): Promise<string> {
  const root = await scheduleProject("vitehub-schedule-history-", {
    "src/cleanup.schedule.ts": "export default defineSchedule({ cron: '0 0 * * *', run: () => {} })\n",
  })
  await createScheduleNitroConfig({ command: "build", root, runDatabase, leaseDatabaseImport: "@vite-hub/database", ...options } as InternalOptions)
  return await readFile(join(root, ".vitehub/nitro/schedule", file), "utf8")
}

describe("Schedule run history on hosts with a Default Database", () => {
  it("keeps Process Runtime runs in the Database when the app has no KV", async () => {
    const plugin = await generate({ memoryProcessStores: true, providerOutput: false, runtime: { driver: "process" } }, "plugin.ts")

    expect(plugin).toContain("useScheduleStorage({ database: \"default\" })")
    expect(plugin).toMatch(/scheduleRunStore: createKVScheduleRunStore\(scheduleStoreOptions\)/)
    expect(plugin).not.toContain("createMemoryScheduleRunStore")
  })

  it("keeps Process Runtime runs in memory when the app has no Default Database", async () => {
    const plugin = await generate({ memoryProcessStores: true, providerOutput: false, runDatabase: undefined, runtime: { driver: "process" } }, "plugin.ts")

    expect(plugin).toContain("createMemoryScheduleRunStore")
  })

  it("gets the Database lease store inside the Cloudflare scheduled event", async () => {
    const plugin = await generate({ nitro: { preset: "cloudflare-module" }, providerOutput: "nitro" }, "plugin.ts")
    expect(plugin).toContain('import { useLeases } from "@vite-hub/database"')
    expect(plugin).toContain("run: createHostScheduleRunner(useLeases())")
  })

  it("records the runs of Vercel cron routes in the Database", async () => {
    const options = { nitro: { preset: "vercel" }, providerOutput: "nitro" } as const
    const plugin = await generate(options, "plugin.ts")
    const runner = await generate(options, "runner.mjs")

    expect(plugin).toContain("setScheduleRunStore(createKVScheduleRunStore({ kvStore: useScheduleStorage({ database: \"default\" }) }))")
    expect(runner).toContain("createHostScheduleRunner(useLeases())")
    expect(runner).not.toMatch(/import \{ executeStaticSchedule, /)
  })

  it.each([true, false])("records Nitro-owned Vercel wakes with the Process Runtime (memory stores: %s)", async (memoryProcessStores) => {
    const options = { memoryProcessStores, nitro: { preset: "vercel" }, providerOutput: "nitro", runtime: { driver: "process" } } as const
    const plugin = await generate(options, "plugin.ts")
    const runner = await generate(options, "runner.mjs")

    expect(runner).toContain("createHostScheduleRunner(useLeases())")
    expect(plugin).toContain("kvStore: useScheduleStorage({ database: \"default\" })")
    expect(plugin).toContain("scheduleRunStore: createKVScheduleRunStore(scheduleStoreOptions)")
  })

  it("keeps Process Runtime run history on KV when KV is configured on Node", async () => {
    const plugin = await generate({ memoryProcessStores: false, providerOutput: false, runtime: { driver: "process" } }, "plugin.ts")

    expect(plugin).toContain("kvStore: scheduleKVStorage")
    expect(plugin).not.toContain("useScheduleStorage")
  })
})
