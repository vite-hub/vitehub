import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { discoverScheduleDefinitions, discoverStartableScheduleDefinitions } from "../src/discovery.ts"

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createTempDir(prefix: string) {
  const rootDir = await mkdtemp(join(tmpdir(), prefix))
  directories.push(rootDir)
  return rootDir
}

describe("discoverScheduleDefinitions", () => {
  it("derives Vite schedule identity from the schedule file location", async () => {
    const rootDir = await createTempDir("vitehub-schedule-vite-discovery-")
    await mkdir(join(rootDir, "src", "emails"), { recursive: true })
    await writeFile(join(rootDir, "src", "emails", "digest.schedule.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "src", "billing.schedule.ts"), "export default null\n", "utf8")

    expect(discoverScheduleDefinitions({
      mode: "vite-suffix",
      rootDir,
    }).map(definition => definition.name)).toEqual([
      "billing",
      "emails/digest",
    ])
  })

  it("derives server schedule identity from the server schedules location", async () => {
    const scanDir = await createTempDir("vitehub-schedule-server-discovery-")
    await mkdir(join(scanDir, "schedules", "emails"), { recursive: true })
    await mkdir(join(scanDir, "schedules", "billing"), { recursive: true })
    await writeFile(join(scanDir, "schedules", "emails", "digest.ts"), "export default null\n", "utf8")
    await writeFile(join(scanDir, "schedules", "billing", "index.ts"), "export default null\n", "utf8")
    await writeFile(join(scanDir, "schedules", "welcome.d.ts"), "export type Welcome = string\n", "utf8")
    await writeFile(join(scanDir, "schedules", "emails", "digest.test.ts"), "import { it } from 'vitest'\n", "utf8")
    await writeFile(join(scanDir, "schedules", "billing", "index.spec.mjs"), "export {}\n", "utf8")

    expect(discoverScheduleDefinitions({
      mode: "server-schedules",
      scanDirs: [scanDir],
    }).map(definition => definition.name)).toEqual([
      "billing",
      "emails/digest",
    ])
  })

  it("discovers server schedules through Vite discovery", async () => {
    const rootDir = await createTempDir("vitehub-schedule-vite-server-discovery-")
    await mkdir(join(rootDir, "server", "schedules", "emails"), { recursive: true })
    await mkdir(join(rootDir, "server", "schedules", "billing"), { recursive: true })
    await writeFile(join(rootDir, "server", "schedules", "emails", "digest.ts"), "export default null\n", "utf8")
    await writeFile(join(rootDir, "server", "schedules", "billing", "index.ts"), "export default null\n", "utf8")

    expect(discoverScheduleDefinitions({ rootDir })).toMatchObject([
      { name: "billing", source: "server-schedules" },
      { name: "emails/digest", source: "server-schedules" },
    ])
  })

  it("discovers suffix schedules in a sibling Nuxt server directory", async () => {
    const rootDir = await createTempDir("vitehub-schedule-nuxt-server-discovery-")
    const appDir = join(rootDir, "app")
    const serverDir = join(rootDir, "server")
    await mkdir(join(serverDir, "schedules"), { recursive: true })
    await writeFile(join(serverDir, "monthly.schedule.ts"), "export default null\n", "utf8")
    await writeFile(join(serverDir, "schedules", "daily.schedule.ts"), "export default null\n", "utf8")

    expect(discoverScheduleDefinitions({
      rootDir: appDir,
      serverDirs: [serverDir],
      serverRootDir: rootDir,
    })).toMatchObject([
      { name: "daily.schedule", source: "server-schedules" },
      { name: "monthly", source: "vite-suffix" },
    ])
  })

  it("does not parse defineSchedule options to override discovery identity", async () => {
    const rootDir = await createTempDir("vitehub-schedule-ignore-inline-id-")
    await writeFile(
      join(rootDir, "daily.schedule.ts"),
      "export default defineSchedule({ cron: '0 9 * * *', run: () => {}, id: 'reports/daily' } as never)\n",
      "utf8",
    )

    expect(discoverScheduleDefinitions({
      mode: "vite-suffix",
      rootDir,
    }).map(definition => definition.name)).toEqual(["daily"])
  })

  it("reads manual opt-in from object-shaped defineSchedule calls", async () => {
    const rootDir = await createTempDir("vitehub-schedule-manual-opt-in-")
    await writeFile(
      join(rootDir, "daily.schedule.ts"),
      "export default defineSchedule({ cron: '0 9 * * *', run: () => {}, manual: true /* manual runs */ })\n",
      "utf8",
    )
    await writeFile(
      join(rootDir, "weekly.schedule.ts"),
      "export default defineSchedule({ cron: '0 9 * * 1', run: () => {}, manual: true // manual runs\n})\n",
      "utf8",
    )

    expect(discoverScheduleDefinitions({
      mode: "vite-suffix",
      rootDir,
    }).map(definition => [definition.name, definition.manual])).toEqual([
      ["daily", true],
      ["weekly", true],
    ])
  })

  it("rejects a literal cron that is not five fields", async () => {
    const rootDir = await createTempDir("vitehub-schedule-six-field-cron-")
    await writeFile(join(rootDir, "daily.schedule.ts"), "export default defineSchedule({ cron: '0 0 9 * * *', run: () => {} })\n", "utf8")

    expect(() => discoverScheduleDefinitions({ rootDir })).toThrow(expect.objectContaining({ code: "SCHEDULE_C0002" }))
  })

  it("reports duplicate discovery identities from location", async () => {
    const rootDir = await createTempDir("vitehub-schedule-duplicates-")
    const scanDir = await createTempDir("vitehub-schedule-duplicates-scan-")
    await mkdir(join(rootDir, "src"), { recursive: true })
    await mkdir(scanDir, { recursive: true })
    await writeFile(join(rootDir, "src", "daily.schedule.ts"), "export default null\n", "utf8")
    await writeFile(join(scanDir, "daily.schedule.ts"), "export default null\n", "utf8")

    expect(() => discoverScheduleDefinitions({
      mode: "vite-suffix",
      rootDir,
      scanDirs: [join(rootDir, "src"), scanDir],
    })).toThrow(/Duplicate schedule name "daily"/)
  })
})

describe("suffix files of a framework", () => {
  it("leaves a route file that ends in .schedule.ts to its framework", async () => {
    const rootDir = await createTempDir("vitehub-schedule-route-file-")
    await mkdir(join(rootDir, "app", "routes"), { recursive: true })
    await mkdir(join(rootDir, "src"), { recursive: true })
    await writeFile(join(rootDir, "app", "routes", "jobs.schedule.ts"), "export async function action() {\n  return Response.json({ ok: true })\n}\n", "utf8")
    await writeFile(join(rootDir, "src", "welcome.schedule.ts"), "export default null\n", "utf8")

    expect(discoverScheduleDefinitions({ rootDir }).map(definition => definition.name)).toEqual(["welcome"])
  })
})

describe("Schedule discovery with a runner", () => {
  async function project(runner: string) {
    const rootDir = await createTempDir("vitehub-schedule-runner-discovery-")
    await mkdir(join(rootDir, "server", "schedules"), { recursive: true })
    const schedule = (options: string) => `import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ ${options}run: () => {} })\n`
    await writeFile(join(rootDir, "server", "schedules", "cleanup.ts"), schedule('cron: "0 0 * * *", '))
    await writeFile(join(rootDir, "server", "schedules", "learn.ts"), schedule(`cron: "* * * * *", runner: ${runner}, `))
    await writeFile(join(rootDir, "server", "schedules", "remind.ts"), schedule(""))
    return {
      cron: () => discoverScheduleDefinitions({ rootDir }).map(definition => definition.name),
      startable: () => discoverStartableScheduleDefinitions({ rootDir }).map(definition => definition.name),
      withoutCron: () => writeFile(join(rootDir, "server", "schedules", "remind.ts"), schedule(`runner: ${runner}, `)),
    }
  }

  afterEach(() => vi.unstubAllEnvs())

  it("gives each Schedule to one build", async () => {
    const { cron, startable } = await project('"home"')
    expect(cron()).toEqual(["cleanup"])
    expect(startable()).toEqual(["remind"])
    vi.stubEnv("VITEHUB_RUNNER", "home")
    expect(cron()).toEqual(["learn"])
    expect(startable()).toEqual([])
    vi.stubEnv("VITEHUB_RUNNER", "office")
    expect(cron()).toEqual([])
  })

  it("rejects a runner that the build cannot read", async () => {
    const { cron } = await project("process.env.RUNNER")
    expect(cron).toThrow(expect.objectContaining({ code: "SCHEDULE_RUNNER_INVALID" }))
  })

  it("rejects a runner Schedule that nothing can start", async () => {
    const { startable, withoutCron } = await project('"home"')
    await withoutCron()
    expect(startable).toThrow(expect.objectContaining({ code: "SCHEDULE_RUNNER_NEEDS_CRON" }))
  })
})
