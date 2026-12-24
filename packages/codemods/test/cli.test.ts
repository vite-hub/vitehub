import { execFile } from "node:child_process"
import { EventEmitter, once } from "node:events"
import { join } from "node:path"
import { promisify } from "node:util"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import { codemods } from "../src/index.ts"
import { cli } from "./support/codemod.ts"
import { copyFixture, createApp, fixturesDir, packageRoot, readText } from "./support/temp.ts"

const execute = promisify(execFile)
const app = (_name: string, files: Record<string, string>) => createApp(files)

describe("codemods CLI", () => {
  it("keeps defineNuxtConfig available across overlapping dry runs", async () => {
    const gates = [new EventEmitter(), new EventEmitter()]
    const previous = Object.getOwnPropertyDescriptor(globalThis, "defineNuxtConfig")
    vi.stubGlobal("waitForCodemodConfig", (index: number) => {
      const gate = gates[index]!
      gate.emit("entered")
      return once(gate, "release")
    })
    const runs: ReturnType<typeof cli>[] = []
    onTestFinished(async () => {
      for (const gate of gates) gate.emit("release")
      await Promise.allSettled(runs)
      vi.unstubAllGlobals()
      if (previous) Object.defineProperty(globalThis, "defineNuxtConfig", previous)
      else Reflect.deleteProperty(globalThis, "defineNuxtConfig")
    })
    for (const [index, gate] of gates.entries()) {
      const directory = await app(`concurrent-config-${index}`, {
        "nuxt.config.mjs": `await globalThis.waitForCodemodConfig(${index}); const file = '.env.example'; export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { envSchema: file } })`,
        "package.json": '{"dependencies":{"nuxt-safe-runtime-config":"^0.3.2"}}',
        ".env.example": "NUXT_NAME=demo\n",
      })
      const entered = once(gate, "entered")
      const run = cli(["nuxt-safe-runtime-config", directory, "--dry-run"])
      runs.push(run)
      await Promise.race([entered, run.then(result => { throw new Error(result.stderr) })])
    }
    for (const [index, run] of runs.entries()) {
      gates[index]!.emit("release")
      expect(await run).toMatchObject({ code: 0 })
    }
    expect(Object.getOwnPropertyDescriptor(globalThis, "defineNuxtConfig")).toEqual(previous)
  })

  it("shares a helper already held by Nuxt Kit", async () => {
    const helper = Object.assign(vi.fn((config: unknown) => config), { count: 1 })
    vi.stubGlobal("defineNuxtConfig", helper)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const directory = await app("config-with-kit", {
      "nuxt.config.mjs": "const file = '.env.example'; export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { envSchema: file } })",
      "package.json": '{"dependencies":{"nuxt-safe-runtime-config":"^0.3.2"}}',
      ".env.example": "NUXT_NAME=demo\n",
    })
    expect(await cli(["nuxt-safe-runtime-config", directory, "--dry-run"])).toMatchObject({ code: 0 })
    expect(helper).toHaveBeenCalled()
    expect(helper.count).toBe(1)
    expect(Reflect.get(globalThis, "defineNuxtConfig")).toBe(helper)
  })

  it("lists every codemod with one line for --help", async () => {
    const result = await cli(["--help"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("Usage: npx @vite-hub/codemods [dir] [--dry-run] [--nuxt-nightly]\n       npx @vite-hub/codemods <codemod> [dir] [--dry-run] [--nuxt-nightly]")
    expect(result.stdout).toContain("  --nuxt-nightly  Set nuxt to npm:nuxt-nightly@5x in package.json")
    for (const codemod of codemods) expect(result.stdout).toContain(`  ${codemod.name.padEnd(Math.max(...codemods.map(entry => entry.name.length)))}  ${codemod.description}\n`)
  })

  it("treats an argument that is not a codemod name as the app directory", async () => {
    expect(await cli(["nope"])).toMatchObject({ code: 1, stderr: expect.stringContaining("Cannot find the directory") })
    expect(await cli(["nuxt-safe-runtime-config", "--force"])).toMatchObject({ code: 1, stderr: expect.stringContaining("Unknown option --force.") })
  })

  it("reports unknown codemod names when given two positional arguments", async () => {
    const directory = await app("unknown-codemod", { "package.json": "{}\n" })
    const result = await cli(["nuxthb", directory])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("nuxthb")
    expect(result.stderr).not.toContain("Too many arguments")
  })

  it("supports --version and -v", async () => {
    for (const flag of ["--version", "-v"]) {
      const result = await cli([flag])
      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
      expect(result.stderr).toBe("")
    }
  })

  it("accepts a directory path after --", async () => {
    const directory = await app("dash-dir", { "package.json": "{}\n" })
    const result = await cli(["--dry-run", "--", directory])
    expect(result.code).toBe(0)
    expect(result.stderr).toBe("")
  })

  it("reports a clear error when given a file path instead of a directory", async () => {
    const directory = await app("file-target", { "package.json": "{}\n" })
    const file = join(directory, "package.json")
    expect(await cli([file])).toMatchObject({ code: 1, stderr: expect.stringContaining("not a directory") })
    expect(await cli(["nuxt-safe-runtime-config", file])).toMatchObject({ code: 1, stderr: expect.stringContaining("not a directory") })
  })

  it("writes nothing in a dry run and prints the diff and the report", async () => {
    const input = join(fixturesDir, "env-schema/input")
    const before = await readText(input, "nuxt.config.ts")
    const result = await cli(["nuxt-safe-runtime-config", input, "--dry-run"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("--- a/nuxt.config.ts\n+++ b/nuxt.config.ts")
    expect(result.stdout).toContain("Dry run: no files were written.")
    expect(await readText(input, "nuxt.config.ts")).toBe(before)
  })

  it("writes the planned files", async () => {
    const directory = await copyFixture("env-schema")
    const result = await cli(["nuxt-safe-runtime-config", directory])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("Files changed (5):")
    expect(await readText(directory, "nuxt.config.ts")).toBe(await readText(fixturesDir, "env-schema/output/nuxt.config.ts"))
    expect(await readText(directory, "server/api/limits.get.ts")).toBe(await readText(fixturesDir, "env-schema/output/server/api/limits.get.ts"))
  })

  it("removes a module that has no schema", async () => {
    const directory = await app("no-schema", {
      "nuxt.config.ts": "export default defineNuxtConfig({\n  modules: ['@nuxt/ui', 'nuxt-safe-runtime-config'],\n  safeRuntimeConfig: {\n    // $schema: v.object({}),\n  },\n})\n",
      "package.json": `${JSON.stringify({ dependencies: { "nuxt-safe-runtime-config": "^0.3.2", "nuxt": "^5.0.0" } }, null, 2)}\n`,
    })
    const result = await cli(["nuxt-safe-runtime-config", directory])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("removed nuxt-safe-runtime-config: it had no envSchema and no $schema")
    expect(await readText(directory, "nuxt.config.ts")).toBe("export default defineNuxtConfig({\n  modules: ['@nuxt/ui'],\n})\n")
    expect(JSON.parse(await readText(directory, "package.json"))).toEqual({ dependencies: { nuxt: "^5.0.0" } })
  })

  it("runs as the package binary", async () => {
    const { stdout } = await execute(process.execPath, [join(packageRoot, "dist/cli.js"), "--help"])
    expect(stdout).toContain("Usage: npx @vite-hub/codemods")
    expect(stdout).toContain("nuxt-safe-runtime-config")
    const manifest: unknown = JSON.parse(await readText(packageRoot, "package.json"))
    expect(manifest).toMatchObject({ bin: { "vitehub-codemods": "./dist/cli.js" } })
  })
})

describe("nuxt-safe-runtime-config errors", () => {
  it.each(["tsx", "jsx", "cts", "cjs"])("keeps a schema-free module used by a .%s file", async (extension) => {
    const files = {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'] })\n",
      "package.json": '{"dependencies":{"nuxt-safe-runtime-config":"^0.3.2"}}\n',
      [`plugin.${extension}`]: "export const config = useSafeRuntimeConfig()\n",
    }
    const directory = await app(`no-schema-${extension}`, files)
    const result = await cli(["nuxt-safe-runtime-config", directory])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`plugin.${extension}:1 calls useSafeRuntimeConfig()`)
    for (const [file, content] of Object.entries(files)) expect(await readText(directory, file)).toBe(content)
  })

  it.each([
    "modules: activeModules",
    "modules: buildModules()",
    "modules: enabled ? activeModules : []",
    "...base",
  ])("keeps a schema-free module in a dynamic list (%s)", async (modules) => {
    const files = {
      "nuxt.config.ts": `const activeModules = ['nuxt-safe-runtime-config']\nconst buildModules = () => activeModules\nconst enabled = true\nconst base = { modules: activeModules }\nexport default defineNuxtConfig({ ${modules}, safeRuntimeConfig: {} })\n`,
      "package.json": '{"dependencies":{"nuxt-safe-runtime-config":"^0.3.2"}}\n',
    }
    const directory = await app(`no-schema-dynamic-${modules}`, files)
    const result = await cli([directory])
    expect(result.code).toBe(1)
    expect(result.stdout).toContain("modules")
    expect(result.stdout).toContain("array literal")
    expect(result.stdout).toContain("Files changed (0):\n  none")
    for (const [file, content] of Object.entries(files)) expect(await readText(directory, file)).toBe(content)
  })

  it.each([
    ["no nuxt.config", {}, "Cannot find nuxt.config in"],
    ["a nuxt.config that does not parse", { "nuxt.config.ts": "export default defineNuxtConfig({" }, "Cannot parse nuxt.config.ts"],
    ["a config that is not an object literal", { "nuxt.config.ts": "export default createConfig()" }, "must export an object literal"],
    ["no module", { "nuxt.config.ts": "export default defineNuxtConfig({ modules: [] })" }, "does not use nuxt-safe-runtime-config"],
    ["no schema and a useSafeRuntimeConfig() call", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'] })",
      "plugin.ts": "export default () => useSafeRuntimeConfig()",
    }, "has no envSchema and no $schema, but plugin.ts:1 calls useSafeRuntimeConfig()"],
    ["both schema sources", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { envSchema: '.env.example', $schema: './schema' } })",
    }, "sets both envSchema and $schema"],
    ["a missing envSchema file", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { envSchema: '.env.example' } })",
    }, "Cannot find the envSchema file .env.example"],
    ["a non-standard schema", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-safe-runtime-config'], safeRuntimeConfig: { $schema: { type: 'object' } } })",
    }, "The $schema is not a Standard Schema"],
  ])("exits with 1 for %s", async (name, files, message) => {
    const directory = await app(name.replaceAll(" ", "-"), files)
    const result = await cli(["nuxt-safe-runtime-config", directory])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(message)
  })
})
