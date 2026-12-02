import { existsSync } from "node:fs"
import { execFile } from "node:child_process"
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { afterEach, describe, expect, it } from "vitest"
import { createDefaultCloudflareOutputRoot } from "@vite-hub/internal/build/cloudflare"

const tempDirs: string[] = []
const execFileAsync = promisify(execFile)
const kvBindingsFile = ".vitehub-kv-bindings.json"

async function createConsumerRoot() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-kv-vite-"))
  tempDirs.push(rootDir)

  await mkdir(join(rootDir, "node_modules", "@vite-hub"), { recursive: true })
  await symlink(resolve(import.meta.dirname, ".."), join(rootDir, "node_modules", "@vite-hub", "kv"), "dir")
  await mkdir(join(rootDir, "node_modules", "preserved-external"), { recursive: true })
  await writeFile(join(rootDir, "node_modules", "preserved-external", "package.json"), JSON.stringify({
    exports: "./index.js",
    name: "preserved-external",
    type: "module",
  }))
  await writeFile(join(rootDir, "node_modules", "preserved-external", "index.js"), "")
  await mkdir(join(rootDir, "src"), { recursive: true })
  await writeFile(join(rootDir, "package.json"), JSON.stringify({
    name: "vitehub-kv-vite-fixture",
    private: true,
    type: "module",
  }, null, 2))
  await writeFile(join(rootDir, "src", "worker.ts"), [
    `import { kv } from "@vite-hub/kv"`,
    `export { disposeKVStores } from "@vite-hub/kv"`,
    ``,
    `export default {`,
    `  async fetch() {`,
    `    const [writeError] = await kv.set("settings", { ok: true })`,
    `    if (writeError) throw writeError`,
    `    const [readError, settings] = await kv.get("settings")`,
    `    if (readError) throw readError`,
    `    return Response.json(settings)`,
    `  },`,
    `}`,
    ``,
  ].join("\n"))

  return rootDir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function readOutput(root: string): Promise<string> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .sort()
  return (await Promise.all(files.map(file => readFile(file, "utf8")))).join("\n")
}

describe("KV Vite output", () => {
  it("runs the bundled Upstash driver without a runtime SDK import", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    await writeFile(entry, `export { default } from "@vite-hub/kv/runtime/upstash-driver"`)
    const { build } = await import("vite")
    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: { output: { entryFileNames: "worker.js" } },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      root: rootDir,
      ssr: { noExternal: true },
    })

    await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict"
      import createDriver from "./dist/worker.js"

      const data = new Map()
      globalThis.fetch = async (_url, init) => {
        const [command, key, value] = JSON.parse(init.body)
        if (command === "set") {
          data.set(key, value)
          return Response.json({ result: "OK" })
        }
        assert.equal(command, "get")
        return Response.json({ result: data.get(key) })
      }
      const driver = createDriver({ driver: "upstash", base: "vitehub:kv:default", url: "https://example.com", token: "test", enableAutoPipelining: false })
      await driver.setItem("proof", "bundled")
      assert.equal(data.get("vitehub:kv:default:proof"), "bundled")
      assert.equal(await driver.getItem("proof"), "bundled")
      assert.equal(driver.dispose, undefined)
    `], { cwd: rootDir, env: { ...process.env, NODE_PATH: "" } })
  })

  it("loads the published runtime and lazy operation handler in Node", async () => {
    const rootDir = await createConsumerRoot()
    await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import assert from "node:assert/strict"
      import { disposeKVStores, kv } from "@vite-hub/kv"
      // Generated code imports the operations by file path. They are not a package export.
      const { kvOperations } = await import(${JSON.stringify(new URL("../dist/operations.js", import.meta.url).href)})

      try {
        const [writeError] = await kv.set("token", "123456")
        assert.ifError(writeError)
        const [readError, text] = await kv.get("token", { type: "text" })
        assert.ifError(readError)
        assert.equal(text, "123456")
        const get = kvOperations.find(operation => operation.name === "kv.get")
        // Loading the lazy handler works; operations require the generated config that this Node consumer omits.
        await assert.rejects(get.run({ key: "token" }), { code: "KV_DISABLED" })
      }
      finally {
        await disposeKVStores()
      }
    `], { cwd: rootDir })
  })

  it("keeps runtime chunks independent of the build-time Vite entry", async () => {
    const distDir = resolve(import.meta.dirname, "../dist")
    const files = (await readdir(distDir, { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.endsWith(".js"))
      .map(entry => join(entry.parentPath, entry.name))
    const buildEntryImports = (
      await Promise.all(
        files.map(async file => ({
          file,
          importsBuildEntry: (await readFile(file, "utf8")).includes('from "./vite.js"'),
        })),
      )
    )
      .filter(result => result.importsBuildEntry)
      .map(result => result.file.slice(distDir.length + 1))

    expect(buildEntryImports).toEqual([])
  })

  it("serializes provider output finalization after other post hooks", async () => {
    const plugin = (await import("../src/vite.ts")).hubKV()

    expect(plugin.enforce).toBe("post")
    expect(plugin.closeBundle).toMatchObject({ order: "post", sequential: true })
  })

  it("resolves its runtime files next to the built package entry", async () => {
    const { kvStorageDriver } = await import(new URL(`../${"dist"}/vite.js`, import.meta.url).href) as typeof import("../src/vite.ts")

    expect(kvStorageDriver).toBe(fileURLToPath(new URL("../dist/runtime/unstorage-driver.js", import.meta.url)))
    expect(existsSync(kvStorageDriver)).toBe(true)
  })

  it("runs an fs-lite server bundle without the optional Upstash peer", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await writeFile(entry, [
      `import "preserved-external"`,
      `import { kv } from "@vite-hub/kv"`,
      `export default async () => {`,
      `  const [error, value] = await kv.get("proof")`,
      `  if (error) throw error`,
      `  return value`,
      `}`,
      ``,
    ].join("\n"))

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: {
          external: ["preserved-external"],
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [
        hubKV({ base: join(rootDir, ".data", "kv"), driver: "fs-lite" }),
        {
          name: "missing-upstash-peer",
          resolveId(id) {
            if (id === "@upstash/redis") return "\0missing-upstash-peer"
          },
          load(id) {
            if (id === "\0missing-upstash-peer") return "export default {}"
          },
        },
      ],
      root: rootDir,
    })

    const output = await readOutput(join(rootDir, "dist"))
    // SAFETY: the fixture entry exports the tested async worker as its default export.
    const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as {
      default: () => Promise<unknown>
    }

    expect(output).toContain(`import "preserved-external"`)
    expect(output).not.toContain(`from "@upstash/redis"`)
    expect(output).toContain(`import("@vite-hub/kv/runtime/upstash-driver")`)
    expect(output).not.toContain("__vite-optional-peer-dep")
    expect(output).not.toContain(`from "unstorage/drivers/fs-lite"`)
    await expect(worker.default()).resolves.toBeNull()
  })

  it("bundles the unstorage driver over the app's Cloudflare KV store", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await writeFile(entry, [
      `import { kv } from "@vite-hub/kv"`,
      `import createKVStorageDriver from ${JSON.stringify(fileURLToPath(new URL("../dist/runtime/unstorage-driver.js", import.meta.url)))}`,
      `export default async () => {`,
      `  await createKVStorageDriver({ base: "nitro-cache" }).setItem("nitro:functions:stars.json", "{\\"value\\":42}", { ttl: 5 })`,
      `  const [error, value] = await kv.get("nitro-cache:nitro:functions:stars.json")`,
      `  if (error) throw error`,
      `  return value`,
      `}`,
      ``,
    ].join("\n"))

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: { input: entry, output: { entryFileNames: "worker.js" } },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "cloudflare", namespaceId: "namespace-id" })],
      root: rootDir,
    })

    const output = await readOutput(join(rootDir, "dist"))
    expect(output).not.toContain(`from "@vite-hub/kv"`)
    expect(output).not.toContain("#vitehub/kv/config")

    const puts: Array<{ key: string, options?: { expirationTtl?: number } }> = []
    const values = new Map<string, string>()
    const env = globalThis as { __env__?: unknown }
    env.__env__ = {
      KV: {
        delete: async (key: string) => { values.delete(key) },
        get: async (key: string) => values.get(key) ?? null,
        put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
          puts.push({ key, options })
          values.set(key, value)
        },
      },
    }
    try {
      // SAFETY: the fixture entry exports the tested async worker as its default export.
      const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as { default: () => Promise<unknown> }
      await expect(worker.default()).resolves.toEqual({ value: 42 })
    }
    finally {
      delete env.__env__
    }
    expect(puts).toMatchObject([{ key: "nitro-cache:nitro:functions:stars.json", options: { expirationTtl: 60 } }])
  })

  it("validates generated clear options and clears a named Workers binding by prefix", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const workersModule = join(rootDir, "src", "workers.mjs")
    const [{ build }, { hubKV }] = await Promise.all([import("vite"), import("../src/vite.ts")])
    await writeFile(entry, `export { kv } from '@vite-hub/kv'\n`)
    await writeFile(workersModule, `
      const values = new Set(['drafts:1', 'drafts-old:1'])
      export const env = { KV: {
        get: async (key) => values.has(key) ? 'true' : null,
        put: async (key) => { values.add(key) },
        delete: async (key) => { values.delete(key) },
        list: async ({ prefix = '' }) => ({
          keys: [...values].filter(key => key.startsWith(prefix)).map(name => ({ name })),
          list_complete: true,
        }),
      } }
    `)
    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: { input: entry, output: { entryFileNames: "worker.js" } },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "cloudflare", namespaceId: "namespace-id" })],
      root: rootDir,
    })

    await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import assert from 'node:assert/strict'
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'cloudflare:workers') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(workersModule).href)} }
          return nextResolve(specifier, context)
        },
      })
      const { kv } = await import('./dist/worker.js')
      const [error] = await kv.clear('drafts')
      assert.equal(error?.code, 'KV_INVALID_CLEAR_OPTIONS')
      assert.deepEqual(await kv.get('drafts:1'), [undefined, true])
      assert.deepEqual(await kv.get('drafts-old:1'), [undefined, true])
      assert.deepEqual(await kv.clear({ prefix: 'drafts:' }), [undefined, undefined])
      assert.deepEqual(await kv.list(), [undefined, { keys: ['drafts-old:1'] }])
    `], { cwd: rootDir })
  })

  it("returns KV_INVALID_KEY from a Cloudflare build before the binding sees the key", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const workersModule = join(rootDir, "src", "workers.mjs")
    const [{ build }, { hubKV }] = await Promise.all([import("vite"), import("../src/vite.ts")])
    await writeFile(entry, `export { kv } from '@vite-hub/kv'\n`)
    await writeFile(workersModule, `
      export const calls = []
      export const env = { KV: {
        get: async (key) => { calls.push(key); return null },
        put: async (key) => { calls.push(key) },
        delete: async (key) => { calls.push(key) },
        list: async () => ({ keys: [], list_complete: true }),
      } }
    `)
    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: { input: entry, output: { entryFileNames: "worker.js" } },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "cloudflare", namespaceId: "namespace-id" })],
      root: rootDir,
    })

    await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import assert from 'node:assert/strict'
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'cloudflare:workers') return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(workersModule).href)} }
          return nextResolve(specifier, context)
        },
      })
      const { calls } = await import('cloudflare:workers')
      const { kv } = await import('./dist/worker.js')
      const results = [
        await kv.get('a/../b'),
        await kv.has(''),
        await kv.delete('a:.:b'),
        await kv.set('a/../b', 1),
        await kv.getMany(['ok', 'a/../b']),
        await kv.setMany([{ key: 'ok', value: 1 }, { key: '..', value: 2 }]),
      ]
      for (const [error, data] of results) {
        assert.equal(error?.code, 'KV_INVALID_KEY')
        assert.equal(data, undefined)
      }
      assert.deepEqual(calls, [])
    `], { cwd: rootDir })
  })

  it("bundles selected runtime config into server output", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await appendFile(entry, [
      `export async function atomic() {`,
      `  return [await kv.getAndDelete("a"), await kv.increment("a"), await kv.setIfAbsent("a", 1), await kv.lock("a").run(async () => 1)]`,
      `}`,
      ``,
    ].join("\n"))

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({
        binding: "KV_CUSTOM",
        driver: "cloudflare",
        namespaceId: "namespace-id",
      })],
      root: rootDir,
    })

    const output = await readOutput(join(rootDir, "dist"))

    expect(output).not.toContain(`from "@vite-hub/kv"`)
    expect(output).not.toContain(`from "unstorage`)
    expect(output).not.toContain("#vitehub/kv/config")
    expect(output).not.toContain("@upstash/redis")
    expect(output).toContain("cloudflare-kv-binding")
    expect(output).toContain("KV_STORE_NOT_FOUND")
    expect(output).toContain("KV_UNSUPPORTED_OPERATION")
    expect(output).toContain("KV_INVALID_LIMIT")
    expect(output).toContain("KV_CUSTOM")
    // SAFETY: The fixture entry exports the atomic operations of the generated Cloudflare runtime.
    const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as { atomic: () => Promise<unknown[]> }
    const unsupported = (operation: string) => [expect.objectContaining({ code: "KV_UNSUPPORTED_OPERATION", message: expect.stringContaining(`kv.${operation}() needs`) }), undefined]
    expect(await worker.atomic()).toEqual([unsupported("getAndDelete"), unsupported("increment"), unsupported("setIfAbsent"), unsupported("lock")])
  })

  it("exports driver lookup from the generated Cloudflare runtime without opening a binding", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await writeFile(entry, 'export { getKVStoreDriver } from "@vite-hub/kv"\n')

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: { output: { entryFileNames: "worker.js" } },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ stores: {
        default: { driver: "cloudflare", namespaceId: "default-id" },
        sessions: { driver: "cloudflare", namespaceId: "sessions-id" },
      } })],
      root: rootDir,
    })

    // SAFETY: The fixture re-exports this public API from the generated runtime.
    const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as {
      getKVStoreDriver: (name?: string) => Promise<string>
    }
    await expect(worker.getKVStoreDriver()).resolves.toBe("cloudflare")
    await expect(worker.getKVStoreDriver("sessions")).resolves.toBe("cloudflare")
    for (const name of ["missing", "constructor"]) {
      await expect(worker.getKVStoreDriver(name)).rejects.toMatchObject({
        code: "KV_STORE_NOT_FOUND",
        message: `The KV store "${name}" is not configured.`,
      })
    }
  })

  it("rejects inherited store names in the generated Cloudflare runtime", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await writeFile(entry, [
      `import { kv } from "@vite-hub/kv"`,
      `export async function run() {`,
      `  return kv.store("constructor").get("missing")`,
      `}`,
      ``,
    ].join("\n"))

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "cloudflare", namespaceId: "namespace-id" })],
      root: rootDir,
    })

    // SAFETY: The fixture exports the generated KV runtime operation used by this regression.
    const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as {
      run: () => Promise<unknown>
    }
    await expect(worker.run()).rejects.toMatchObject({
      code: "KV_STORE_NOT_FOUND",
      message: 'The KV store "constructor" is not configured.',
    })
  })

  it("returns read-only handles from the generated Cloudflare runtime", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await writeFile(entry, [
      `import { kv } from "@vite-hub/kv"`,
      `export const reader = kv.store("default", { mode: "read" })`,
      `export const writer = kv.store("default")`,
      `export function badMode(mode) { return kv.store("default", { mode }) }`,
      ``,
    ].join("\n"))

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "cloudflare", namespaceId: "namespace-id" })],
      root: rootDir,
    })

    // SAFETY: The fixture exports the generated KV runtime handles used by this regression.
    const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as {
      badMode: (mode: unknown) => unknown
      reader: object
      writer: object
    }
    expect(Object.keys(worker.reader).sort()).toEqual(["get", "getMany", "has", "list"])
    expect("set" in worker.writer).toBe(true)
    for (const mode of ["readonly", null]) {
      expect(() => worker.badMode(mode)).toThrow(expect.objectContaining({ code: "KV_INVALID_STORE_MODE" }))
    }
  })

  it("bundles generated config into the dev inspection runtime", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])
    await writeFile(entry, `export { listKVDevStores } from ${JSON.stringify(fileURLToPath(new URL("../src/runtime/operations.ts", import.meta.url)))}`)

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ binding: "KV_CUSTOM", driver: "cloudflare", namespaceId: "namespace-id" })],
      root: rootDir,
    })

    const output = await readOutput(join(rootDir, "dist"))
    // SAFETY: The fixture entry exports the real operations runtime's listKVDevStores function.
    const worker = await import(pathToFileURL(join(rootDir, "dist", "worker.js")).href) as {
      listKVDevStores: () => Array<{ driver: string, name: string }>
    }

    expect(output).not.toMatch(/import\(["']#vitehub\/kv\/config["']\)/)
    expect(worker.listKVDevStores()).toEqual([{ driver: "cloudflare", name: "default" }])
  })

  it("merges configured Cloudflare KV namespaces into provider output", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareOutputRoot, { recursive: true })
    await writeFile(join(cloudflareOutputRoot, "wrangler.json"), `${JSON.stringify({
      d1_databases: [{ binding: "DB", database_id: "database-id", database_name: "app" }],
      kv_namespaces: [{ binding: "OLD", id: "old-namespace" }],
      triggers: { crons: ["0 0 * * *"] },
    }, null, 2)}\n`, "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({
        binding: "SETTINGS",
        driver: "cloudflare",
        namespaceId: "11111111111111111111111111111111",
      })],
      root: rootDir,
    })

    const wranglerContents = await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8")
    const wrangler = JSON.parse(wranglerContents)

    expect(existsSync(join(cloudflareOutputRoot, "index.js"))).toBe(false)
    const expected = {
      d1_databases: [{ binding: "DB", database_id: "database-id", database_name: "app" }],
      triggers: { crons: ["0 0 * * *"] },
      kv_namespaces: [
        { binding: "OLD", id: "old-namespace" },
        { binding: "SETTINGS", id: "11111111111111111111111111111111" },
      ],
    }
    expect(wrangler).toEqual(expected)
    expect(wranglerContents).toBe(`${JSON.stringify(expected, null, 2)}\n`)
  })

  it("reads a provisioned Cloudflare KV namespace id into provider output", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(join(rootDir, ".vitehub"), { recursive: true })
    await writeFile(join(rootDir, ".vitehub", "provision.json"), `${JSON.stringify({
      cloudflare: { kv: { default: "22222222222222222222222222222222" } },
    })}\n`, "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({
        binding: "SETTINGS",
        driver: "cloudflare",
        namespaceName: "app-settings",
      })],
      root: rootDir,
    })

    const wrangler = JSON.parse(await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8"))
    expect(wrangler.kv_namespaces).toEqual([{ binding: "SETTINGS", id: "22222222222222222222222222222222" }])
  })

  it("preserves sibling Cloudflare provider output from closeBundle hooks", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [
        {
          name: "late-cloudflare-provider-output",
          closeBundle: {
            order: "post",
            async handler() {
              await new Promise(resolve => setTimeout(resolve, 10))
              await mkdir(cloudflareOutputRoot, { recursive: true })
              await writeFile(join(cloudflareOutputRoot, "wrangler.json"), `${JSON.stringify({
                d1_databases: [{ binding: "DB", database_id: "database-id", database_name: "app" }],
                kv_namespaces: [{ binding: "MANUAL", id: "manual-namespace" }],
              }, null, 2)}\n`, "utf8")
            },
          },
        },
        hubKV({
          binding: "SETTINGS",
          driver: "cloudflare",
          namespaceId: "22222222222222222222222222222222",
        }),
      ],
      root: rootDir,
    })

    const wrangler = JSON.parse(await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8"))

    expect(wrangler).toEqual({
      d1_databases: [{ binding: "DB", database_id: "database-id", database_name: "app" }],
      kv_namespaces: [
        { binding: "MANUAL", id: "manual-namespace" },
        { binding: "SETTINGS", id: "22222222222222222222222222222222" },
      ],
    })
  })

  it("leaves existing Cloudflare KV namespaces alone without a Cloudflare KV contribution", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareOutputRoot, { recursive: true })
    await writeFile(join(cloudflareOutputRoot, "wrangler.json"), `${JSON.stringify({
      kv_namespaces: [{ binding: "MANUAL", id: "manual-namespace" }],
      triggers: { crons: ["0 0 * * *"] },
    }, null, 2)}\n`, "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "fs-lite" })],
      root: rootDir,
    })

    const wrangler = JSON.parse(await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8"))

    expect(wrangler).toEqual({
      kv_namespaces: [{ binding: "MANUAL", id: "manual-namespace" }],
      triggers: { crons: ["0 0 * * *"] },
    })
  })

  it("does not parse Cloudflare output without a KV ownership file", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareOutputRoot, { recursive: true })
    await writeFile(join(cloudflareOutputRoot, "wrangler.json"), "not-json\n", "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "fs-lite" })],
      root: rootDir,
    })

    await expect(readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8")).resolves.toBe("not-json\n")
  })

  it("replaces stale generated Cloudflare KV namespaces without deleting manual bindings", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareOutputRoot, { recursive: true })
    await writeFile(join(cloudflareOutputRoot, "wrangler.json"), `${JSON.stringify({
      kv_namespaces: [
        { binding: "MANUAL", id: "manual-namespace" },
        { binding: "OLD", id: "old-namespace" },
      ],
    }, null, 2)}\n`, "utf8")
    await writeFile(join(cloudflareOutputRoot, kvBindingsFile), `${JSON.stringify(["OLD"], null, 2)}\n`, "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({
        binding: "NEW",
        driver: "cloudflare",
        namespaceId: "new-namespace",
      })],
      root: rootDir,
    })

    const wrangler = JSON.parse(await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8"))

    expect(wrangler.kv_namespaces).toEqual([
      { binding: "MANUAL", id: "manual-namespace" },
      { binding: "NEW", id: "new-namespace" },
    ])
    await expect(readFile(join(cloudflareOutputRoot, kvBindingsFile), "utf8")).resolves.toBe('[\n  "NEW"\n]\n')
  })

  it("removes stale generated Cloudflare KV namespaces when KV stops contributing", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareOutputRoot, { recursive: true })
    await writeFile(join(cloudflareOutputRoot, "wrangler.json"), `${JSON.stringify({
      kv_namespaces: [
        { binding: "MANUAL", id: "manual-namespace" },
        { binding: "OLD", id: "old-namespace" },
      ],
    }, null, 2)}\n`, "utf8")
    await writeFile(join(cloudflareOutputRoot, kvBindingsFile), `${JSON.stringify(["OLD"], null, 2)}\n`, "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    await build({
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [hubKV({ driver: "fs-lite" })],
      root: rootDir,
    })

    const wrangler = JSON.parse(await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8"))

    expect(wrangler.kv_namespaces).toEqual([{ binding: "MANUAL", id: "manual-namespace" }])
    expect(existsSync(join(cloudflareOutputRoot, kvBindingsFile))).toBe(false)
  })

  it("retains a manually configured Nitro namespace during stale cleanup", async () => {
    const rootDir = await createConsumerRoot()
    const entry = join(rootDir, "src", "worker.ts")
    const cloudflareOutputRoot = createDefaultCloudflareOutputRoot(rootDir)
    await mkdir(cloudflareOutputRoot, { recursive: true })
    await writeFile(join(cloudflareOutputRoot, "wrangler.json"), `${JSON.stringify({
      kv_namespaces: [{ binding: "KV", id: "manual-namespace" }],
    }, null, 2)}\n`, "utf8")
    await writeFile(join(cloudflareOutputRoot, kvBindingsFile), `${JSON.stringify(["KV"], null, 2)}\n`, "utf8")
    const [{ build }, { hubKV }] = await Promise.all([
      import("vite"),
      import("../src/vite.ts"),
    ])

    const nitroConfig = {
      appType: "custom",
      build: {
        emptyOutDir: false,
        outDir: "dist",
        rolldownOptions: {
          input: entry,
          output: { entryFileNames: "worker.js" },
        },
        ssr: entry,
      },
      configFile: false,
      logLevel: "silent",
      nitro: {
        cloudflare: {
          wrangler: {
            kv_namespaces: [
              { binding: "KV", experimental_remote: true, id: "manual-namespace", preview_id: "preview-namespace", staging_id: undefined },
              { binding: "INVALID", experimental_remote: "yes", id: 42, preview_id: 42 },
            ],
          },
        },
      },
      plugins: [hubKV({ driver: "fs-lite" })],
      root: rootDir,
    }
    // SAFETY: Vite preserves provider-owned Nitro configuration as an open custom field.
    await build(nitroConfig as Parameters<typeof build>[0])

    const wrangler = JSON.parse(await readFile(join(cloudflareOutputRoot, "wrangler.json"), "utf8"))
    expect(wrangler.kv_namespaces).toEqual([
      { binding: "KV", experimental_remote: true, id: "manual-namespace", preview_id: "preview-namespace" },
    ])
    expect(existsSync(join(cloudflareOutputRoot, kvBindingsFile))).toBe(false)
  })
})

describe("KV source type visibility", () => {
  it("typechecks source consumers that resolve @vite-hub/kv to package source", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-kv-source-types-"))
    tempDirs.push(rootDir)
    await mkdir(join(rootDir, "src"), { recursive: true })
    await writeFile(join(rootDir, "package.json"), JSON.stringify({ type: "module" }))
    await writeFile(join(rootDir, "src", "consumer.ts"), [
      `import { kv } from "@vite-hub/kv"`,
      ``,
      `const [error] = await kv.get("settings")`,
      `if (error) throw error`,
      ``,
    ].join("\n"))

    const repoRoot = resolve(import.meta.dirname, "../../..")
    await writeFile(join(rootDir, "tsconfig.json"), JSON.stringify({
      extends: join(repoRoot, "tsconfig.json"),
      compilerOptions: {
        paths: {
          "@vite-hub/internal/*": [join(repoRoot, "packages/internal/src/*.ts")],
          "@vite-hub/kv": [join(repoRoot, "packages/kv/src/index.ts")],
        },
        typeRoots: [join(repoRoot, "node_modules", "@types")],
      },
      files: ["src/consumer.ts"],
    }, null, 2))

    try {
      await execFileAsync(process.execPath, [join(repoRoot, "test/package-typecheck.mjs"), "--noEmit", "-p", join(rootDir, "tsconfig.json")])
    }
    catch (error) {
      // SAFETY: execFileAsync rejects with the child process stdout and stderr fields used for diagnostics here.
      const output = (error as { stderr?: string, stdout?: string }).stdout || (error as { stderr?: string, stdout?: string }).stderr
      throw new Error(output)
    }
  }, 20_000)
})
