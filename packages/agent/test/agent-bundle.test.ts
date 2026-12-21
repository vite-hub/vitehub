import { build } from "esbuild"
import { expect, it } from "vitest"

it("keeps optional diagnostics out of a bundled inline Agent", async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { defineAgent, runAgent } from "../dist/index.js"
        const agent = defineAgent({ driver: { run: () => "ok" } })
        export default () => runAgent(agent, { prompt: "Hi" })
      `,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    external: ["#vitehub/*"],
    format: "esm",
    packages: "external",
    platform: "node",
    tsconfigRaw: {},
    write: false,
  })
  const code = bundle.outputFiles[0]!.text
  expect(code.includes("AGENT_INVOCATION_CLAIM_CONFLICT")).toBe(true)
  expect(code.includes("AGENT_INVOCATIONS_JOURNAL_MISSING")).toBe(false)
  expect(code.includes("AGENT_R0131")).toBe(false)
})
