import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hubDatabase } from "@vite-hub/database/vite"
import { VITEHUB_NITRO_CONFIG_CONTEXT } from "@vite-hub/internal/build/vite"
import { hubSchedule } from "@vite-hub/schedule/vite"
import { expect, it } from "vitest"

it.each(["file", "package", "discovery"])("registers the Events recovery cron for a %s listener before Nitro starts", async (kind) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-events-cron-"))
  try {
    if (kind === "file") {
      await mkdir(join(root, "server/events"), { recursive: true })
      await writeFile(join(root, "server/events/notify.ts"), "export default on('forms.submit', () => {})")
    }
    const schedule = hubSchedule()
    const plugins = [hubDatabase({ driver: "cloudflare" }), schedule, { name: "test-consumer", vitehub: { events: kind === "package", discoverEvents: async () => kind === "discovery" } }]
    const config = {
      [VITEHUB_NITRO_CONFIG_CONTEXT]: true,
      root,
      plugins,
      nitro: { preset: "cloudflare-module", cloudflare: { wrangler: {} } },
    }
    if (typeof schedule.config !== "function") throw new Error("Missing Schedule config hook")
    await Reflect.apply(schedule.config, schedule, [config, { command: "build", mode: "production" }])
    expect(config.nitro).toMatchObject({ cloudflare: { wrangler: { triggers: { crons: ["*/5 * * * *"] } } } })
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
