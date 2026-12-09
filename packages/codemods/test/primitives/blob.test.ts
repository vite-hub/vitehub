import { describe, expect, it } from "vitest"

import { planPrimitives, planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

describe("primitives: blob", () => {
  it("renames the Blob error codes and lists the codes that split", () => {
    const code = [
      "export function status(error: { code: string }) {",
      "  if (error.code === \"BLOB_R0027\") return 404",
      "  if (error.code === \"BLOB_PUT_CONDITION_UNSUPPORTED\") return 501",
      "  if (error.code === \"BLOB_R0034\") return 400",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/status.ts", code, renames)
    expect(planned?.after).toContain("error.code === \"BLOB_STORE_NOT_FOUND\"")
    expect(planned?.after).toContain("error.code === \"BLOB_OPERATION_UNSUPPORTED\"")
    expect(planned?.after).toContain("error.code === \"BLOB_R0034\"")
    expect(planned?.followUps).toEqual([{ line: 4, message: expect.stringContaining("`BLOB_PATHNAME_INVALID`, `BLOB_LIST_LIMIT_INVALID`") }])
  })

  it("lists the media helpers that left the Blob root and accepts the media subpath", () => {
    const code = [
      "import { blob, responsiveImage } from \"vite-hub/blob\"",
      "import { parseImageVariant } from \"vite-hub/blob/media\"",
      "export const sources = [blob, responsiveImage, parseImageVariant]",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/media.ts", code, renames)
    expect(planned?.followUps).toEqual([{ line: 1, message: expect.stringContaining("`responsiveImage` no longer exists in `vite-hub/blob`. Import it from `vite-hub/blob/media`.") }])
  })

  it("renames downloadTimeoutMs and turns the number into a string", () => {
    const code = [
      "import { hubBlob } from \"vite-hub/blob/vite\"",
      "export default [hubBlob({ driver: \"vercel\", downloadTimeoutMs: 5000 })]",
      "",
    ].join("\n")
    const planned = planRenames("vite.config.ts", code, renames)
    expect(planned?.after).toBe([
      "import { hubBlob } from \"vite-hub/blob/vite\"",
      "export default [hubBlob({ driver: \"vercel\", downloadTimeout: \"5s\" })]",
      "",
    ].join("\n"))
  })

  it("renames a nested store downloadTimeoutMs and turns the number into a string", () => {
    const code = [
      "import { defineConfig } from \"vite\"",
      "import { vitehub } from \"vite-hub\"",
      "export default defineConfig({",
      "  plugins: [vitehub({ blob: { stores: { default: { driver: \"fs\" }, reports: { driver: \"vercel\", downloadTimeoutMs: 90000 }, big: { driver: \"vercel\", downloadTimeout: 1500 } } } })],",
      "})",
      "",
    ].join("\n")
    expect(planPrimitives("vite.config.ts", code)?.after).toBe(code.replace("downloadTimeoutMs: 90000", "downloadTimeout: \"90s\"").replace("downloadTimeout: 1500", "downloadTimeout: \"1500ms\""))
  })

  it("renames it in hubBlob", () => {
    const vite = "import { hubBlob } from \"vite-hub/blob/vite\"\nexport default [hubBlob({ stores: { default: { driver: \"vercel\", downloadTimeoutMs: 5000 } } })]\n"
    expect(planPrimitives("vite.config.ts", vite)?.after).toBe(vite.replace("downloadTimeoutMs: 5000", "downloadTimeout: \"5s\""))
  })

  it.each(["", 'import { defineNuxtConfig } from "nuxt/config"\n'])("renames it in a Nuxt config with import %j", (imports) => {
    const code = `${imports}export default defineNuxtConfig({ vitehub: { blob: { stores: { default: { downloadTimeoutMs: 5000 } } } } })\n`
    expect(planPrimitives("nuxt.config.ts", code)?.after).toBe(code.replace("downloadTimeoutMs: 5000", 'downloadTimeout: "5s"'))
  })

  it("leaves both timeout keys in a conflicting store and migrates other stores", () => {
    const code = 'import { hubBlob } from "vite-hub/blob/vite"\nexport default [hubBlob({ stores: { default: { downloadTimeout: 30000, downloadTimeoutMs: 5000 }, reports: { downloadTimeoutMs: 60000 } } })]\n'
    expect(planPrimitives("vite.config.ts", code)).toEqual({
      after: code.replace("downloadTimeoutMs: 60000", 'downloadTimeout: "1m"'),
      followUps: [{ line: 2, message: expect.stringContaining("already has") }],
    })
  })

  it("leaves a variable-backed nested downloadTimeoutMs alone and lists it", () => {
    const code = [
      "import { vitehub } from \"vite-hub\"",
      "const timeout = Number(process.env.DOWNLOAD_TIMEOUT)",
      "export default [vitehub({ blob: { stores: { default: { driver: \"vercel\", downloadTimeoutMs: timeout } } } })]",
      "",
    ].join("\n")
    const planned = planPrimitives("vite.config.ts", code)
    expect(planned?.after).toBeUndefined()
    expect(planned?.followUps).toEqual([{ line: 3, message: expect.stringContaining("`stores.*.downloadTimeoutMs` is now `stores.*.downloadTimeout`") }])
  })

  it("ignores a store timeout outside a ViteHub call", () => {
    const code = "import { vitehub } from \"vite-hub\"\nexport const other = { stores: { default: { downloadTimeoutMs: 5000 } } }\nexport default [vitehub({})]\n"
    expect(planPrimitives("vite.config.ts", code)).toBeUndefined()
  })
})
