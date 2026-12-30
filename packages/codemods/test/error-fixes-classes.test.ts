import { expect, it } from "vitest"

import { codemodsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { isCodemodError, runCodemod } from "../src/index.ts"
import { createApp } from "./support/temp.ts"

it("gives each codemods code a fix and its own docs page", () => {
  for (const error of [codemodsErrorDiagnostics.CODEMODS_BLOCKED({ problem: "p" }), codemodsErrorDiagnostics.CODEMODS_NUXT_UNSUPPORTED({ codemods: ["nuxthub"], nuxt: "^4.2.0", source: "" }), codemodsErrorDiagnostics.CODEMODS_UNKNOWN({ available: ["a"], name: "b" })]) {
    expect(error.fix).toMatch(/\S/)
    expect(error.docs).toBe(`https://vitehub.dev/docs/codemods/diagnostics/${error.code.toLowerCase()}`)
  }
})

it("rejects an unknown codemod with CODEMODS_UNKNOWN and the names", async () => {
  const error = await runCodemod("nope").catch((caught: unknown) => caught)
  expect(isCodemodError(error)).toBe(true)
  expect(error).toMatchObject({ code: "CODEMODS_UNKNOWN", fix: expect.stringContaining("codemod names"), message: expect.stringContaining("Unknown codemod \"nope\"") })
})

it("rejects a package.json that is not an object with CODEMODS_BLOCKED and a fix", async () => {
  const cwd = await createApp({
    "package.json": "[]",
    "nuxt.config.ts": "export default defineNuxtConfig({ modules: [\"nuxt-cron\"] })\n",
  }, { inTmp: true })
  const error = await runCodemod("nuxt-cron", { cwd, dryRun: true }).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: "CODEMODS_BLOCKED", fix: expect.stringContaining("run the codemod again") })
})
