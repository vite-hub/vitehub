import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"
import { resolveConfig } from "vite"

import { hubSchedule } from "../../schedule/src/vite.ts"
import { hubDatabase } from "../src/vite.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createProject() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-schedule-cloudflare-database-"))
  roots.push(root)
  await mkdir(join(root, "server", "schedules"), { recursive: true })
  await writeFile(join(root, "server", "schedules", "cleanup.ts"), "export default defineSchedule({ cron: '0 * * * *', handler: () => {} })")
  return root
}

describe("Cloudflare Schedule Database selection", () => {
  it.each([
    { names: ["default", "analytics"], database: "default" },
    { names: ["analytics"], database: "analytics" },
    { names: ["analytics", "orders"], database: undefined },
  ])("selects $database for the Cloudflare wake with Databases $names", async ({ names, database }) => {
    const root = await createProject()
    await mkdir(join(root, "server", "databases"), { recursive: true })
    for (const name of names) {
      await writeFile(join(root, "server", "databases", `${name}.ts`), `export default defineDatabase({ name: ${JSON.stringify(name)}, cloudflare: { binding: ${JSON.stringify(name.toUpperCase())} }, schema: {} })`)
    }
    const config = { configFile: false as const, plugins: [hubSchedule(), hubDatabase()], root, logLevel: "silent" as const, nitro: { preset: "cloudflare-module" } }
    await resolveConfig(config, "build")
    const pluginSource = await readFile(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"), "utf8")
    const hints = await readFile(join(root, ".vitehub", "hints.json"), "utf8")
    if (database === undefined) {
      expect(pluginSource).not.toContain("useScheduleStorage")
      expect(pluginSource).toContain("{ registry: scheduleRegistry")
      expect(hints).toContain("SCHEDULE_RUNS_IN_WORKER_MEMORY")
    } else {
      expect(pluginSource).toContain(`useScheduleStorage({ database: ${JSON.stringify(database)} })`)
      expect(pluginSource).toContain("{ run: executeRecordedSchedule, registry: scheduleRegistry")
      expect(hints).not.toContain("SCHEDULE_RUNS_IN_WORKER_MEMORY")
    }
  })

  it("keeps the Worker memory hint when only a standalone wake is generated", async () => {
    const root = await createProject()
    await mkdir(join(root, "server", "databases"), { recursive: true })
    await writeFile(join(root, "server", "databases", "default.ts"), "export default defineDatabase({ cloudflare: { binding: 'DB' }, schema: {} })")
    const config = { configFile: false as const, plugins: [hubSchedule({ providerOutput: "standalone" }), hubDatabase()], root, logLevel: "silent" as const, nitro: { preset: "cloudflare-module" } }
    await resolveConfig(config, "build")
    expect(await readFile(join(root, ".vitehub", "hints.json"), "utf8")).toContain("SCHEDULE_RUNS_IN_WORKER_MEMORY")
    expect(existsSync(join(root, ".vitehub", "nitro", "schedule", "plugin.ts"))).toBe(false)
  })
})
