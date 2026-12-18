import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { nitro } from "nitro/vite"
import { createBuilder } from "vite"
import { expect, it, vi } from "vitest"

import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { env } from "@vite-hub/env"
import { installedOperationRegistry, installOperationRegistryLoader } from "@vite-hub/internal/operation-registry"

import { consoleState } from "../src/console/internal.ts"
import viteHubConsoleOperationLoader from "../src/console/runtime/operation-loader.ts"
import { getConsoleInvocations, installConsoleInvocations, loadConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { installConsoleRuntime } from "../src/console/runtime/server/runtime.ts"
import { vitehub } from "../dist/index.js"
import { consoleTestKey, signedRpcRequest } from "./support/console-signature.ts"

it("loads the Console operations on first use, not at startup", async () => {
  const install = vi.fn()
  installConsoleRuntime(async () => install)
  viteHubConsoleOperationLoader()
  try {
    expect(install).not.toHaveBeenCalled()
    await installedOperationRegistry()
    expect(install).toHaveBeenCalledOnce()
  } finally {
    installOperationRegistryLoader(undefined)
  }
})

it("gives a startup plugin the Console journal before any Console request", async () => {
  const journal = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleRuntime(async () => () => { installConsoleInvocations("/app", journal) })
  viteHubConsoleOperationLoader()
  try {
    expect(() => getConsoleInvocations()).toThrow("no Agent Invocation journal")
    await expect(loadConsoleInvocations()).resolves.toBe(journal)
  } finally {
    installOperationRegistryLoader(undefined)
    delete consoleState().invocations
  }
})

it("serves operations for an inline Agent before any Console request", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-inline-operations-"))
  try {
    const ci = await consoleTestKey()
    for (const [name, value] of Object.entries(ci.env)) vi.stubEnv(name, value)
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await mkdir(join(root, "server/routes/_vitehub"), { recursive: true })
    await writeFile(join(root, "server/routes/_vitehub/[slug].ts"), "export default () => 'app route'\n")
    await writeFile(join(root, "server/routes/inline.get.ts"), `
import { defineAgent, runAgent } from "vite-hub/agent"
import { operations } from "vite-hub/agent/capabilities"
const agent = defineAgent({
  capabilities: [operations({ include: ["project.get"] })],
  driver: { run: ({ tools }) => tools?.project_get ? "ready" : "missing" },
  runtime: false,
})
export default async () => {
  const [error, result] = await runAgent(agent, { prompt: "Check operations" })
  return { error, output: result?.output }
}
`)
    const publicUrl = "https://app.example.test"
    const builder = await createBuilder({ configFile: false, logLevel: "silent", plugins: [nitro({ preset: "standard" }), vitehub({ console: true, host: "node", publicUrl })], root })
    await builder.buildApp()
    const output: { default: { fetch(request: Request): Promise<Response> } } = await import(pathToFileURL(join(root, ".output/server/index.mjs")).href)
    const fetch = (path: string) => output.default.fetch(new Request(`${publicUrl}${path}`))
    const inline = await fetch("/inline")
    expect(await inline.json()).toEqual({ output: "ready" })
    expect(await (await fetch("/_vitehub/custom")).text()).toBe("app route")
    const signed = await signedRpcRequest({ headers: { host: new URL(publicUrl).host, origin: publicUrl }, key: ci.key, operation: "project.get", url: `${publicUrl}/_vitehub/rpc` })
    const rpc = await output.default.fetch(signed)
    expect(rpc.status, await rpc.clone().text()).toBe(200)
    expect(rpc.headers.get("content-type")).toContain("application/json")
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { force: true, recursive: true })
  }
}, 120_000)

it("stores and exports a papercut that an Agent reports before any Console request", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-papercut-startup-"))
  const exported: string[] = []
  const posthog = createServer((request, response) => {
    let body = ""
    request.on("data", chunk => body += chunk)
    request.on("end", () => {
      exported.push(body)
      response.end(JSON.stringify({ status: "Ok" }))
    })
  })
  await new Promise<void>(done => posthog.listen(0, "127.0.0.1", done))
  try {
    vi.stubEnv("POSTHOG_API_KEY", "phc_test")
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await mkdir(join(root, "server/agents"), { recursive: true })
    await mkdir(join(root, "server/routes"), { recursive: true })
    await writeFile(join(root, "server/agents/support.ts"), `
import { defineAgent } from "vite-hub/agent"
export default defineAgent({
  driver: { run: async ({ tools }) => JSON.stringify(await tools?.report_papercut?.execute?.({ message: "The export tool returned no rows." })) },
  runtime: false,
})
`)
    await writeFile(join(root, "server/routes/report.get.ts"), `
import { runAgent } from "vite-hub/agent"
import support from "../agents/support"
export default async () => {
  const [error, result] = await runAgent(support, { prompt: "Report the export tool" })
  return { error: error?.message, output: result?.output }
}
`)
    const publicUrl = "https://app.example.test"
    const address = posthog.address()
    const host = `http://127.0.0.1:${typeof address === "object" ? address?.port : ""}`
    const apiKey = env({ optional: true, secret: true, source: env.source("POSTHOG_API_KEY") })
    const builder = await createBuilder({
      configFile: false,
      logLevel: "silent",
      plugins: [nitro({ preset: "standard" }), vitehub({ agent: true, console: true, host: "node", observability: { service: "support", posthog: { apiKey, host }, papercuts: true }, publicUrl })],
      root,
    })
    await builder.buildApp()
    const output: { default: { fetch(request: Request): Promise<Response> } } = await import(pathToFileURL(join(root, ".output/server/index.mjs")).href)
    const report = await output.default.fetch(new Request(`${publicUrl}/report`))
    expect(await report.json()).toEqual({ output: expect.stringContaining(`"reported":true`) })
    await vi.waitFor(() => expect(exported.join("\n")).toContain("The export tool returned no rows."), { timeout: 10_000 })
  } finally {
    vi.unstubAllEnvs()
    await new Promise(done => posthog.close(done))
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 120_000)
