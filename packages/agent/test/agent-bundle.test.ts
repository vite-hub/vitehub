import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { expect, it } from "vitest"

async function bundleAgent({ initialOnly, dev, capability, alias }: {
  initialOnly?: boolean
  dev?: boolean
  capability?: { name: string, options: Record<string, unknown> }
  alias?: Record<string, string>
} = {}) {
  const bundle = await build({
    alias,
    stdin: {
      contents: `
        import { defineAgent, runAgent } from "../dist/index.js"
        ${capability ? `import { ${capability.name} } from "../dist/capabilities.js"` : ""}
        const agent = defineAgent({
          driver: { run: () => "ok" },
          capabilities: [${capability ? `${capability.name}(${JSON.stringify(capability.options)})` : ""}],
        })
        export default () => runAgent(agent, { prompt: "Hi" })
      `,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    define: dev === undefined ? undefined : { "import.meta.dev": String(dev) },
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

it("bundles the Quotas runtime when an Agent uses quotas()", async () => {
  const capabilities = await readFile(new URL("../dist/capabilities.js", import.meta.url), "utf8")
  expect(capabilities).toMatch(/import\(\s*["']@vite-hub\/quotas["']\s*\)/)
  const code = await bundleAgent({
    capability: { name: "quotas", options: { runs: "agentRuns" } },
    alias: { "@vite-hub/quotas": fileURLToPath(import.meta.resolve("@vite-hub/quotas")) },
  })
  expect(code).toContain("vitehub.quotas.installed")
})

it("bundles budget() without the optional Quotas package", async () => {
  const code = await bundleAgent({
    capability: { name: "budget", options: { tokens: 100 } },
    alias: { "@vite-hub/quotas": fileURLToPath(new URL("./missing-quotas.js", import.meta.url)) },
  })
  expect(code).not.toContain("vitehub.quotas.installed")
  expect(code).not.toContain("missing-quotas.js")
})

it("keeps optional diagnostics out of a bundled inline Agent", async () => {
  const code = await bundleAgent()
  expect(code.includes("AGENT_INVOCATION_CLAIM_CONFLICT")).toBe(true)
  expect(code.includes("AGENT_INVOCATIONS_JOURNAL_MISSING")).toBe(false)
  expect(code.includes("AGENT_R0131")).toBe(false)
})

it("loads pull request handlers only when a Channel uses them", async () => {
  const initial = await bundleAgent({ initialOnly: true })
  expect(initial.includes("<!-- vitehub-agent-activity:")).toBe(false)
  expect(initial.includes("GitHub pull request activity initialization failed")).toBe(false)
})

it("loads Gmail mailbox sync only on demand", async () => {
  expect((await bundleAgent()).includes("history.expired")).toBe(true)
  expect((await bundleAgent({ initialOnly: true })).includes("history.expired")).toBe(false)
})

it("keeps the model and Channel simulators in dev builds only", async () => {
  const dev = await bundleAgent({ dev: true })
  const production = await bundleAgent({ dev: false })
  for (const dependency of ["@vite-hub/gateways/ai-sdk", "@chat-adapter/web"]) {
    expect(dev).toContain(dependency)
    expect(production).not.toContain(dependency)
  }
})
