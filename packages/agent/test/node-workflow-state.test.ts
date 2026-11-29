import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { build } from "esbuild"
import { resolveConfig } from "vite"
import { expect, it } from "vitest"
import { hubAgent } from "../src/vite.ts"

it("restores persisted Channel delivery from the default SQLite file after relocating the Node startup registry", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-node-workflow-state-"))
  const source = resolve(import.meta.dirname, "../src")
  try {
    await symlink(resolve(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), '{"type":"module"}')
    const plugin = hubAgent()
    await resolveConfig({ root, configFile: false, plugins: [plugin] }, "build")
    const registryFile = join(root, ".vitehub/nitro/workflow/build-registry.mjs")
    await mkdir(join(root, ".vitehub/nitro/workflow"), { recursive: true })
    const registry = await plugin.vitehub?.agent?.transformWorkflowRegistry("export default {}\n", registryFile)
    if (!registry) throw new Error("Expected Agent registry transform")
    await writeFile(registryFile, registry)
    const entry = join(root, "worker.ts")
    await writeFile(entry, `
import assert from 'node:assert/strict'
import ${JSON.stringify(registryFile)}
import { createLibsqlAgentState } from ${JSON.stringify(join(source, "state.ts"))}
import { agentChannelDeliveryWorkflowResolver } from ${JSON.stringify(join(source, "server/routes.ts"))}
import { defineAgent } from ${JSON.stringify(join(source, "index.ts"))}
import { telegram } from ${JSON.stringify(join(source, "channels.ts"))}
const state = createLibsqlAgentState({ url: 'file:.vitehub/data/agent-state.sqlite' })
await state.connect()
const key = 'chat:helper:telegram:deliveries:pending-turn'
if (process.argv[2] === 'admit') {
  await state.set(key, { id: 'pending-turn', agentName: 'helper', channelId: 'telegram', provider: 'telegram', scope: 'thread', sourceId: 'message', status: 'queued', receivedAt: new Date().toISOString() })
} else {
  const agent = defineAgent({ name: 'helper', driver: { run: () => 'done' }, channels: { telegram: telegram({ messages: { durable: true, concurrency: 'parallel', loading: { text: 'Working…' } } }) } })
  const delivery = await agentChannelDeliveryWorkflowResolver(agent, { runtime: 'unknown', agentIdentity: { name: 'helper' }, memo: () => {}, waitUntil: () => {} }, { channelId: 'telegram', deliveryId: 'pending-turn', provider: 'telegram', state: 'chat' })
  assert.equal(delivery?.delivery.id, 'pending-turn')
  assert.equal(delivery.delivery.status, 'queued')
}
await state.disconnect()
process.exit(0)
`)
    const outfile = join(root, "build", "worker.mjs")
    await build({
      entryPoints: [entry], outfile, bundle: true, platform: "node", format: "esm",
      plugins: [{
        name: "resolve-external-packages",
        setup(build) {
          // The registry prefers built entries when they exist. Use the same source
          // modules as this worker so both share the State resolver singleton.
          build.onResolve({ filter: /[/\\]dist[/\\]/ }, (args) => {
            const dist = resolve(source, "../dist")
            if (args.path.startsWith(`${dist}/`)) {
              return { path: args.path.replace(dist, source).replace(/\.js$/, ".ts") }
            }
          })
          // Resolve from each source owner before moving the bundle outside the workspace.
          // Workspace exports can resolve to TypeScript; compile those into the bundle
          // because the fresh Node process cannot execute non-erasable TS syntax.
          build.onResolve({ filter: /^[^./]/ }, async (args) => {
            if (args.pluginData?.resolved) return
            const resolved = await build.resolve(args.path, {
              resolveDir: args.resolveDir,
              kind: args.kind,
              pluginData: { resolved: true },
            })
            return { ...resolved, external: !/\.[cm]?tsx?$/.test(resolved.path) }
          })
        },
      }],
    })
    const deployed = join(root, "deployed")
    const deployedWorker = join(deployed, "worker.mjs")
    await mkdir(deployed)
    await rename(outfile, deployedWorker)
    const execute = promisify(execFile)
    await execute(process.execPath, [deployedWorker, "admit"], { cwd: deployed })
    await execute(process.execPath, [deployedWorker, "restore"], { cwd: deployed })
    expect((await stat(join(deployed, ".vitehub/data/agent-state.sqlite"))).isFile()).toBe(true)
    await expect(stat(join(root, ".vitehub/data/agent-state.sqlite"))).rejects.toMatchObject({ code: "ENOENT" })
    expect(registry).toContain("setAgentChannelDeliveryWorkflowStateResolver")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
