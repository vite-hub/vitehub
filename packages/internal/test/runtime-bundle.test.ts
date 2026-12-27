import { build } from "esbuild"
import { expect, it } from "vitest"

it("keeps deployment diagnostics out of the Agent runtime helpers", async () => {
  const bundle = await build({
    stdin: {
      contents: `
        export * from "../dist/forge.js"
        export * from "../dist/http-request.js"
        export * from "../dist/presets.js"
        export * from "../dist/valibot.js"
      `,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    format: "esm",
    packages: "external",
    platform: "node",
    tsconfigRaw: {},
    write: false,
  })
  const code = bundle.outputFiles[0]!.text
  expect(code.includes("INTERNAL_R0005")).toBe(true)
  expect(code.includes("INTERNAL_B0001")).toBe(false)
})
