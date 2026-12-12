import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { resolveConfig } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { vitehub } from "../src/index.ts"

const roots: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, maxRetries: 3, recursive: true })))
})

function definition(name: string) {
  return `import { defineDatabase } from "vite-hub/database"\nimport { integer, sqliteTable } from "drizzle-orm/sqlite-core"\nexport const ${name} = sqliteTable("${name}", { id: integer().primaryKey() })\nexport default defineDatabase({ schema: { ${name} } })\n`
}

const appFiles = {
  "package.json": `{ "type": "module" }\n`,
  "server/databases/default.ts": definition("appNotes"),
  "layers/extra/nuxt.config.ts": "export default {}\n",
  "layers/extra/server/databases/default.ts": definition("layerItems"),
  "layers/extra/server/schedules/daily-report.ts": `import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", run: async () => {} })\n`,
  "layers/extra/server/queues/welcome-email.ts": `import { defineQueue } from "vite-hub/queue"\nexport default defineQueue<{ email: string }>({ run: async () => {} })\n`,
}

async function createApp(files: Record<string, string>) {
  const tmp = resolve(import.meta.dirname, "../.vitest-tmp")
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, "nuxt-layers-"))
  roots.push(root)
  for (const [file, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), source)
  }
  return root
}

async function resolveAsVitest(root: string, options: Parameters<typeof vitehub>[0]) {
  const workingDirectory = vi.spyOn(process, "cwd").mockReturnValue(root)
  const plugins = [vitehub(options)]
  workingDirectory.mockRestore()
  const config = await resolveConfig({ configFile: false, logLevel: "silent", plugins, root }, "serve", "test")
  return {
    generated: (file: string) => vi.waitFor(() => readFile(join(root, ".vitehub", file), "utf8"), { timeout: 60_000 }),
    serverDirs: Reflect.get(config, VITEHUB_SERVER_DIRS),
  }
}

describe("vitehub() in a config that Nuxt does not load", () => {
  it("finds the Definitions of the Nuxt layers, and keeps them in the generated files", async () => {
    const root = await createApp({ ...appFiles, "nuxt.config.ts": "export default {}\n" })

    const app = await resolveAsVitest(root, { database: true, host: "node", queue: true, schedule: true })

    expect(app.serverDirs).toEqual([join(root, "server"), join(root, "layers/extra/server")])
    expect(await app.generated("database/schema/default.ts")).toContain("layers/extra/server/databases/default")
    expect(await app.generated("types/database.d.ts")).toContain("layers/extra/server/databases/default")
    expect(await app.generated("queue.d.ts")).toContain("layers/extra/server/queues/welcome-email")
    expect(await app.generated("schedule.d.ts")).toContain("daily-report")
  }, 120_000)

  it.each([
    [".env", `export default { extends: process.env.VITEHUB_TEST_EXTRA_LAYER === "1" ? ["./extra"] : [] }\n`],
    ["$production", `export default { $production: { extends: ["./extra"] } }\n`],
  ])("retains the layer selected by %s during Nuxt prepare", async (_source, nuxtConfig) => {
    vi.stubEnv("VITEHUB_TEST_EXTRA_LAYER", undefined)
    vi.stubEnv("VITEHUB_TEST_NUXT_CONFIG_LOADED", undefined)
    const root = await createApp({
      ".env": "VITEHUB_TEST_EXTRA_LAYER=1\n",
      "package.json": appFiles["package.json"],
      "nuxt.config.ts": `process.env.VITEHUB_TEST_NUXT_CONFIG_LOADED = "1"\n${nuxtConfig}`,
      "server/databases/default.ts": definition("appNotes"),
      "extra/nuxt.config.ts": "export default {}\n",
      "extra/server/databases/default.ts": definition("layerItems"),
    })

    const app = await resolveAsVitest(root, { database: true, host: "node" })

    expect(process.env.VITEHUB_TEST_NUXT_CONFIG_LOADED).toBeUndefined()
    expect(process.env.NODE_ENV).toBe("test")
    expect(app.serverDirs).toEqual([join(root, "server"), join(root, "extra/server")])
    expect(await app.generated("types/database.d.ts")).toContain("extra/server/databases/default")
  }, 120_000)

  it("fails when only a layer has the Definition files of a feature whose key is unset", async () => {
    const root = await createApp({ ...appFiles, "nuxt.config.ts": "export default {}\n" })

    await expect(resolveAsVitest(root, { console: false, database: true, host: "node" })).rejects.toMatchObject({
      code: "VITE_HUB_DEFINITION_ROOT_MISMATCH",
      fix: "Set `queue`, `schedule` to `true` or `false` in the ViteHub options of that config file.",
    })
  }, 120_000)

  it("leaves an app without a Nuxt config unchanged", async () => {
    const root = await createApp(appFiles)

    const app = await resolveAsVitest(root, { database: true, host: "node" })

    expect(app.serverDirs).toBeUndefined()
    expect(await app.generated("types/database.d.ts")).not.toContain("layers/extra")
  }, 120_000)
})
