import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createRequire } from "node:module"

import { describe, expect, it } from "vitest"

import { runCli } from "./support/cli.ts"
import { createProject } from "./support/temp.ts"

import type { ViteHubCliCommandNamespace } from "@vite-hub/internal/cli"

async function createWorkspace() {
  const workspace = await createProject({
    "app/node_modules/.keep": "",
    "app/server/kv.ts": "export default 1\n",
    "app/vite.config.ts": "export default {}\n",
    "layer/nuxt.config.ts": "export default {}\n",
  }, "vitehub-cli-help-cache-")
  const rootDir = join(workspace, "app")
  const layerDir = join(workspace, "layer")
  const contributor = join(workspace, "contributor.cjs")
  await writeContributor(contributor, "Read keys.")
  return { contributor, layerDir, rootDir }
}

async function writeContributor(file: string, description: string) {
  await writeFile(file, `exports.namespace = { description: ${JSON.stringify(description)}, features: [{ description: "List keys.", name: "list", run: () => 0, usage: "vitehub kv list" }], name: "kv" }\n`)
}

function createCli(workspace: Awaited<ReturnType<typeof createWorkspace>>) {
  let loads = 0
  const run = async (args: string[], env: NodeJS.ProcessEnv = { VITEHUB_TEST: "one" }, duringLoad?: () => Promise<void>) => {
    const result = await runCli({
      args,
      commands: [],
      cwd: workspace.rootDir,
      env,
      helpCache: true,
      loadConfig: async () => {
        loads++
        const require = createRequire(import.meta.url)
        delete require.cache[workspace.contributor]
        const { namespace }: { namespace: ViteHubCliCommandNamespace } = require(workspace.contributor)
        await duringLoad?.()
        return { inputs: [workspace.layerDir], plugins: [{ name: "kv", vitehub: { cli: { namespaces: [namespace] } } }], root: workspace.rootDir, vitehubConfigResolved: true }
      },
    })
    return { exitCode: result.exitCode, output: result.stdout }
  }
  return { loads: () => loads, run }
}

describe("help cache", () => {
  it("answers root and namespace help without loading the config when no input changed", async () => {
    const workspace = await createWorkspace()
    const cli = createCli(workspace)

    const first = await cli.run(["--help"])
    const namespace = await cli.run(["kv", "--help"])
    expect(cli.loads()).toBe(1)
    expect(namespace.output).toContain("Read keys.")

    expect(await cli.run(["--help"])).toEqual(first)
    expect(first.output).toContain("kv")
    expect(cli.loads()).toBe(1)
  })

  it("keeps the Console account group in cached root help", async () => {
    const workspace = await createWorkspace()
    const commands = [
      { description: "Deploy the app. More details.", name: "deploy", run: async () => 0, usage: "vitehub deploy" },
      { description: "Manage the apps. More details.", group: "console" as const, name: "apps", run: async () => 0, usage: "vitehub apps" },
    ]
    let loads = 0
    const loadConfig = async () => {
      loads++
      return { plugins: [], root: workspace.rootDir, vitehubConfigResolved: true as const }
    }
    const run = async () => (await runCli({ args: ["--help"], commands, cwd: workspace.rootDir, env: {}, helpCache: true, loadConfig })).stdout

    const first = await run()
    expect(first).toMatch(/^Project:\n  deploy +Deploy the app\.$/m)
    expect(first).toMatch(/^Console account:\n  apps +Manage the apps\.$/m)
    expect(await run()).toBe(first)
    expect(loads).toBe(1)
  })

  it.each([
    ["a project file", async ({ rootDir }: Awaited<ReturnType<typeof createWorkspace>>) => writeFile(join(rootDir, "server/kv.ts"), "export default 22\n")],
    ["a new project file", async ({ rootDir }: Awaited<ReturnType<typeof createWorkspace>>) => writeFile(join(rootDir, ".env"), "A=1\n")],
    ["the link file", async ({ rootDir }: Awaited<ReturnType<typeof createWorkspace>>) => writeFile(join(rootDir, ".vitehub/link.json"), "{}")],
    ["a file in a config input folder", async ({ layerDir }: Awaited<ReturnType<typeof createWorkspace>>) => writeFile(join(layerDir, "nuxt.config.ts"), "export default { a: 1 }\n")],
    ["the install state", async ({ rootDir }: Awaited<ReturnType<typeof createWorkspace>>) => writeFile(join(rootDir, "node_modules/.modules.yaml"), "x\n")],
  ])("loads the config again after a change to %s", async (_name, change) => {
    const workspace = await createWorkspace()
    const cli = createCli(workspace)

    await cli.run(["--help"])
    await change(workspace)
    await cli.run(["--help"])
    await cli.run(["--help"])

    expect(cli.loads()).toBe(2)
  })

  it("loads the config again after a change to the environment", async () => {
    const cli = createCli(await createWorkspace())

    await cli.run(["--help"])
    await cli.run(["--help"], { VITEHUB_TEST: "two" })

    expect(cli.loads()).toBe(2)
  })

  it("prints the new help after a module outside the project that the config imported changed", async () => {
    const workspace = await createWorkspace()
    const cli = createCli(workspace)

    await cli.run(["kv", "--help"])
    await writeContributor(workspace.contributor, "Read and write keys.")
    const changed = await cli.run(["kv", "--help"])

    expect(cli.loads()).toBe(2)
    expect(changed.output).toContain("Read and write keys.")
    expect((await cli.run(["kv", "--help"])).output).toBe(changed.output)
    expect(cli.loads()).toBe(2)
  })

  it("caches help when the config load sets environment variables", async () => {
    const workspace = await createWorkspace()
    const cli = createCli(workspace)
    const env = { VITEHUB_TEST: "one" }

    await cli.run(["--help"], env, async () => {
      Object.assign(env, { NODE_ENV: "development" })
    })
    await cli.run(["--help"])

    expect(cli.loads()).toBe(1)
  })

  it("does not cache help when a project file changed while the config loaded", async () => {
    const workspace = await createWorkspace()
    const cli = createCli(workspace)

    await cli.run(["--help"], undefined, () => writeFile(join(workspace.rootDir, "server/kv.ts"), "export default 333\n"))
    await cli.run(["--help"])

    expect(cli.loads()).toBe(2)
  })

  it("does not cache help outside a Vite or Nuxt project", async () => {
    const workspace = await createWorkspace()
    await rm(join(workspace.rootDir, "vite.config.ts"))
    const cli = createCli(workspace)

    await cli.run(["--help"])
    await cli.run(["--help"])

    expect(cli.loads()).toBe(2)
  })

  it("invalidates when a new definition file is added in server/ or a custom serverDir, but ignores unrelated src/ files", async () => {
    const workspace = await createProject({
      "nuxt.config.ts": "export default defineNuxtConfig({ serverDir: 'custom-server' })\n",
      "custom-server/api/ping.ts": "export default () => 'ok'\n",
      "src/components/Button.vue": "<template><button /></template>\n",
    }, "vitehub-cli-help-cache-custom-")
    let loads = 0
    const run = async () => await runCli({
      args: ["--help"],
      commands: [],
      cwd: workspace,
      env: { VITEHUB_TEST: "one" },
      helpCache: true,
      loadConfig: async () => {
        loads++
        return { inputs: [join(workspace, "custom-server")], plugins: [], root: workspace, vitehubConfigResolved: true }
      },
    })

    await run()
    expect(loads).toBe(1)

    await writeFile(join(workspace, "src/components/Button.vue"), "<template><button>edited</button></template>\n")
    await run()
    expect(loads).toBe(1)

    await mkdir(join(workspace, "custom-server/queues"), { recursive: true })
    await writeFile(join(workspace, "custom-server/queues/jobs.ts"), "export default {}\n")
    await run()
    expect(loads).toBe(2)
  })
})
