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

  it("reports owner plugins in nuxt.config", async () => {
    const source = `import { hubKV } from "@vite-hub/kv/vite"\n\nexport default defineNuxtConfig({ vite: { plugins: [hubKV()] } })\n`
    const { run, config } = await migrateConfig(source, "nuxt.config.ts")
    expect(config).toBe(source)
    expect(run.result.followUps).toContainEqual(expect.objectContaining({ file: "nuxt.config.ts", message: expect.stringContaining("`vitehub({ kv })`") }))
  })
})
