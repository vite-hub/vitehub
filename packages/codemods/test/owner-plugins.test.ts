import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll, describe, expect, it } from "vitest"

import { formatReport, runCodemod } from "../src/index.ts"
import { withVersionPlaceholder } from "./fixture-version.ts"

const fixtures = fileURLToPath(new URL("./fixtures/owner-plugins/", import.meta.url))
const scratch = fileURLToPath(new URL("../.tmp/owner-plugins-test/", import.meta.url))

afterAll(() => rm(scratch, { recursive: true, force: true }))

async function migrateConfig(config: string, file = "vite.config.ts") {
  await mkdir(scratch, { recursive: true })
  const cwd = await mkdtemp(join(scratch, "app-"))
  await writeFile(join(cwd, file), config)
  await writeFile(join(cwd, "package.json"), JSON.stringify({ dependencies: { "vite-hub": "^0.0.1" } }))
  const run = await runCodemod("owner-plugins", { cwd })
  return { run, config: await readFile(join(cwd, file), "utf8") }
}

describe("owner-plugins", () => {
  it("moves owner plugins into vitehub() and reports the ones it cannot move", async () => {
    const input = join(fixtures, "input")
    const run = await runCodemod("owner-plugins", { cwd: input, dryRun: true })
    for (const edit of run.result.edits) {
      if (edit.before !== undefined) expect(edit.before).toBe(await readFile(join(input, edit.path), "utf8"))
      if (edit.after !== null) await expect(withVersionPlaceholder(edit.after)).toMatchFileSnapshot(join(fixtures, "output", edit.path))
    }
    await expect(formatReport(run)).toMatchFileSnapshot(join(fixtures, "output", "report.txt"))
  })

  it("moves hubSandboxTask() into sandbox.tasks", async () => {
    const { config } = await migrateConfig([
      `import { hubSandboxTask } from "@vite-hub/sandbox/task/vite"`,
      ``,
      `export default { plugins: [hubSandboxTask({ driver: "vercel" })] }`,
      ``,
    ].join("\n"))
    expect(config).toBe(`import { vitehub } from "vite-hub"\n\nexport default { plugins: [vitehub({ sandbox: { tasks: { driver: "vercel" } } })] }\n`)
  })

  it("enables sandbox.tasks for hubSandboxTask() without options", async () => {
    const { config } = await migrateConfig([
      `import { hubSandboxTask } from "@vite-hub/sandbox/task/vite"`,
      ``,
      `export default { plugins: [hubSandboxTask()] }`,
      ``,
    ].join("\n"))
    expect(config).toContain("vitehub({ sandbox: { tasks: true } })")
  })

  it("leaves hubSandboxTask() when vitehub() already sets sandbox", async () => {
    const { config } = await migrateConfig([
      `import { hubSandboxTask } from "@vite-hub/sandbox/task/vite"`,
      `import { vitehub } from "vite-hub"`,
      ``,
      `export default { plugins: [vitehub({ sandbox: { driver: "container" } }), hubSandboxTask()] }`,
      ``,
    ].join("\n"))
    expect(config).toContain(`sandbox: { driver: "container" }`)
    expect(config).toContain("hubSandboxTask()")
  })

  it("adds options to an existing vitehub() call", async () => {
    const { config } = await migrateConfig([
      `import { hubDatabase } from "@vite-hub/database/vite"`,
      `import { hubI18n } from "@vite-hub/i18n/vite"`,
      `import { vitehub } from "vite-hub"`,
      ``,
      `export default { plugins: [vitehub({ kv: true }), hubDatabase(), hubI18n()] }`,
      ``,
    ].join("\n"))
    expect(config).toBe(`import { vitehub } from "vite-hub"\n\nexport default { plugins: [vitehub({ kv: true, database: true, i18n: {} })] }\n`)
  })

  it("removes adjacent plugins and the imports after the last kept import", async () => {
    const { config } = await migrateConfig([
      `import { defineConfig } from "vite"`,
      `import { blobStorage, hubBlob } from "@vite-hub/blob/vite"`,
      `import { hubContent } from "@vite-hub/content/vite"`,
      `import { hubKV } from "@vite-hub/kv/vite"`,
      ``,
      `export default defineConfig({ plugins: [blobStorage(), hubKV(), hubBlob(), hubContent()] })`,
      ``,
    ].join("\n"))
    expect(config).toBe([
      `import { defineConfig } from "vite"`,
      `import { blobStorage } from "@vite-hub/blob/vite"`,
      `import { vitehub } from "vite-hub"`,
      ``,
      `export default defineConfig({ plugins: [blobStorage(), vitehub({ kv: true, blob: true })] })`,
      ``,
    ].join("\n"))
  })

  it("leaves a plugin when vitehub() already sets its key", async () => {
    const source = `import { hubKV } from "@vite-hub/kv/vite"\nimport { vitehub } from "vite-hub"\n\nexport default { plugins: [vitehub({ kv: true }), hubKV()] }\n`
    const { run, config } = await migrateConfig(source)
    expect(config).toBe(source)
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ line: 4, message: expect.stringContaining("already sets `kv`") }))
  })

  it("removes a whole wrapped item and keeps a grouped argument", async () => {
    const { config } = await migrateConfig([
      `import { hubKV } from "@vite-hub/kv/vite"`,
      `import { vitehub } from "vite-hub"`,
      `export default { plugins: [vitehub(), (hubKV((0, { driver: "redis" })) as unknown)] }`,
    ].join("\n"))
    expect(config).toBe(`import { vitehub } from "vite-hub"\nexport default { plugins: [vitehub({ kv: (0, { driver: "redis" }) })] }`)
  })

  it("does not introduce a second vitehub() when the existing result is indirect", async () => {
    const source = [
      `import { hubKV } from "@vite-hub/kv/vite"`,
      `import { vitehub as framework } from "vite-hub"`,
      `const hostPlugins = framework({ host: "cloudflare" })`,
      `export default { plugins: [hostPlugins, hubKV()] }`,
    ].join("\n")
    const { config, run } = await migrateConfig(source)
    expect(config).toBe(source)
    expect(run.result.followUps[0]?.message).toContain("existing `vitehub()` configuration")
  })

  it("uses a fresh binding when vitehub is already a local name", async () => {
    const { config } = await migrateConfig([
      `import { hubKV } from "@vite-hub/kv/vite"`,
      `const vitehub = { driver: "redis" }`,
      `export default { plugins: [hubKV(vitehub)] }`,
    ].join("\n"))
    expect(config).toContain(`import { vitehub as vitehub2 } from "vite-hub"`)
    expect(config).toContain(`plugins: [vitehub2({ kv: vitehub })]`)
  })

  it.each([
    `...[kvPlugin({ driver: "redis" })]`,
    `kvPlugin({ driver: "redis" })`,
    `makeKV()`,
  ])("retains imports used by surviving references: %s", async (item) => {
    const { config } = await migrateConfig([
      `import { hubKV as kvPlugin } from "@vite-hub/kv/vite"`,
      ...(item === "makeKV()" ? [`const makeKV = kvPlugin`] : []),
      `export default { plugins: [kvPlugin(), ${item}] }`,
    ].join("\n"))
    expect(config).toContain(`import { hubKV as kvPlugin } from "@vite-hub/kv/vite"`)
    expect(config).toContain(`plugins: [vitehub({ kv: true }), ${item}]`)
  })

  it("preserves a static Cloudflare Nitro preset", async () => {
    const { config } = await migrateConfig([
      `import { hubQueue } from "@vite-hub/queue/vite"`,
      `export default { nitro: { preset: "cloudflare-module" }, plugins: [hubQueue()] }`,
    ].join("\n"))
    expect(config).toContain(`nitro: { preset: "cloudflare-module" }, plugins: [vitehub({ host: "cloudflare", queue: true })]`)
  })

  it.each([
    ["hubQueue", "queue", "", `nitro: { preset: process.env.NITRO_PRESET }, `, "cannot preserve the Nitro preset"],
    ["hubQueue", "queue", `{ driver: "vercel" }`, `nitro: { preset: "netlify" }, `, "supports only the netlify Queue driver on Netlify"],
    ["hubRateLimit", "rate-limit", `{ namespace: "existing" }`, `nitro: { preset: "cloudflare-module" }, `, "sets the Rate Limit namespace"],
    ["hubForms", "forms", "", "", "can require Database"],
  ])("leaves %s intact when the migration could change behavior", async (name, pkg, args, settings, reason) => {
    const source = `import { ${name} } from "@vite-hub/${pkg}/vite"\nexport default { ${settings}plugins: [${name}(${args})] }\n`
    const { config, run } = await migrateConfig(source)
    expect(config).toBe(source)
    expect(run.result.followUps[0]?.message).toContain(reason)
  })

  it("reports owner plugins in nuxt.config", async () => {
    const source = `import { hubKV } from "@vite-hub/kv/vite"\n\nexport default defineNuxtConfig({ vite: { plugins: [hubKV()] } })\n`
    const { run, config } = await migrateConfig(source, "nuxt.config.ts")
    expect(config).toBe(source)
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: "nuxt.config.ts", message: expect.stringContaining("`vitehub({ kv })`") }))
  })
})
