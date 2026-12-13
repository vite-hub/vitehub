import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { loadNuxt } from "nuxt"
import { writeTypes } from "nuxt/kit"
import ts from "typescript"
import { resolveConfig } from "vite"
import { expect, it, onTestFinished } from "vitest"

import { vitehub } from "../src/index.ts"

it("keeps request types after Vitest resolves a Nuxt app without Database and isolates Node scripts", async () => {
  const root = await mkdtemp(join(import.meta.dirname, ".nuxt-request-"))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  const options = { console: false, database: false, env: false, host: "node" } as const
  await writeFile(join(root, "package.json"), '{"type":"module","name":"request-types"}')
  await writeFile(join(root, "nuxt.config.ts"), `export default {
    compatibilityDate: "2026-10-01",
    experimental: { nitroAutoImports: true },
    modules: ["vite-hub/nuxt"],
    telemetry: false,
    vitehub: ${JSON.stringify(options)},
  }`)
  const nuxt = await loadNuxt({ cwd: root, overrides: { dev: false, _prepare: true } })
  try {
    await writeTypes(nuxt)
  }
  finally {
    await nuxt.close()
  }
  await resolveConfig({ configFile: false, logLevel: "silent", plugins: [vitehub(options)], root }, "serve", "test")

  async function diagnostics(context: "server" | "node", source: string) {
    const file = join(root, context, "example.ts")
    await mkdir(join(root, context), { recursive: true })
    await writeFile(file, source)
    const directory = join(root, ".nuxt")
    const config = ts.readConfigFile(join(directory, `tsconfig.${context}.json`), ts.sys.readFile)
    const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, directory)
    const host = ts.createCompilerHost(options)
    const program = ts.createProgram([join(directory, `nuxt.${context}.d.ts`), file], options, host)
    return ts.formatDiagnostics(program.getSemanticDiagnostics(program.getSourceFile(file)), host)
  }

  expect(await diagnostics("server", `
    import { defineHandler } from "nuxt/server"
    import type { ViteHubContext } from "@vite-hub/runtime"
    declare function helper(event: ViteHubContext): string
    export default defineHandler(event => helper(event))
  `)).toBe("")
  expect(await diagnostics("node", `
    // @ts-expect-error Nitro auto-imports do not exist in Node scripts.
    useNitroApp()
    export {}
  `)).toBe("")
}, 120_000)
