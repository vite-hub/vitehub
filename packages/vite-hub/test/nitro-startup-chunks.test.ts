import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import type { NitroPluginConfig } from "nitro/vite"
import { createBuilder } from "vite"
import { expect, it } from "vitest"

import { vitehub } from "vite-hub"

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done))
  const address = server.address()
  await new Promise<void>(done => server.close(() => done()))
  if (!address || typeof address === "string") throw new TypeError("Expected a TCP address.")
  return address.port
}

async function startupSource(file: string, seen = new Set<string>()): Promise<string> {
  if (seen.has(file)) return ""
  seen.add(file)
  const source = await readFile(file, "utf8")
  const imports = [...source.matchAll(/^(?:import|export)\b[^;"']*?["'](\.{1,2}\/[^"']+)["']/gm)].map(match => match[1]!)
  const nested = await Promise.all(imports.map(path => startupSource(resolve(dirname(file), path), seen)))
  return source + nested.join("")
}

it.each(["server.mjs", "index.mjs"])("keeps a lazy package out of startup chunks with Nitro entry %s", async (nitroEntry) => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-startup-chunks-"))
  try {
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await writeFile(join(root, "index.html"), "<main>ok</main>\n")
    const vendor = join(root, "vendor/node_modules")
    await mkdir(join(vendor, "shared"), { recursive: true })
    await mkdir(join(vendor, "@adapter/lazy"), { recursive: true })
    await writeFile(join(vendor, "shared/index.js"), "export const shared = \"shared\"\n")
    await writeFile(join(vendor, "@adapter/lazy/index.js"), "import { shared } from \"../../shared/index.js\"\nexport const lazy = `LAZY_ONLY:${shared}`\n")
    await mkdir(join(root, "server/plugins"), { recursive: true })
    await mkdir(join(root, "server/routes"), { recursive: true })
    await writeFile(join(root, "server/plugins/shared.ts"), "import { shared } from \"../../vendor/node_modules/shared/index.js\"\nexport default () => { globalThis.sharedAtStartup = shared }\n")
    await writeFile(join(root, "server/routes/lazy.ts"), "export default async () => (await import(\"../../vendor/node_modules/@adapter/lazy/index.js\")).lazy\n")

    const nitro: NitroPluginConfig = nitroEntry === "index.mjs" ? {
      hooks: {
        "build:config": (_nitro, config) => {
          const bundler = config.rolldown ?? config.rollup
          if (!bundler) throw new Error("Expected a Vite server bundler.")
          const outputs = Array.isArray(bundler.output) ? bundler.output : [bundler.output ??= {}]
          for (const output of outputs) output.entryFileNames = nitroEntry
        },
      },
    } : {}
    const builder = await createBuilder({ logLevel: "silent", nitro, plugins: [vitehub({ host: "node" })], root })
    await builder.buildApp()

    const entry = join(root, ".output/server/index.mjs")
    const port = await freePort()
    const server = spawn(process.execPath, [entry], {
      env: { ...process.env, HOST: "127.0.0.1", NODE_ENV: "production", PORT: String(port) },
      stdio: "ignore",
    })
    try {
      const deadline = Date.now() + 20_000
      let response: Response | undefined
      while (!response) {
        response = await fetch(`http://127.0.0.1:${port}/lazy`).catch(async (error: unknown) => {
          if (server.exitCode !== null || Date.now() > deadline) throw error
          await new Promise(done => setTimeout(done, 100))
          return undefined
        })
      }
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("LAZY_ONLY:shared")
    }
    finally {
      server.kill()
    }

    const startup = await startupSource(join(root, ".output/server", nitroEntry))
    expect(startup).toContain("\"shared\"")
    expect(startup).not.toContain("LAZY_ONLY")
    const dockerfile = await readFile(join(root, ".output/Dockerfile"), "utf8")
    expect(dockerfile.includes("/app/.output/server/.compile-cache")).toBe(nitroEntry === "server.mjs")
  }
  finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 180_000)

it("keeps a package that loads on demand out of another lazy chunk when both import a dependency", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-lazy-chunks-"))
  try {
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await writeFile(join(root, "index.html"), "<main>ok</main>\n")
    const vendor = join(root, "vendor/node_modules")
    await mkdir(join(vendor, "shared"), { recursive: true })
    await mkdir(join(vendor, "@adapter/lazy"), { recursive: true })
    await writeFile(join(vendor, "shared/index.js"), "export const shared = \"SHARED\"\n")
    await writeFile(join(vendor, "@adapter/lazy/index.js"), "import { shared } from \"../../shared/index.js\"\nexport const lazy = `LAZY_ONLY:${shared}`\n")
    await mkdir(join(root, "server/routes"), { recursive: true })
    await writeFile(join(root, "server/routes/chat.ts"), "import { shared } from \"../../vendor/node_modules/shared/index.js\"\nexport default () => shared\n")
    await writeFile(join(root, "server/routes/adapter.ts"), "export default async () => (await import(\"../../vendor/node_modules/@adapter/lazy/index.js\")).lazy\n")

    const builder = await createBuilder({ logLevel: "silent", plugins: [vitehub({ host: "node" })], root })
    await builder.buildApp()

    const chat = await startupSource(join(root, ".output/server/_routes/chat.mjs"))
    expect(chat).toContain("\"SHARED\"")
    expect(chat).not.toContain("LAZY_ONLY")
  }
  finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 180_000)
