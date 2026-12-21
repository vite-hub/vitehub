import { build } from "esbuild"
import { expect, it } from "vitest"

async function bundleAgent(initialOnly = false) {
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
    plugins: initialOnly ? [{
      name: "initial-imports",
      setup(build) {
        build.onResolve({ filter: /.*/ }, args => args.kind === "dynamic-import" ? { external: true } : undefined)
      },
    }] : [],
    tsconfigRaw: {},
    write: false,
  })
  return bundle.outputFiles[0]!.text
}

it("keeps optional diagnostics out of a bundled inline Agent", async () => {
  const code = await bundleAgent()
  expect(code.includes("AGENT_INVOCATION_CLAIM_CONFLICT")).toBe(true)
  expect(code.includes("AGENT_INVOCATIONS_JOURNAL_MISSING")).toBe(false)
  expect(code.includes("AGENT_R0131")).toBe(false)
})

it("loads pull request handlers only when a Channel uses them", async () => {
  const initial = await bundleAgent(true)
  expect(initial.includes("<!-- vitehub-agent-activity:")).toBe(false)
  expect(initial.includes("GitHub pull request activity initialization failed")).toBe(false)
})

it("loads Gmail mailbox sync only on demand", async () => {
  expect((await bundleAgent()).includes("history.expired")).toBe(true)
  expect((await bundleAgent(true)).includes("history.expired")).toBe(false)
})
