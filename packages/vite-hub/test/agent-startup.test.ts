import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { Miniflare } from "miniflare"
import { createBuilder } from "vite"
import { expect, it } from "vitest"

import { vitehub } from "vite-hub"

async function startupSources(file: string, seen = new Map<string, string>()): Promise<Map<string, string>> {
  if (seen.has(file)) return seen
  const source = await readFile(file, "utf8")
  seen.set(file, source)
  const imports = [...source.matchAll(/^(?:import|export)\b[^;"']*?["'](\.{1,2}\/[^"']+)["']/gm)].map(match => match[1]!)
  for (const path of imports) await startupSources(resolve(dirname(file), path), seen)
  return seen
}

function bundledModules(sources: Iterable<string>): string[] {
  return [...sources].flatMap(source => [...source.matchAll(/^\/\/ (\S+)$/gm)].map(match => match[1]!))
}

interface CloudflareAgentApp {
  files: string[]
  output: string[]
  root: string
  server: string
  startup: string[]
  wrangler: {
    compatibility_flags?: string[]
    durable_objects: { bindings: Array<{ class_name: string, name: string }> }
    workflows?: Array<{ binding: string, class_name: string, name: string }>
  }
}

interface WorkflowBinding {
  create(options: { id: string, params: unknown }): Promise<{ status(): Promise<{ error?: unknown, output?: unknown, status: string }> }>
}

async function buildCloudflareAgentApp({ driver, workflow }: { driver: string[], workflow?: true }): Promise<CloudflareAgentApp> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agent-startup-"))
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
  await mkdir(join(root, "server/agents"), { recursive: true })
  await writeFile(join(root, "server/agents/hello.ts"), [
    "import { defineAgent } from \"vite-hub/agent\"",
    "import { webChat } from \"vite-hub/channels/adapters\"",
    "",
    "export default defineAgent({",
    "  channels: { web: webChat() },",
    "  driver: {",
    ...driver.map(line => `    ${line}`),
    "  },",
    "})",
    "",
  ].join("\n"))
  if (!workflow) {
    await mkdir(join(root, "server/api"))
    await writeFile(join(root, "server/api/run.post.ts"), `
import { defineEventHandler, getQuery } from "h3"
import { agentWorkflow, defineAgent, startAgentInvocation } from "vite-hub/agent"
import { getRuntimeContext } from "vite-hub/runtime"
import hello from "../agents/hello"

const required = defineAgent({ runtime: agentWorkflow("required"), driver: { run: () => "unexpected" } })
export default defineEventHandler(async (event) => {
  const context = getRuntimeContext(event)
  try {
    const invocation = await startAgentInvocation(getQuery(event).required ? required : hello, context, { prompt: "ping" })
    await context.flushWaitUntil()
    return { id: invocation.id }
  } catch (error) {
    return { error: (error as Error).message }
  }
})
`)
  }
  const builder = await createBuilder({ logLevel: "silent", plugins: [vitehub({ host: "cloudflare", agent: true, ...(workflow ? { workflow } : {}) })], root })
  await builder.buildApp()

  const server = join(root, ".output/server")
  const files = (await readdir(server, { recursive: true })).filter(file => file.endsWith(".mjs"))
  return {
    files,
    output: bundledModules(await Promise.all(files.map(file => readFile(join(server, file), "utf8")))),
    root,
    server,
    startup: bundledModules((await startupSources(join(server, "index.mjs"))).values()),
    wrangler: JSON.parse(await readFile(join(server, "wrangler.json"), "utf8")) as CloudflareAgentApp["wrangler"],
  }
}

function startWorker(app: CloudflareAgentApp): Miniflare {
  return new Miniflare({
    compatibilityDate: "2026-04-20",
    compatibilityFlags: [...new Set([...app.wrangler.compatibility_flags ?? [], "nodejs_compat"])],
    durableObjects: Object.fromEntries(app.wrangler.durable_objects.bindings.map(binding => [binding.name, binding.class_name])),
    modules: ["index.mjs", ...app.files.filter(file => file !== "index.mjs")].map(file => ({ path: join(app.server, file), type: "ESModule" as const })),
    modulesRoot: app.server,
    workflows: Object.fromEntries((app.wrangler.workflows ?? []).map(workflow => [workflow.binding, { className: workflow.class_name, name: workflow.name }])),
  })
}

async function chat(worker: Miniflare): Promise<Response> {
  return await worker.dispatchFetch("http://localhost/_vitehub/agents/hello/chat", {
    body: JSON.stringify({ id: "startup", messages: [{ id: "user-1", parts: [{ text: "ping", type: "text" }], role: "user" }] }),
    headers: { "content-type": "application/json" },
    method: "POST",
  })
}

const definition = /\/server\/agents\/hello\.ts$/
const routes = /\/\.vitehub\/agent\/chat-webhook-route\.ts$/
const workspace = /workspace\/dist\//

it("builds the Node Agent routes without mixed static and dynamic imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-agent-node-"))
  try {
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await mkdir(join(root, "server/agents"), { recursive: true })
    await writeFile(join(root, "server/agents/hello.ts"), 'import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({ runtime: false, driver: { run: () => "hello" } })\n')
    const warnings: string[] = []
    const builder = await createBuilder({
      logLevel: "silent",
      nitro: {
        rolldownConfig: {
          onwarn(warning, warn) {
            if (warning.code === "INEFFECTIVE_DYNAMIC_IMPORT" && /\.vitehub[/\\]agent[/\\][\w-]+\.ts is dynamically imported/.test(warning.message)) {
              warnings.push(warning.message)
            }
            warn(warning)
          },
        },
      },
      plugins: [vitehub({ host: "node", agent: true })],
      root,
    })
    await builder.buildApp()
    expect(warnings).toEqual([])
  }
  finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 180_000)

it("loads the Agent routes and Agent Definitions on the first request, not at Worker startup", async () => {
  const app = await buildCloudflareAgentApp({
    driver: [
      "async *run() {",
      "  yield { type: \"text-delta\" as const, text: \"Hello from the Agent\" }",
      "  yield { type: \"finish\" as const }",
      "},",
    ],
  })
  let worker: Miniflare | undefined
  try {
    expect(app.output).toContainEqual(expect.stringMatching(definition))
    expect(app.output).toContainEqual(expect.stringMatching(routes))
    expect(app.startup).toContainEqual(expect.stringMatching(/agent\/dist\/cloudflare\/state\.js$/))
    expect(app.startup.filter(module => definition.test(module) || routes.test(module))).toEqual([])
    expect(app.output).toContainEqual(expect.stringMatching(workspace))
    expect(app.startup.filter(module => workspace.test(module))).toEqual([])

    worker = startWorker(app)
    const response = await chat(worker)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("Hello from the Agent")
    expect(app.wrangler.workflows ?? []).toEqual([])
    const invocation = await worker.dispatchFetch("http://localhost/api/run", { method: "POST" })
    expect(await invocation.json()).toEqual({ id: expect.any(String) })
    const required = await worker.dispatchFetch("http://localhost/api/run?required=1", { method: "POST" })
    expect(await required.json()).toEqual({ error: expect.stringContaining("workflow: true") })
  }
  finally {
    await worker?.dispose()
    await rm(app.root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 300_000)

it("loads the Agent runtime of a Workflow Agent on its first run, not when the Worker exports the Workflow classes", async () => {
  const app = await buildCloudflareAgentApp({ driver: ["run: () => \"Hello from the Agent\","], workflow: true })
  let worker: Miniflare | undefined
  try {
    expect(app.wrangler.workflows?.length).toBeGreaterThan(0)
    expect(app.startup).toContainEqual(expect.stringMatching(/virtual:vitehub-workflow-cloudflare-exports$/))
    const registryRuntime = /\/\.vitehub\/workflow\/registry-runtime\.mjs$/
    const agentWorkflowRuntime = /agent\/dist\/runtime\/workflow\.js$/
    const lazy = [definition, routes, registryRuntime, agentWorkflowRuntime, workspace]
    expect(app.startup.filter(module => lazy.some(pattern => pattern.test(module)))).toEqual([])
    for (const pattern of lazy) expect(app.output).toContainEqual(expect.stringMatching(pattern))

    worker = startWorker(app)
    const binding = app.wrangler.workflows?.find(workflow => !workflow.class_name.includes("InvocationRecovery"))?.binding
    if (!binding) throw new Error("Expected the Agent's Workflow binding.")
    const workflows = await worker.getBindings<Record<string, WorkflowBinding>>()
    const instance = await workflows[binding]!.create({ id: "startup", params: { input: { prompt: "ping" } } })
    await expect.poll(async () => (await instance.status()).status, { interval: 100, timeout: 60_000 }).toMatch(/^(?:complete|errored|terminated)$/)
    const status = await instance.status()
    expect({ error: status.error, status: status.status }).toEqual({ error: undefined, status: "complete" })
    expect(status.output).toBe("Hello from the Agent")
  }
  finally {
    await worker?.dispose()
    await rm(app.root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 300_000)
