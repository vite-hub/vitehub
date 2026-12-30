import { execFile, spawn, type ChildProcess } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

const run = promisify(execFile)

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>(done => probe.listen(0, "127.0.0.1", done))
  const address = probe.address()
  await new Promise<void>(done => probe.close(() => done()))
  if (!address || typeof address === "string") throw new TypeError("Expected a TCP address.")
  return address.port
}

describe.each([true, undefined])("Node build with cache option %s", (cache) => {
  let root: string
  let server: ChildProcess | undefined
  let output = ""

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "vitehub-cache-node-build-"))
    await mkdir(join(root, "server/api"), { recursive: true })
    const nodeModules = resolve(import.meta.dirname, "../../../node_modules")
    await symlink(nodeModules, join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await writeFile(join(root, "vite.config.ts"), [
      'import { nitro } from "nitro/vite"',
      'import { defineConfig } from "vite"',
      `import { vitehub } from ${JSON.stringify(resolve(import.meta.dirname, "../src/index.ts"))}`,
      `export default defineConfig({ plugins: [nitro(), vitehub(${JSON.stringify({ host: "node", cache })})] })`,
    ].join("\n"))
    await writeFile(join(root, "server/api/about.get.ts"), [
      'import { defineCachedFunction } from "vite-hub/cache"',
      "let runs = 0",
      "const about = defineCachedFunction(async () => `about run ${++runs}`, { maxAge: 3600, name: \"about\" })",
      "export default () => about()",
    ].join("\n"))
    const { VITEST: _vitest, ...env } = process.env
    await run(join(nodeModules, ".bin/vp"), ["build"], { cwd: root, env })
  }, 180_000)

  afterAll(async () => {
    server?.kill()
    if (root) await rm(root, { force: true, recursive: true, maxRetries: 3 })
  })

  it("builds with vite build outside Vitest for Node and answers a cached call from the cache", async () => {
    const port = await freePort()
    server = spawn(process.execPath, [join(root, ".output/server/index.mjs")], {
      cwd: root,
      env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    })
    server.stdout?.on("data", (chunk: Buffer) => (output += chunk))
    server.stderr?.on("data", (chunk: Buffer) => (output += chunk))
    const deadline = Date.now() + 15_000
    for (;;) {
      try {
        await fetch(`http://127.0.0.1:${port}/api/about`)
        break
      } catch (error) {
        if (Date.now() > deadline) throw error
        await new Promise(done => setTimeout(done, 100))
      }
    }
    const [first, second] = await Promise.all([1, 2].map(async () => (await fetch(`http://127.0.0.1:${port}/api/about`)).text()))
    expect(first, output).toBe("about run 1")
    expect(second, output).toBe("about run 1")
  }, 60_000)
})
