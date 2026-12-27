import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { bundleEsmEntry } from "@vite-hub/internal/build/rolldown"
import { describe, expect, it } from "vitest"

import { tempRoot } from "./support/temp-root.ts"
import { createOptionalPackagesPlugin } from "../src/internal/vite-build.ts"

async function writePackage(rootDir: string, name: string, source: string, metadata: Record<string, unknown> = {}): Promise<void> {
  const directory = join(rootDir, "node_modules", name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, "package.json"), JSON.stringify({ name, type: "module", exports: { ".": { import: "./index.js", default: "./index.js" } }, ...metadata }))
  await writeFile(join(directory, "index.js"), source)
}

async function bundleEntry(rootDir: string, source: string): Promise<string> {
  await writeFile(join(rootDir, "entry.js"), source)
  const outfile = join(rootDir, "worker.mjs")
  await bundleEsmEntry(join(rootDir, "entry.js"), outfile, { platform: "neutral", plugins: [createOptionalPackagesPlugin(rootDir)], workingDir: rootDir })
  return outfile
}

async function writeOptionalPeerLoader(rootDir: string): Promise<void> {
  await writePackage(rootDir, "source-like", `export const loadClient = () => import("mcp-sdk-like/client/index.js")\n`, {
    peerDependencies: { "mcp-sdk-like": "^1.0.0" },
    peerDependenciesMeta: { "mcp-sdk-like": { optional: true } },
  })
}

async function bundleAgentLikeEntry(rootDir: string): Promise<{ loadKV: () => Promise<{ kv: string }> }> {
  await writePackage(rootDir, "agent-like", `export const loadKV = () => import("@vite-hub/kv")\n`)
  await writeFile(join(rootDir, "entry.js"), `export { loadKV } from "agent-like"\n`)
  const outfile = join(rootDir, "worker.mjs")
  await bundleEsmEntry(join(rootDir, "entry.js"), outfile, { platform: "neutral", plugins: [createOptionalPackagesPlugin(rootDir)], workingDir: rootDir })
  return await import(pathToFileURL(outfile).href) as { loadKV: () => Promise<{ kv: string }> }
}

describe("optional packages in Workflow bundles", () => {
  it.each([
    ["@vite-hub/connections", "drizzle-orm", "sql"],
    ["@vite-hub/env", "drizzle-orm", "sql"],
    ["@vite-hub/env", "vite", "loadEnv"],
  ])("bundles %s without %s while preserving lazy import errors", async (owner, peer, member) => {
    const rootDir = await tempRoot("vitehub-workflow-namespace-peer-", tmpdir())
    await writePackage(rootDir, owner, `
      import * as optional from "${peer}"
      export const value = optional.${member}
      export const load = () => import("${peer}")
    `, {
      peerDependencies: { [peer]: "*" },
      peerDependenciesMeta: { [peer]: { optional: true } },
    })

    const outfile = await bundleEntry(rootDir, `export { value, load } from "${owner}"`)
    const entry = await import(pathToFileURL(outfile).href) as { value: unknown, load: () => Promise<unknown> }
    expect(entry.value).toBeUndefined()
    await expect(entry.load()).rejects.toMatchObject({ code: "ERR_MODULE_NOT_FOUND" })
  })

  it("bundles a lazy @vite-hub/kv import that the app did not install, and fails only when it runs", async () => {
    const rootDir = await tempRoot("vitehub-workflow-optional-kv-", tmpdir())

    const { loadKV } = await bundleAgentLikeEntry(rootDir)

    await expect(loadKV()).rejects.toMatchObject({ code: "ERR_MODULE_NOT_FOUND", message: expect.stringContaining("@vite-hub/kv") })
  })

  it("bundles a lazy optional peer import that the app did not install, and fails only when it runs", async () => {
    const rootDir = await tempRoot("vitehub-workflow-optional-peer-", tmpdir())
    await writeOptionalPeerLoader(rootDir)

    const outfile = await bundleEntry(rootDir, `export { loadClient } from "source-like"\n`)
    const { loadClient } = await import(pathToFileURL(outfile).href) as { loadClient: () => Promise<unknown> }

    await expect(loadClient()).rejects.toMatchObject({ code: "ERR_MODULE_NOT_FOUND", message: expect.stringContaining("mcp-sdk-like/client/index.js") })
  })

  it("bundles a lazy optional peer import when the app installed the peer", async () => {
    const rootDir = await tempRoot("vitehub-workflow-installed-peer-", tmpdir())
    await writeOptionalPeerLoader(rootDir)
    const peerDirectory = join(rootDir, "node_modules", "mcp-sdk-like")
    await mkdir(join(peerDirectory, "client"), { recursive: true })
    await writeFile(join(peerDirectory, "package.json"), JSON.stringify({ name: "mcp-sdk-like", type: "module", exports: { "./client/index.js": "./client/index.js" } }))
    await writeFile(join(peerDirectory, "client", "index.js"), `export const client = "installed"\n`)

    const outfile = await bundleEntry(rootDir, `export { loadClient } from "source-like"\n`)
    const { loadClient } = await import(pathToFileURL(outfile).href) as { loadClient: () => Promise<{ client: string }> }

    await expect(loadClient()).resolves.toMatchObject({ client: "installed" })
  })

  it("keeps the build error of an installed optional peer that does not export the subpath", async () => {
    const rootDir = await tempRoot("vitehub-workflow-peer-without-subpath-", tmpdir())
    await writeOptionalPeerLoader(rootDir)
    await writePackage(rootDir, "mcp-sdk-like", `export const root = true\n`)

    await expect(bundleEntry(rootDir, `export { loadClient } from "source-like"\n`)).rejects.toThrow(/mcp-sdk-like\/client\/index\.js/)
  })

  it("still fails the build for a missing package that is not an optional peer", async () => {
    const rootDir = await tempRoot("vitehub-workflow-missing-package-", tmpdir())

    await expect(bundleEntry(rootDir, `export const load = () => import("not-installed")\n`)).rejects.toThrow(/Could not resolve 'not-installed'/)
  })

  it("bundles @vite-hub/kv when the app installed it", async () => {
    const rootDir = await tempRoot("vitehub-workflow-installed-kv-", tmpdir())
    await writePackage(rootDir, "@vite-hub/kv", `export const kv = "installed"\n`)

    const { loadKV } = await bundleAgentLikeEntry(rootDir)

    await expect(loadKV()).resolves.toMatchObject({ kv: "installed" })
  })
})
