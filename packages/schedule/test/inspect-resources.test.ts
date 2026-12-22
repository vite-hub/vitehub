import { describe, expect, it } from "vitest"

import { collectViteHubResourceSummaries } from "@vite-hub/internal/inspect"

import { hubSchedule } from "../src/vite.ts"
import { resolvePluginConfig, runPluginConfig, scheduleProject } from "./support/setup.ts"

function project() {
  return scheduleProject("vitehub-schedule-resources-", {
    "server/schedules/cleanup.ts": "export default defineSchedule({ cron: '0 3 * * *', run: () => {} })\n",
    "server/schedules/daily.ts": "export default defineSchedule({ cron: '0 8 * * *', timeZone: 'Europe/Madrid', run: () => {} })\n",
    "server/schedules/reminder.ts": "export default defineSchedule({ run: () => {} })\n",
  })
}

async function resolvePlugin(root: string, preset?: string, options?: Parameters<typeof hubSchedule>[0]) {
  const plugin = hubSchedule(options)
  const config: Record<string, unknown> = preset
    ? { command: "build", nitro: { preset }, plugins: [{ name: "@vite-hub/workflow/vite" }], root }
    : { command: "build", root }
  await runPluginConfig(plugin, config)
  await resolvePluginConfig(plugin, config)
  return { config, plugin }
}

describe("hubSchedule resources", () => {
  it("lists one Cloudflare cron trigger per Schedule, with the crons the build writes", async () => {
    const { config, plugin } = await resolvePlugin(await project(), "cloudflare_module", { cron: { cleanup: "0 4 * * 1-5" } })

    const resources = await collectViteHubResourceSummaries([plugin])
    expect(resources).toEqual([
      expect.objectContaining({ definition: "cleanup", host: "cloudflare", kind: "cloudflare-cron", name: "0 4 * * MON,TUE,WED,THU,FRI", owner: "schedule" }),
      expect.objectContaining({ definition: "daily", host: "cloudflare", kind: "cloudflare-cron", name: "0 6,7 * * *", owner: "schedule" }),
    ])
    expect(resources.every(resource => resource.binding === undefined)).toBe(true)
    expect(config).toHaveProperty("nitro.cloudflare.wrangler.triggers.crons", [...new Set(resources.map(resource => resource.name))])
  })

  it("lists nothing on other hosts", async () => {
    const { plugin } = await resolvePlugin(await project(), "node-server")
    expect(await collectViteHubResourceSummaries([plugin])).toEqual([])
  })

  it("lists nothing when the Process Runtime runs the Schedules", async () => {
    const { plugin } = await resolvePlugin(await project(), "cloudflare_module", { runtime: { driver: "process" } })
    expect(await collectViteHubResourceSummaries([plugin])).toEqual([])
  })
})

describe("hubSchedule standalone resources", () => {
  function suffixProject() {
    return scheduleProject("vitehub-schedule-resources-suffix-", {
      "src/cleanup.schedule.ts": "export default defineSchedule({ cron: '0 3 * * *', run: () => {} })\n",
    })
  }

  it.each([[undefined], [{ providerOutput: "standalone" as const }]])("lists the cron of the standalone Schedule Worker when no host is known, for %j", async (options) => {
    const { plugin } = await resolvePlugin(await suffixProject(), undefined, options)
    expect(await collectViteHubResourceSummaries([plugin])).toEqual([
      expect.objectContaining({ definition: "cleanup", host: "cloudflare", kind: "cloudflare-cron", name: "0 3 * * *", standalone: true }),
    ])
  })

  it("lists the cron of a suffix Schedule in a Cloudflare build as standalone", async () => {
    const { plugin } = await resolvePlugin(await suffixProject(), "cloudflare_module")
    expect(await collectViteHubResourceSummaries([plugin])).toEqual([
      expect.objectContaining({ definition: "cleanup", kind: "cloudflare-cron", name: "0 3 * * *", standalone: true }),
    ])
  })
})
