import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { parseProgram } from "@vite-hub/internal/ast"
import { afterAll, describe, expect, it } from "vitest"

import { detectCodemods, runCodemod, upgradeCodemods } from "../src/index.ts"

const scratch = fileURLToPath(new URL("../.tmp/env-mode-test/", import.meta.url))

afterAll(() => rm(scratch, { recursive: true, force: true }))

async function project(files: Record<string, string>): Promise<string> {
  await mkdir(scratch, { recursive: true })
  const cwd = await mkdtemp(join(scratch, "app-"))
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true })
    await writeFile(join(cwd, path), contents)
  }
  return cwd
}

describe("env-mode", () => {
  it("removes mode from env() declarations and is not detected after it", async () => {
    expect(upgradeCodemods.map(codemod => codemod.name)).toContain("env-mode")
    const cwd = await project({
      "nuxt.config.ts": [
        "import { env as declare } from 'vite-hub/env'",
        "export default defineNuxtConfig({",
        "  vitehub: {",
        "    env: {",
        "      public: {",
        "        appName: declare({ default: 'Acme', mode: 'build' }),",
        "        port: declare.number({ mode: 'build', default: 3000 }),",
        "        settings: declare.json(Settings, { mode: 'build' }),",
        "        label: declare({",
        "          default: 'label',",
        "          mode: 'build',",
        "        }),",
        "      },",
        "      server: {",
        "        token: declare({ mode: 'runtime' }),",
        "        labeller: { mode: declare.enum(['draft', 'send'], { mode: 'runtime' }) },",
        "      },",
        "    },",
        "  },",
        "})",
        "",
      ].join("\n"),
      "vite.config.ts": "import { mode } from './mode'\nexport default { mode }\n",
    })
    expect((await detectCodemods(cwd)).map(entry => entry.codemod.name)).toContain("env-mode")
    const run = await runCodemod("env-mode", { cwd, dryRun: false })
    expect(run.result.followUps).toEqual([])
    expect(run.result.edits.map(edit => edit.path)).toEqual(["nuxt.config.ts"])
    expect(await readFile(join(cwd, "nuxt.config.ts"), "utf8")).toBe([
      "import { env as declare } from 'vite-hub/env'",
      "export default defineNuxtConfig({",
      "  vitehub: {",
      "    env: {",
      "      public: {",
      "        appName: declare({ default: 'Acme' }),",
      "        port: declare.number({ default: 3000 }),",
      "        settings: declare.json(Settings),",
      "        label: declare({",
      "          default: 'label',",
      "        }),",
      "      },",
      "      server: {",
      "        token: declare(),",
      "        labeller: { mode: declare.enum(['draft', 'send']) },",
      "      },",
      "    },",
      "  },",
      "})",
      "",
    ].join("\n"))
    expect((await detectCodemods(cwd)).map(entry => entry.codemod.name)).not.toContain("env-mode")
  })

  it.each([
    ["env({ mode: 'build' },)", "env({},)"],
    ["env(({ mode: 'build' }))", "env(({}))"],
    ["env.enum((['light', 'dark']), { mode: 'build' })", "env.enum((['light', 'dark']), {})"],
    ["env.enum(['light'], ({ mode: 'build' }))", "env.enum(['light'], ({}))"],
    ["env({ mode: 'build', /* default */ default: 'light' })", "env({  /* default */ default: 'light' })"],
    ["env({ /* timing */ mode: 'build', })", "env({ /* timing */  })"],
    ["env({ mode: 'build' // keep, including the comma\n})", "env({  // keep, including the comma\n})"],
  ])("preserves valid syntax in %s", async (input, expected) => {
    const imports = "import { env } from 'vite-hub/env'\n"
    const cwd = await project({ "env.ts": `${imports}${input}\n` })
    const run = await runCodemod("env-mode", { cwd, dryRun: true })
    const after = run.result.edits[0]?.after ?? ""
    expect(() => parseProgram(after)).not.toThrow()
    expect(after).toBe(`${imports}${expected}\n`)
  })

  it("matches static namespace and computed calls without changing shadowed bindings", async () => {
    const source = [
      "import * as Env from 'vite-hub/env'",
      "import { env } from '@vite-hub/env'",
      "Env.env({ mode: 'build' })",
      "Env['env']['number']({ mode: 'build' })",
      "env['number']({ mode: 'runtime' })",
      "function local(Env: Other) { return Env.env({ mode: 'build' }) }",
    ]
    const cwd = await project({ "env.ts": source.join("\n") })
    const run = await runCodemod("env-mode", { cwd, dryRun: true })
    expect(run.result.edits[0]?.after).toBe([
      ...source.slice(0, 2),
      "Env.env()",
      "Env['env']['number']()",
      "env['number']()",
      source[5],
    ].join("\n"))
  })

  it("reports a mode that is not a literal and leaves other env() calls alone", async () => {
    const source = [
      "import { env } from '@vite-hub/env/vite'",
      "import { env as other } from './env'",
      "const mode = process.env.CI ? 'build' : 'runtime'",
      "export const declarations = { a: env({ mode }), b: other({ mode: 'build' }) }",
      "",
    ].join("\n")
    const cwd = await project({ "env.config.ts": source })
    const run = await runCodemod("env-mode", { cwd, dryRun: false })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps).toEqual([expect.objectContaining({ file: "env.config.ts", line: 4, message: expect.stringContaining("Remove `mode`") })])
    expect(await readFile(join(cwd, "env.config.ts"), "utf8")).toBe(source)
  })
})
