import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"

import { afterEach, describe, expect, it } from "vitest"

import { runViteHubCli } from "../src/index.ts"

import type { ViteHubCliCommandNamespace } from "@vite-hub/internal/cli"

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function createWorkspace() {
  const workspace = await mkdtemp(join(tmpdir(), "vitehub-cli-help-cache-"))
  directories.push(workspace)
  const rootDir = join(workspace, "app")
  const layerDir = join(workspace, "layer")
  const contributor = join(workspace, "contributor.cjs")
  await mkdir(join(rootDir, "node_modules"), { recursive: true })
  await writeFile(join(rootDir, "vite.config.ts"), "export default {}\n")
  await mkdir(join(rootDir, "server"), { recursive: true })
  await mkdir(layerDir, { recursive: true })
  await writeFile(join(rootDir, "server/kv.ts"), "export default 1\n")
  await writeFile(join(layerDir, "nuxt.config.ts"), "export default {}\n")
  await writeContributor(contributor, "Read keys.")
  return { contributor, layerDir, rootDir }
}

async function writeContributor(file: string, description: string) {
  await writeFile(file, `exports.namespace = { description: ${JSON.stringify(description)}, features: [{ description: "List keys.", name: "list", run: () => 0, usage: "vitehub kv list" }], name: "kv" }\n`)
}

function createCli(workspace: Awaited<ReturnType<typeof createWorkspace>>) {
  let loads = 0
  const run = async (args: string[], env: NodeJS.ProcessEnv = { VITEHUB_TEST: "one" }, duringLoad?: () => Promise<void>) => {
    let output = ""
    const exitCode = await runViteHubCli({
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
      stderr: { write: () => true },
      stdout: { write: (chunk: string | Uint8Array) => (output += String(chunk), true) },
    })
    return { exitCode, output }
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
})
