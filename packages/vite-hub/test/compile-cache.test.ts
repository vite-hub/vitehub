import { execFile, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"

import { describe, expect, it, onTestFinished } from "vitest"

import { isStandaloneNodePreset, nameNitroServerEntry, writeCompileCacheEntry } from "../src/compile-cache.ts"
import { renderDockerfile, resolveDockerfile } from "../src/dockerfile.ts"

const run = promisify(execFile)

async function serverDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-compile-cache-"))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  await writeFile(join(dir, "server.mjs"), "import { helper } from './helper.mjs'\nconsole.log(helper())\n")
  await writeFile(join(dir, "helper.mjs"), "export const helper = () => 'started'\n")
  return dir
}

describe("writeCompileCacheEntry()", () => {
  it("starts the server through an entry that fills the cache folder", async () => {
    const dir = await serverDir()
    expect(await writeCompileCacheEntry(dir)).toBe(true)
    const { stdout } = await run(process.execPath, [join(dir, "index.mjs")], { env: { PATH: process.env.PATH } })
    expect(stdout.trim()).toBe("started")
    expect(existsSync(join(dir, "server.mjs"))).toBe(true)
    expect((await readdir(join(dir, ".compile-cache"), { recursive: true })).length).toBeGreaterThan(0)
  })

  it("keeps the cache of a server that a signal kills while it runs", async () => {
    const dir = await serverDir()
    await writeFile(join(dir, "server.mjs"), "import './helper.mjs'\nsetInterval(() => {}, 1000)\n")
    await writeCompileCacheEntry(dir)
    const child = spawn(process.execPath, [join(dir, "index.mjs")], { env: { PATH: process.env.PATH }, stdio: "ignore" })
    onTestFinished(() => void child.kill("SIGKILL"))
    const cacheFiles = () => readdir(join(dir, ".compile-cache"), { recursive: true, withFileTypes: true }).then(entries => entries.filter(entry => entry.isFile()), () => [])
    for (let attempt = 0; attempt < 100 && (await cacheFiles()).length === 0; attempt++) await sleep(50)
    child.kill("SIGKILL")
    expect((await cacheFiles()).length).toBeGreaterThan(0)
  })

  it("preserves an existing index even when server.mjs also exists", async () => {
    const dir = await serverDir()
    await writeFile(join(dir, "index.mjs"), "export default 'nitro'\n")
    expect(await writeCompileCacheEntry(dir)).toBe(false)
    expect(await readFile(join(dir, "index.mjs"), "utf8")).toBe("export default 'nitro'\n")
  })

  it("does not write an index when Nitro did not emit server.mjs", async () => {
    const dir = await serverDir()
    await rm(join(dir, "server.mjs"))
    expect(await writeCompileCacheEntry(dir)).toBe(false)
    expect(existsSync(join(dir, "index.mjs"))).toBe(false)
  })

  it("starts the server when the cache folder cannot be written", async () => {
    const dir = await serverDir()
    await writeCompileCacheEntry(dir)
    await writeFile(join(dir, ".compile-cache"), "a file blocks the folder")
    const { stdout } = await run(process.execPath, [join(dir, "index.mjs")], { env: { PATH: process.env.PATH } })
    expect(stdout.trim()).toBe("started")
  })

  it("starts the server when NODE_DISABLE_COMPILE_CACHE is set", async () => {
    const dir = await serverDir()
    await writeCompileCacheEntry(dir)
    const { stdout } = await run(process.execPath, [join(dir, "index.mjs")], { env: { NODE_DISABLE_COMPILE_CACHE: "1", PATH: process.env.PATH } })
    expect(stdout.trim()).toBe("started")
    expect(existsSync(join(dir, ".compile-cache"))).toBe(false)
  })

  it("exports the default export of the server", async () => {
    const dir = await serverDir()
    await writeFile(join(dir, "server.mjs"), "export default { fetch: () => 'fetched' }\n")
    await writeCompileCacheEntry(dir)
    await writeFile(join(dir, "probe.mjs"), "import server from './index.mjs'\nconsole.log(server.fetch())\n")
    const { stdout } = await run(process.execPath, [join(dir, "probe.mjs")], { env: { PATH: process.env.PATH } })
    expect(stdout.trim()).toBe("fetched")
  })
})

describe("nameNitroServerEntry()", () => {
  it("names the entry in an object output, an array output and no rollup config", () => {
    const empty: Parameters<typeof nameNitroServerEntry>[0] = {}
    nameNitroServerEntry(empty)
    expect(empty.rollupConfig).toEqual({ output: { entryFileNames: "server.mjs" } })
    const object = { rollupConfig: { output: { format: "esm" } } }
    nameNitroServerEntry(object)
    expect(object.rollupConfig.output).toEqual({ entryFileNames: "server.mjs", format: "esm" })
    const array: { rollupConfig: { output: object[] } } = { rollupConfig: { output: [{ dir: "a" }, { dir: "b" }] } }
    nameNitroServerEntry(array)
    expect(array.rollupConfig.output).toEqual([{ dir: "a", entryFileNames: "server.mjs" }, { dir: "b", entryFileNames: "server.mjs" }])
  })

  it("replaces an entry name that the app sets in rollupConfig or rolldownConfig", () => {
    const options = { rolldownConfig: { output: { entryFileNames: "index.mjs" } }, rollupConfig: { output: { entryFileNames: "main.mjs" } } }
    nameNitroServerEntry(options)
    expect(options).toEqual({ rolldownConfig: { output: { entryFileNames: "server.mjs" } }, rollupConfig: { output: { entryFileNames: "server.mjs" } } })
    const noOutput: Parameters<typeof nameNitroServerEntry>[0] = { rolldownConfig: {} }
    nameNitroServerEntry(noOutput)
    expect(noOutput).toEqual({ rolldownConfig: {}, rollupConfig: { output: { entryFileNames: "server.mjs" } } })
  })
})

describe("isStandaloneNodePreset()", () => {
  it("accepts the standalone Node presets in both spellings and no other preset", () => {
    expect(["node", "node-server", "node_server"].map(isStandaloneNodePreset)).toEqual([true, true, true])
    expect([undefined, "node-middleware", "node-cluster", "standard", "nitro-prerender"].map(isStandaloneNodePreset)).toEqual([false, false, false, false, false])
  })
})

describe("renderDockerfile() with the compile cache", () => {
  it("makes the cache folder writable for the node user", () => {
    const platform = { arch: "x64", libc: "glibc", nodeVersion: "24.11.0", os: "linux" } as const
    const text = renderDockerfile(resolveDockerfile({ compileCache: true, drainMs: 0, name: "app", nativePackages: [], platform }))
    expect(text).toContain("RUN [\"install\",\"-d\",\"-o\",\"node\",\"-g\",\"node\",\"/app\",\"/app/.vitehub\",\"/app/.output/server/.compile-cache\"]\n")
  })
})
