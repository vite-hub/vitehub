import { expect, it } from "vitest"
import { createSandboxTaskFeaturePlan } from "../../src/task/feature.ts"
import { startMiniflareWorker } from "../support/providers.ts"

it("loads the generated Cloudflare provider loader during a Workers request", async () => {
  const plan = await createSandboxTaskFeaturePlan({ driver: "cloudflare" }, [], { aliasPath: "/tmp/vitehub-sandbox-task/index.js" }, {})
  const loader = plan.artifacts?.find(artifact => artifact.key === "sandbox-task-provider-loader")?.contents ?? ""
  const worker = await startMiniflareWorker({
    conditions: ["workerd", "worker"],
    contents: loader,
    external: ["cloudflare:*", "node:*"],
    miniflare: {
      compatibilityFlags: ["nodejs_compat"],
      wrapModules: bundled => [
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: `export default {
            async fetch() {
              const { loadSandboxTaskRuntimeProvider } = await import("./loader.mjs")
              const error = await loadSandboxTaskRuntimeProvider("vercel").catch(error => error)
              return new Response(error.message)
            },
          }`,
        },
        { type: "ESModule", path: "loader.mjs", contents: bundled },
      ],
    },
    resolveDir: import.meta.dirname,
  })
  const response = await worker.dispatchFetch("https://example.com/")
  await expect(response.text()).resolves.toBe("[vitehub] Unsupported sandbox provider for this hosted build: vercel")
}, 30_000)
