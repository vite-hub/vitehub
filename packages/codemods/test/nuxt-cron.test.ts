import { describe, expect, it } from "vitest"

import { runCodemod } from "../src/index.ts"
import { cronPresets } from "../src/nuxt-cron/index.ts"
import { editAfter, expectFixtureSnapshot } from "./support/codemod.ts"
import { createApp as makeApp, readDependencies, readText, writeFiles } from "./support/temp.ts"

const dailyJob = 'export default defineCronHandler("daily", () => {})\n'

function createApp(config: string, jobs: Record<string, string> = { "daily.ts": dailyJob }) {
  return makeApp({
    "nuxt.config.ts": config,
    "package.json": JSON.stringify({ dependencies: { "nuxt-cron": "^1.8.0" } }),
    ...Object.fromEntries(Object.entries(jobs).map(([file, code]) => [`server/cron/${file}`, code])),
  })
}

describe.each([
  ["nuxt-cron", "every job on Node"],
  ["nuxt-cron-partial", "a six-field job that stays on a serverless host"],
])("nuxt-cron with %s", (name, label) => {
  it(`migrates ${label}`, async () => {
    await expectFixtureSnapshot("nuxt-cron", name)
  })
})

describe("nuxt-cron presets", () => {
  it("are five-field cron strings except everySecond", () => {
    for (const [name, cron] of Object.entries(cronPresets)) expect(cron.split(" ")).toHaveLength(name === "everySecond" ? 6 : 5)
  })

  it("preserves nuxt-cron 1.8.0's everyOddHour expression", () => {
    expect(cronPresets.everyOddHour).toBe("0 */2 * * *")
  })
})

describe("nuxt-cron migration safety", () => {
  it.each([
    ["cleanup.ts", "cleanup.cron.ts", "cleanup"],
    ["cleanup.js", "cleanup.ts", "cleanup"],
    ["reports/cleanup.ts", "reports/cleanup.cron.mjs", "reports/cleanup"],
  ])("keeps both colliding jobs %s and %s", async (first, second, target) => {
    const jobs = { [first]: dailyJob, [second]: dailyJob.replace("daily", "hourly"), "independent.ts": dailyJob }
    const cwd = await createApp('export default defineNuxtConfig({ modules: ["nuxt-cron"] })', jobs)
    const run = await runCodemod("nuxt-cron", { cwd })

    for (const file of [first, second]) {
      expect(await readText(cwd, `server/cron/${file}`)).toBe(jobs[file])
      expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: `server/cron/${file}`, message: expect.stringContaining("collide") }))
    }
    await expect(readText(cwd, `server/schedules/${target}.ts`)).rejects.toThrow()
    expect(await readText(cwd, "server/schedules/independent.ts")).toContain("defineSchedule")
    expect(await readText(cwd, "nuxt.config.ts")).toContain('"nuxt-cron"')
    expect(await readDependencies(cwd)).toHaveProperty("nuxt-cron")
  })

  it("changes nothing when every job collides", async () => {
    const config = 'export default defineNuxtConfig({ modules: ["nuxt-cron"] })'
    const cwd = await createApp(config, { "cleanup.ts": dailyJob, "cleanup.cron.ts": dailyJob })
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow("collide")
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    for (const file of ["cleanup.ts", "cleanup.cron.ts"]) expect(await readText(cwd, `server/cron/${file}`)).toBe(dailyJob)
  })

  it.each(["daily.js", "daily.mjs", "daily.cjs", "daily.cts", "daily.mts", "daily.tsx", "daily.jsx", "daily/index.ts"])("preserves an existing Schedule named daily in %s", async (file) => {
    const cwd = await createApp('export default defineNuxtConfig({ modules: ["nuxt-cron"] })', { "daily.ts": dailyJob, "independent.ts": dailyJob })
    const schedule = 'export default defineSchedule({ cron: "0 * * * *", run: () => {} })\n'
    await writeFiles(cwd, { [`server/schedules/${file}`]: schedule })

    const run = await runCodemod("nuxt-cron", { cwd })
    expect(await readText(cwd, `server/schedules/${file}`)).toBe(schedule)
    expect(await readText(cwd, "server/cron/daily.ts")).toBe(dailyJob)
    await expect(readText(cwd, "server/schedules/daily.ts")).rejects.toThrow()
    expect(await readText(cwd, "server/schedules/independent.ts")).toContain("defineSchedule")
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: "server/cron/daily.ts", message: expect.stringContaining("already exists") }))
    expect(await readDependencies(cwd)).toHaveProperty("nuxt-cron")
  })

  it("keeps planned Schedules with the same normalized name", async () => {
    const config = 'export default defineNuxtConfig({ modules: ["nuxt-cron"] })'
    const cwd = await createApp(config, { "daily.ts": dailyJob, "daily/index.ts": dailyJob })
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow("collide")
    for (const file of ["daily.ts", "daily/index.ts"]) expect(await readText(cwd, `server/cron/${file}`)).toBe(dailyJob)
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
  })

  it.each([
    'modules: [["vite-hub/nuxt", options], "nuxt-cron"]',
    'modules: [[vitehub, options], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", options] as const, "nuxt-cron"]',
    'modules: [[vitehub as NuxtModule, options], "nuxt-cron"] as const',
    'modules: [["vite-hub/nuxt", getOptions()], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { ...options }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { host: "node", ...options }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { [optionName]: false }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { get schedule() { return false } }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { host: "node", host: "cloudflare" }], "nuxt-cron"]',
    'modules: ["nuxt-cron"], vitehub: { ...options }',
    'modules: ["nuxt-cron"], cron: getCronOptions()',
    'modules: [["nuxt-cron", getCronOptions()]]',
    'modules: ["nuxt-cron"], cron: { ...cronOptions }',
    'modules: [["nuxt-cron", { ...cronOptions }]]',
    'modules: ["nuxt-cron"], cron: { [optionName]: "America/New_York" }',
    'modules: ["nuxt-cron"], cron: { jobsDir: getJobsDir() }',
    'modules: ["nuxt-cron"], ...configOptions',
  ])("changes nothing when configuration options cannot be read: %s", async (options) => {
    const config = `import vitehub from "vite-hub/nuxt"\nconst options = { schedule: false }\nexport default defineNuxtConfig({ ${options} })`
    const cwd = await createApp(config)
    const manifest = await readText(cwd, "package.json")
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow(/literal/)
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    expect(await readText(cwd, "package.json")).toBe(manifest)
    expect(await readText(cwd, "server/cron/daily.ts")).toBe(dailyJob)
    await expect(readText(cwd, "server/schedules/daily.ts")).rejects.toThrow()
  })

  it.each([
    "jobOptions",
    "getJobOptions()",
    "{ ...jobOptions }",
    '{ timeZone: "UTC", ...jobOptions }',
    '{ [optionName]: "America/New_York" }',
    '{ timeZone: "UTC", timeZone: "America/New_York" }',
  ])("keeps a job whose complete options cannot be read: %s", async (options) => {
    const config = 'export default defineNuxtConfig({ modules: ["nuxt-cron"] })'
    const opaqueJob = `export default defineCronHandler("daily", () => {}, ${options})\n`
    const cwd = await createApp(config, { "opaque.ts": opaqueJob, "daily.ts": dailyJob })
    const run = await runCodemod("nuxt-cron", { cwd })
    expect(await readText(cwd, "server/cron/opaque.ts")).toBe(opaqueJob)
    await expect(readText(cwd, "server/schedules/opaque.ts")).rejects.toThrow()
    expect(await readText(cwd, "server/schedules/daily.ts")).toContain("defineSchedule")
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: "server/cron/opaque.ts", message: expect.stringContaining("options") }))
    expect(await readDependencies(cwd)).toHaveProperty("nuxt-cron")
  })

  it.each(["cloudflare", "netlify", "vercel", "node"])("uses the inline %s host before the root host", async (host) => {
    const config = `export default defineNuxtConfig({ modules: [["vite-hub/nuxt", { host: "${host}" }], "nuxt-cron"], vitehub: { host: "${host === "node" ? "cloudflare" : "node"}" } })`
    const cwd = await createApp(config, { "daily.ts": 'export default defineCronHandler("daily", () => {}, { timeZone: "America/New_York" })' })
    const run = await runCodemod("nuxt-cron", { cwd, dryRun: true })
    const output = editAfter(run, "nuxt.config.ts")
    const job = editAfter(run, "server/schedules/daily.ts")
    expect(output).toContain(host === "node" ? 'schedule: { runtime: { driver: "process" } }' : "schedule: true")
    if (host === "node") {
      expect(output).toContain("kv: true")
      expect(job).toContain('timeZone: "America/New_York"')
    }
    else {
      expect(job).not.toContain("timeZone:")
      expect(run.result.followUps).toContainEqual(expect.objectContaining({ message: expect.stringContaining("cron now runs in UTC") }))
    }
  })

  it("reads the inline host on an imported ViteHub module", async () => {
    const cwd = await createApp('import vitehub from "vite-hub/nuxt"\nexport default defineNuxtConfig({ modules: [[vitehub, { host: "cloudflare" }], "nuxt-cron"] })')
    const run = await runCodemod("nuxt-cron", { cwd, dryRun: true })
    expect(editAfter(run, "nuxt.config.ts")).toContain("schedule: true")
  })

  it.each([
    'modules: [["vite-hub/nuxt", { schedule: false }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { schedule: true }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { host: "cloudflare", schedule: false }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { schedule: { runtime: { driver: "process" } } }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { schedule: getSchedule() }], "nuxt-cron"]',
    'modules: [[vitehub, { schedule: false }], "nuxt-cron"]',
    'modules: ["nuxt-cron"], vitehub: { schedule: false }',
  ])("preserves existing Schedule options without moving jobs: %s", async (options) => {
    const config = `import vitehub from "vite-hub/nuxt"\nexport default defineNuxtConfig({ ${options} })`
    const cwd = await createApp(config)
    const manifest = await readText(cwd, "package.json")
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow(/schedule/i)
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    expect(await readText(cwd, "package.json")).toBe(manifest)
    expect(await readText(cwd, "server/cron/daily.ts")).toBe(dailyJob)
    await expect(readText(cwd, "server/schedules/daily.ts")).rejects.toThrow()
  })

  it.each(["node", "cloudflare"])("keeps computed per-job time zones on %s", async (host) => {
    const config = `export default defineNuxtConfig({ modules: ["nuxt-cron"], cron: { timeZone: "America/New_York" }, vitehub: { host: "${host}" } })`
    const computedJob = 'export default defineCronHandler("daily", () => {}, { timeZone: getZone() })\n'
    const cwd = await createApp(config, { "computed.ts": computedJob, "daily.ts": dailyJob })
    const run = await runCodemod("nuxt-cron", { cwd })
    expect(await readText(cwd, "server/cron/computed.ts")).toBe(computedJob)
    await expect(readText(cwd, "server/schedules/computed.ts")).rejects.toThrow()
    expect(await readText(cwd, "server/schedules/daily.ts")).toContain("defineSchedule")
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: "server/cron/computed.ts", message: expect.stringContaining("timeZone") }))
    expect(await readText(cwd, "nuxt.config.ts")).toContain('"nuxt-cron"')
    expect(await readDependencies(cwd)).toHaveProperty("nuxt-cron")
  })

  it.each([
    'modules: ["nuxt-cron"], cron: { timeZone: getZone() }',
    'modules: [["nuxt-cron", { timeZone: getZone() }]], cron: { timeZone: "America/New_York" }',
  ])("keeps computed module time zones unless a job overrides them: %s", async (options) => {
    const config = `export default defineNuxtConfig({ ${options} })`
    const explicitJob = 'export default defineCronHandler("daily", () => {}, { timeZone: "Europe/Madrid" })\n'
    const cwd = await createApp(config, { "computed.ts": dailyJob, "explicit.ts": explicitJob })
    const run = await runCodemod("nuxt-cron", { cwd })
    expect(await readText(cwd, "server/cron/computed.ts")).toBe(dailyJob)
    expect(await readText(cwd, "server/schedules/explicit.ts")).toContain('timeZone: "Europe/Madrid"')
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: "server/cron/computed.ts", message: expect.stringContaining("timeZone") }))
    expect(await readDependencies(cwd)).toHaveProperty("nuxt-cron")
  })

  it.each([
    'modules: [["vite-hub/nuxt", { host: getHost() }], "nuxt-cron"], vitehub: { host: "node" }',
    'modules: ["nuxt-cron"], vitehub: { host: getHost() }',
  ])("stops for a computed effective host: %s", async (options) => {
    const cwd = await createApp(`export default defineNuxtConfig({ ${options} })`)
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow("host")
    expect(await readText(cwd, "server/cron/daily.ts")).toBe(dailyJob)
  })

  it.each([
    'modules: ["nuxt-cron"], vitehub: { host: "deno" }',
    'modules: [["vite-hub/nuxt", { host: "deno" }], "nuxt-cron"]',
    'modules: ["nuxt-cron"], nitro: { preset: "deno-deploy" }',
  ])("keeps Deno jobs unchanged: %s", async (options) => {
    const config = `export default defineNuxtConfig({ ${options} })`
    const cwd = await createApp(config)
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow("deno")
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    expect(await readText(cwd, "server/cron/daily.ts")).toBe(dailyJob)
  })

  it.each([
    'modules: ["nuxt-cron"], vitehub: { host: "node", kv: false }',
    'modules: [["vite-hub/nuxt", { host: "node", kv: false }], "nuxt-cron"]',
    'modules: [["vite-hub/nuxt", { kv: false }], "nuxt-cron"], vitehub: { host: "node", kv: true }',
  ])("stops when Node explicitly disables KV: %s", async (options) => {
    const config = `export default defineNuxtConfig({ ${options} })`
    const cwd = await createApp(config)
    await expect(runCodemod("nuxt-cron", { cwd })).rejects.toThrow("KV")
    expect(await readText(cwd, "nuxt.config.ts")).toBe(config)
    expect(await readText(cwd, "server/cron/daily.ts")).toBe(dailyJob)
  })

  it.each([
    ["daily.ts", "../utils/format", false],
    ["reports/daily.ts", "../format", true],
    ["reports/daily.ts", "../../utils/format", false],
    ["reports/daily.ts", "./format", true],
  ])("checks the resolved relative import in %s: %s", async (file, specifier, changed) => {
    const cwd = await createApp('export default defineNuxtConfig({ modules: ["nuxt-cron"] })', { [file]: `import { format } from "${specifier}"\nexport default defineCronHandler("daily", () => format())` })
    const run = await runCodemod("nuxt-cron", { cwd, dryRun: true })
    const imports = run.result.followUps.filter(entry => entry.message.includes("relative import"))
    expect(imports).toHaveLength(changed ? 1 : 0)
  })
})
