import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resolveConfig } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { VITEHUB_DEPLOYMENT_HOST, VITEHUB_FEATURES, VITEHUB_NITRO_SCAN_DIRS } from "@vite-hub/internal/build/vite"

import { getCloudflareRateLimitBindingName } from "../src/integrations/cloudflare.ts"
import { hubRateLimit, inspectRateLimitDefinitions } from "../src/vite.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

function runBuildEnd(plugin: ReturnType<typeof hubRateLimit>): void {
  // doctor-disable-next-line typescript/evidence/no-chained-type-assertions
  ;(plugin.buildEnd as unknown as () => void)()
}

async function runBuildStart(plugin: ReturnType<typeof hubRateLimit>): Promise<void> {
  await (plugin.buildStart as () => Promise<void>)()
}

async function writeCloudflareDeclaration(root: string): Promise<void> {
  await writeFile(join(root, "upload.ts"), [
    'import { requireRateLimit } from "@vite-hub/rate-limit"',
    "export async function upload(event) {",
    '  await requireRateLimit(event, "upload", { enforcement: "best-effort", limit: 10, window: "1m" })',
    "}",
    "",
  ].join("\n"))
}

describe("hubRateLimit", () => {
  it.each(['{"schemaVersion":2,"rateLimits":[', '{"schemaVersion":2,"rateLimits":[null]}'])("ignores a malformed optional manifest: %s", async (manifest) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-inspect-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    await mkdir(join(root, ".vitehub/rate-limit"), { recursive: true })
    await writeFile(join(root, ".vitehub/rate-limit/manifest.json"), manifest)
    const definitions = inspectRateLimitDefinitions({ projectRoot: root, rootDir: root })
    expect(definitions.map(definition => definition.name)).toEqual(["upload"])
    expect(definitions[0]?.fields).not.toContainEqual(expect.objectContaining({ label: "Counter" }))
  })

  it("uses the active Nuxt server directories and extra scan directories for output and inspection", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-layers-"))
    roots.push(workspace)
    const root = join(workspace, "app")
    const layer = join(workspace, "layer/backend")
    const server = join(root, "api")
    const extra = join(workspace, "rules")
    for (const directory of [server, layer, extra]) await mkdir(directory, { recursive: true })
    await writeFile(join(root, "package.json"), "{}")
    await writeCloudflareDeclaration(layer)
    await writeFile(join(server, "job.ts"), 'import { useRateLimit } from "vite-hub/rate-limit"\nuseRateLimit("upload")')
    await writeFile(join(extra, "share.ts"), 'import { useRateLimit } from "vite-hub/rate-limit"\nuseRateLimit("share", { limit: 1, window: "1m" })')
    const plugin = hubRateLimit({ driver: "memory", scanDirs: ["../rules", server] })
    const input = { configFile: false as const, plugins: [plugin], root, [VITEHUB_NITRO_SCAN_DIRS]: [server, layer] }
    const config = await resolveConfig(input, "serve")
    const names = ["share", "upload"]
    const manifest = JSON.parse(await readFile(join(root, ".vitehub/rate-limit/manifest.json"), "utf8"))
    expect(manifest.rateLimits.map(({ name }: { name: string }) => name)).toEqual(names)
    const inspection = await plugin.api.getInspectionOptions(config)
    expect(inspectRateLimitDefinitions({ projectRoot: root, ...inspection }).map(entry => entry.name)).toEqual(names)
  })

  it("writes generated files at the project root when Vite runs from app/", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-project-root-"))
    roots.push(root)
    await mkdir(join(root, "app"), { recursive: true })
    await writeFile(join(root, "package.json"), "{}")
    const plugin = hubRateLimit({ driver: "memory" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({
      build: { outDir: "dist" },
      command: "serve",
      plugins: [],
      resolve: { alias: [] },
      root: join(root, "app"),
    } as never)

    await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain("setRateLimitRuntimeConfig")
    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8")).resolves.toContain('"schemaVersion"')
    await expect(readFile(join(root, "app", ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("passes the KV store to the kv provider at boot", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-kv-"))
    roots.push(root)
    await writeFile(join(root, "package.json"), "{}")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ kvImport: "vite-hub/kv", driver: "kv" } as Parameters<typeof hubRateLimit>[0])
    const warn = vi.fn()
    const kvPlugin = { api: { getConfig: () => ({ kv: { store: { driver: "redis" } } }) }, name: "@vite-hub/kv/vite" }
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ build: { outDir: "dist" }, command: "build", logger: { warn }, plugins: [kvPlugin], resolve: { alias: [] }, root } as never)

    const generated = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(generated).toContain('import { getKVStoreDriver, kv } from "vite-hub/kv"')
    expect(generated).toContain("if (import.meta.prerender) return setRateLimitRuntimeConfig({ driver: 'memory', policies: config.policies }, undefined, true)")
    expect(generated).toContain("setRateLimitRuntimeConfig(config, { driver: () => getKVStoreDriver(), storage: kv, store: 'default' })")
    expect(generated).toContain("resolveRateLimitDriver()")
    const manifest = JSON.parse(await readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8"))
    expect(manifest.rateLimits).toEqual([{ capabilities: expect.objectContaining({ cost: true }), driver: "kv", enforcement: "strict", name: "upload", rejectedAttempts: "counted", scope: "global" }])
    expect(warn).not.toHaveBeenCalled()
  })

  it.each(["fs-lite", "redis", "database", "upstash"])("reports the effective guarantees for KV driver %s when ViteHub selected kv", async (driver) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-kv-manifest-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const warn = vi.fn()
    const kvPlugin = { api: { getConfig: () => ({ kv: { store: { driver } } }) }, name: "@vite-hub/kv/vite" }
    const plugin = hubRateLimit({ memoryFallback: true, driver: "kv" } as Parameters<typeof hubRateLimit>[0])
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", logger: { warn }, plugins: [kvPlugin], root } as never)
    const manifest = JSON.parse(await readFile(join(root, ".vitehub/rate-limit/manifest.json"), "utf8"))
    const shared = driver !== "fs-lite"
    expect(manifest.rateLimits).toEqual([{
      capabilities: expect.objectContaining({ cost: true }), driver: shared ? "kv" : "memory", enforcement: "strict", name: "upload", rejectedAttempts: shared ? "counted" : "not-counted", scope: shared ? "global" : "process",
    }])
    await runBuildStart(plugin)
    await runBuildStart(plugin)
    expect(warn).toHaveBeenCalledTimes(shared ? 0 : 1)
    if (!shared) {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("because the KV store uses fs-lite"))
      expect(warn).toHaveBeenCalledWith(expect.not.stringContaining("Enable KV"))
    }
  })

  it("refreshes KV guarantees after Database resolves without an early memory warning", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-kv-final-manifest-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const warn = vi.fn()
    let driver = "fs-lite"
    const kvPlugin = { api: { getConfig: () => ({ kv: { store: { driver } } }) }, name: "@vite-hub/kv/vite" }
    const plugin = hubRateLimit({ driver: "kv" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", logger: { warn }, plugins: [kvPlugin], root } as never)
    expect(warn).not.toHaveBeenCalled()
    driver = "database"
    await runBuildStart(plugin)
    const manifest = JSON.parse(await readFile(join(root, ".vitehub/rate-limit/manifest.json"), "utf8"))
    expect(manifest.rateLimits).toEqual([{
      capabilities: expect.objectContaining({ cost: true }), driver: "kv", enforcement: "strict", name: "upload", rejectedAttempts: "counted", scope: "global",
    }])
    expect(warn).not.toHaveBeenCalled()
  })

  it("fails a build with an explicit kv provider on a KV store that cannot share counts", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-kv-explicit-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const kvPlugin = { api: { getConfig: () => ({ kv: { store: { driver: "fs-lite" } } }) }, name: "@vite-hub/kv/vite" }
    const plugin = hubRateLimit({ driver: "kv" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", logger: { warn: vi.fn() }, plugins: [kvPlugin], root } as never)

    await expect(runBuildStart(plugin)).rejects.toMatchObject({
      code: "RATE_LIMIT_KV_STORE_UNSUPPORTED",
      message: expect.stringContaining("the default KV store uses fs-lite, which has no shared atomic increment"),
    })
  })

  it("lets an explicit kv driver count in memory in `vite dev`", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-kv-dev-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const kvPlugin = { api: { getConfig: () => ({ kv: { store: { driver: "fs-lite" } } }) }, name: "@vite-hub/kv/vite" }
    const plugin = hubRateLimit({ driver: "kv" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "serve", logger: { warn: vi.fn() }, plugins: [kvPlugin], root } as never)

    await expect(runBuildStart(plugin)).resolves.toBeUndefined()
    expect(await readFile(join(root, ".vitehub/nitro/rate-limit/plugin.ts"), "utf8")).toContain('const config = {"driver":"kv"')
  })

  it("fails a build that counts a strict Rate Limit in memory, and accepts it in `vite dev`", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-memory-strict-"))
    roots.push(root)
    await writeFile(join(root, "login.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "login", { enforcement: "strict", limit: 5, window: "1m" })\n')
    const resolve = (command: "build" | "serve") => (hubRateLimit({ driver: "memory" }).configResolved as (config: unknown) => Promise<void>)({ command, logger: { warn: vi.fn() }, plugins: [], root } as never)

    await expect(resolve("build")).rejects.toMatchObject({ code: "RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED", message: expect.stringContaining('Rate Limit "login" requires strict enforcement') })
    await expect(resolve("serve")).resolves.toBeUndefined()
  })

  it("warns when a build counts declared Rate Limits in memory", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-memory-build-"))
    roots.push(root)
    await writeFile(join(root, "package.json"), "{}")
    const warn = vi.fn()
    const configResolved = (plugin: ReturnType<typeof hubRateLimit>) => (plugin.configResolved as (config: unknown) => Promise<void>)({ build: { outDir: "dist" }, command: "build", logger: { warn }, plugins: [], resolve: { alias: [] }, root } as never)

    await configResolved(hubRateLimit({ driver: "memory" }))
    expect(warn).not.toHaveBeenCalled()
    await writeCloudflareDeclaration(root)
    await configResolved(hubRateLimit({ driver: "memory" }))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("counts requests in the memory of each server process"))
    const hints = JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8"))
    expect(hints).toMatchObject({ version: 1, command: "build", hints: [{ code: "RATE_LIMIT_MEMORY_PER_PROCESS", docs: "https://vitehub.dev/docs/rate-limit/diagnostics/rate_limit_memory_per_process" }] })
    expect(hints.hints[0].fix).toContain("rateLimit.driver")

    await rm(join(root, "upload.ts"))
    await configResolved(hubRateLimit({ driver: "memory" }))
    expect(JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8")).hints).toEqual([])
  })

  it("fails configuration for conflicting policies with the same ID", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-conflicting-policies-"))
    roots.push(root)
    await writeFile(join(root, "first.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 1, window: "1m" })\n')
    await writeFile(join(root, "second.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 2, window: "1m" })\n')
    const plugin = hubRateLimit({ driver: "memory" })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "serve" }) => void

    expect(() => config({ root }, { command: "serve" }))
      .toThrow(/Conflicting Rate Limit policies[\s\S]*first\.ts:2:1[\s\S]*second\.ts:2:1/)
  })

  it("composes discovered Rate Limits into a Nitro Cloudflare Worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-cloudflare-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => void
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
    const userConfig = {
      nitro: {
        cloudflare: { wrangler: { ratelimits: [{ name: "MANUAL", namespace_id: "9", simple: { limit: 1, period: 10 } }] } },
        preset: "cloudflare-module",
      },
      root,
    }

    expect(await config(userConfig, { command: "build" })).toBeUndefined()
    expect(userConfig.nitro).toMatchObject({
      cloudflare: {
        wrangler: {
          ratelimits: [
            { name: "MANUAL" },
            { name: getCloudflareRateLimitBindingName("upload"), simple: { limit: 10, period: 60 } },
          ],
        },
      },
    })

    const resolvedConfig = { ...userConfig, build: { outDir: "dist" }, command: "build", plugins: [{ name: "nitro:main" }], resolve: { alias: [] } }
    await configResolved(resolvedConfig as never)
    expect(resolvedConfig.nitro.cloudflare.wrangler.ratelimits).toHaveLength(2)
    runBuildEnd(plugin)
    await expect(access(join(root, "dist"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("requires a namespace for discovered Nitro Cloudflare Rate Limits", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-namespace-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding" })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => unknown

    expect(() => config({ nitro: { preset: "cloudflare-module" }, root }, { command: "build" })).toThrow("requires rateLimit.namespace")
  })

  it("composes after a Cloudflare Nitro preset resolves late", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-late-preset-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test", projectRoot: "." })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => unknown
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>

    expect(() => config({ nitro: {}, root }, { command: "build" })).not.toThrow()
    const resolvedConfig = {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare_module" },
      plugins: [{ name: "nitro:main" }],
      resolve: { alias: [] },
      root,
    }
    await configResolved(resolvedConfig as never)
    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [
      expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") }),
    ])
  })

  it("does not compose bindings for memory or non-Cloudflare Nitro builds", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-other-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const memoryPlugin = hubRateLimit({ driver: "memory" })
    const memoryConfig = (typeof memoryPlugin.config === "function" ? memoryPlugin.config : memoryPlugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => void
    const memoryUserConfig = { nitro: { preset: "cloudflare-module" }, root }
    memoryConfig(memoryUserConfig, { command: "build" })
    expect(memoryUserConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")

    const vercelPlugin = hubRateLimit({ namespace: "vite-test", driver: "cloudflare-binding" })
    const vercelConfig = (typeof vercelPlugin.config === "function" ? vercelPlugin.config : vercelPlugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => void
    const vercelUserConfig = { nitro: { preset: "vercel" }, root }
    vercelConfig(vercelUserConfig, { command: "build" })
    expect(vercelUserConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")
  })

  it.each(["NITRO_PRESET", "SERVER_PRESET", "VITEHUB_HOST"])("composes Nitro hosting selected by %s", async (environmentVariable) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-cloudflare-env-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    const previousHosting = process.env[environmentVariable]
    process.env[environmentVariable] = "cloudflare"
    try {
      const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
      const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => unknown
      const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
      const userConfig = { nitro: {}, root }

      config(userConfig, { command: "build" })
      await configResolved({ ...userConfig, build: { outDir: "dist" }, command: "build", plugins: [{ name: "nitro:main" }], resolve: { alias: [] } } as never)
      expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [
        expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") }),
      ])
      runBuildEnd(plugin)

      await expect(access(join(root, "dist"))).rejects.toMatchObject({ code: "ENOENT" })
    }
    finally {
      if (previousHosting === undefined) delete process.env[environmentVariable]
      else process.env[environmentVariable] = previousHosting
    }
  })

  it("rejects Nitro Rate Limit declarations generated after config resolution", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-late-declaration-"))
    roots.push(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => unknown
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
    const userConfig = { nitro: { preset: "cloudflare-module" }, root }

    config(userConfig, { command: "build" })
    await configResolved({ ...userConfig, build: { outDir: "dist" }, command: "build", plugins: [{ name: "nitro:main" }], resolve: { alias: [] } } as never)
    await writeCloudflareDeclaration(root)

    expect(() => runBuildEnd(plugin)).toThrow("changed after config resolution")
  })

  it("registers provider runtime without global request middleware", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-vite-"))
    roots.push(root)
    const plugin = hubRateLimit({ namespace: "vite-test", projectRoot: ".", driver: "cloudflare-binding" })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>) => unknown
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
    const userConfig = {
      nitro: {
        handlers: [{ handler: "server/middleware.ts", middleware: true, route: "/**" }],
        plugins: ["server/plugin.ts"],
      },
      [VITEHUB_FEATURES]: { rateLimit: { projectRoot: ".", driver: "memory" } },
      root,
    }
    expect(await config(userConfig)).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        handlers: [
          { handler: "server/middleware.ts", middleware: true, route: "/**" },
        ],
        plugins: [join(root, ".vitehub/nitro/rate-limit/plugin.ts"), "server/plugin.ts"],
      },
    })

    await configResolved({
      build: { outDir: "dist" },
      command: "build",
      nitro: userConfig.nitro,
      plugins: [],
      [VITEHUB_FEATURES]: userConfig[VITEHUB_FEATURES],
      resolve: { alias: [] },
      root,
    } as never)

    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain('const config = {"driver":"memory"')
  })

  it("imports its runtime by file path, not through a package export", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-runtime-path-"))
    roots.push(root)
    const plugin = hubRateLimit()
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
    await configResolved({
      build: { outDir: "dist" },
      command: "serve",
      plugins: [],
      resolve: { alias: [] },
      root,
    } as never)
    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain(`from ${JSON.stringify(join(import.meta.dirname, "../dist/runtime.js"))}`)
    expect(installer).not.toContain("@vite-hub/rate-limit/runtime")
  })

  it("leaves operation RPC installation to the root integration", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-operations-"))
    roots.push(root)
    const plugin = hubRateLimit()
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" | "serve" }) => unknown
    const serveConfig: Record<string, unknown> = { nitro: { baseURL: "/app/" }, root, plugins: [plugin, { name: "vite-hub/dependencies" }] }
    expect(await config(serveConfig, { command: "serve" })).toBeUndefined()
    expect(serveConfig.nitro).toMatchObject({ baseURL: "/app/", handlers: [] })

    await (plugin.configResolved as (config: unknown) => Promise<void>)({ build: { outDir: "dist" }, command: "serve", plugins: [], resolve: { alias: [] }, root } as never)
  })

  it("contributes the rate-limit operations", () => {
    expect(hubRateLimit().vitehub.operations).toEqual([expect.objectContaining({ export: "rateLimitOperations", module: join(import.meta.dirname, "../dist/operations.js") })])
  })

  it("contributes the `vitehub rate-limit` CLI commands", async () => {
    const cli = hubRateLimit().vitehub.cli
    const contributor = typeof cli === "function" ? await cli() : cli
    expect(contributor?.namespaces.map(namespace => [namespace.name, namespace.features.map(feature => feature.name)])).toEqual([["rate-limit", ["peek", "reset"]]])
  })

  it("fails automatic hosted fallback where no native driver exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-netlify-"))
    roots.push(root)
    const previousHosting = process.env.VITEHUB_HOST
    process.env.VITEHUB_HOST = "netlify"
    try {
      const plugin = hubRateLimit()
      const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
      await expect(configResolved({
        build: { outDir: "dist" },
        command: "build",
        plugins: [],
        resolve: { alias: [] },
        root,
      } as never)).rejects.toThrow("no native netlify driver")
    }
    finally {
      if (previousHosting === undefined) delete process.env.VITEHUB_HOST
      else process.env.VITEHUB_HOST = previousHosting
    }
  })

  it("counts in KV on Vercel and fails when the app has no KV store", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-vercel-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    vi.stubEnv("VITEHUB_HOST", "vercel")
    try {
      const upstash = { api: { getConfig: () => ({ kv: { store: { driver: "upstash" } } }) }, name: "@vite-hub/kv/vite" }
      const plugin = hubRateLimit()
      await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", logger: { warn: vi.fn() }, plugins: [upstash], root } as never)
      await runBuildStart(plugin)
      const manifest = JSON.parse(await readFile(join(root, ".vitehub/rate-limit/manifest.json"), "utf8"))
      expect(manifest.rateLimits).toEqual([expect.objectContaining({ driver: "kv" })])

      const withoutKV = hubRateLimit()
      await (withoutKV.configResolved as (config: unknown) => Promise<void>)({ command: "build", logger: { warn: vi.fn() }, plugins: [], root } as never)
      await expect(runBuildStart(withoutKV)).rejects.toMatchObject({
        code: "RATE_LIMIT_KV_STORE_UNSUPPORTED",
        message: expect.stringContaining("Rate Limit on this host counts in KV, but the app has no KV store"),
      })
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it("uses the preset from Nitro when Vite config has no preset", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-nitro-host-"))
    roots.push(root)
    const plugin = hubRateLimit()
    plugin.nitro.setup({ options: { preset: "vercel" } })
    plugin.nitro.setup({ options: { preset: "nitro-prerender" } })
    const kv = { api: { getConfig: () => ({ kv: { store: { driver: "upstash" } } }) }, name: "@vite-hub/kv/vite" }
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", plugins: [kv], root } as never)
    await runBuildStart(plugin)
    await expect(readFile(join(root, ".vitehub/nitro/rate-limit/plugin.ts"), "utf8")).resolves.toContain('const config = {"driver":"kv"')
  })

  it("requires an explicit driver for unknown production hosting", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-unknown-build-"))
    roots.push(root)
    const previousHosting = process.env.VITEHUB_HOST
    delete process.env.VITEHUB_HOST
    try {
      const plugin = hubRateLimit()
      const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
      await expect(configResolved({
        build: { outDir: "dist" },
        command: "build",
        plugins: [],
        resolve: { alias: [] },
        root,
      } as never)).rejects.toThrow("cannot be inferred for a production build")
    }
    finally {
      if (previousHosting !== undefined) process.env.VITEHUB_HOST = previousHosting
    }
  })

  it("infers Cloudflare only for a known Cloudflare production build", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-cloudflare-build-"))
    roots.push(root)
    const plugin = hubRateLimit()
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
    await configResolved({
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare-module" },
      plugins: [],
      resolve: { alias: [] },
      root,
    } as never)
    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain('const config = {"driver":"durable-object"')
  })

  it("counts every Cloudflare window in the ViteHubRateLimit Durable Object by default", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-cloudflare-durable-object-"))
    roots.push(root)
    await writeFile(join(root, "tutor.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function ask(event) {",
      '  await requireRateLimit(event, "tutor", { enforcement: "strict", limit: 5, window: "1d" })',
      "}",
      "",
    ].join("\n"))
    const plugin = hubRateLimit()
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => void
    const userConfig: { nitro: Record<string, unknown>, root: string } = { nitro: { preset: "cloudflare-module" }, root }

    config(userConfig, { command: "build" })
    expect(userConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")
    expect(userConfig.nitro).toHaveProperty("cloudflare.wrangler.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
    expect(userConfig.nitro).toHaveProperty("cloudflare.wrangler.migrations", [{ new_sqlite_classes: ["ViteHubRateLimit"], tag: "vitehub-rate-limit-v1" }])
    expect(userConfig.nitro).toHaveProperty("rollupConfig.plugins", [expect.objectContaining({ name: "vitehub-rate-limit-cloudflare-exports" })])

    await (plugin.configResolved as (config: unknown) => Promise<void>)({ ...userConfig, build: { outDir: "dist" }, command: "build", plugins: [], resolve: { alias: [] } } as never)
    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8").then(JSON.parse)).resolves.toEqual({
      rateLimits: [{ capabilities: expect.objectContaining({ cost: true }), driver: "durable-object", enforcement: "strict", name: "tutor", rejectedAttempts: "counted", scope: "global" }],
      schemaVersion: 4,
    })
  })

  it("rejects an unknown driver during config", () => {
    const plugin = hubRateLimit({ driver: "other" } as never)
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => void

    expect(() => config({ nitro: { preset: "cloudflare-module" }, root: tmpdir() }, { command: "build" })).toThrow(expect.objectContaining({
      code: "RATE_LIMIT_B0003",
      why: expect.stringContaining('Unknown Rate Limit driver "other"'),
    }))
  })

  it("counts a window that the cloudflare-binding driver cannot bind in the Durable Object", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-cloudflare-binding-window-"))
    roots.push(root)
    await writeCloudflareDeclaration(root)
    await writeFile(join(root, "tutor.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function ask(event) {",
      '  const decision = await requireRateLimit(event, "tutor", { key: "learner", limit: 5, window: "1d" })',
      "  await decision.refund()",
      "}",
      "",
    ].join("\n"))
    const resolvedConfig = {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare-module" },
      plugins: [],
      resolve: { alias: [] },
      root,
    }
    const plugin = hubRateLimit({ namespace: "formula", driver: "cloudflare-binding" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)(resolvedConfig as never)

    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") })])
    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain('const config = {"driver":"cloudflare-binding"')
    expect(installer).toContain('"durableObjectPolicies":["tutor"],"namespace":"formula"}')
    expect(installer).toContain('"policies":{"tutor":')
    expect(installer).not.toContain("kv")
    const manifest = JSON.parse(await readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8"))
    expect(manifest.rateLimits.map((entry: { name: string, driver: string }) => [entry.name, entry.driver])).toEqual([["tutor", "durable-object"], ["upload", "cloudflare-binding"]])
  })

  describe("kv driver on the Cloudflare host", () => {
    async function strictMinuteRoot(): Promise<string> {
      const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-cloudflare-kv-driver-"))
      roots.push(root)
      await writeFile(join(root, "login.ts"), [
        'import { requireRateLimit } from "@vite-hub/rate-limit"',
        "export async function login(event) {",
        '  await requireRateLimit(event, "login", { enforcement: "strict", limit: 3, window: "1m" })',
        "}",
        "",
      ].join("\n"))
      return root
    }

    async function build(root: string, kvDriver: string): Promise<{ config: Record<string, unknown>, plugin: ReturnType<typeof hubRateLimit> }> {
      const config = {
        build: { outDir: "dist" },
        command: "build",
        logger: { warn: vi.fn() },
        nitro: { preset: "cloudflare-module" },
        plugins: [{ api: { getConfig: () => ({ kv: { store: { driver: kvDriver } } }) }, name: "@vite-hub/kv/vite" }],
        resolve: { alias: [] },
        root,
        [VITEHUB_DEPLOYMENT_HOST]: "cloudflare",
        [VITEHUB_FEATURES]: { rateLimit: { driver: "kv", namespace: "formula" } },
      }
      const plugin = hubRateLimit({ driver: "kv", kvImport: "vite-hub/kv", namespace: "formula" } as Parameters<typeof hubRateLimit>[0])
      await (plugin.configResolved as (config: unknown) => Promise<void>)(config as never)
      await runBuildStart(plugin)
      return { config, plugin }
    }

    it("counts every window in one shared KV counter, without a binding", async () => {
      const root = await strictMinuteRoot()
      const { config } = await build(root, "upstash")

      expect(config).not.toHaveProperty("nitro.cloudflare.wrangler.ratelimits")
      const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
      expect(installer).toContain('const config = {"driver":"kv"')
      await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8").then(JSON.parse)).resolves.toEqual({
        rateLimits: [{ capabilities: expect.objectContaining({ cost: true }), driver: "kv", enforcement: "strict", name: "login", rejectedAttempts: "counted", scope: "global" }],
        schemaVersion: 4,
      })
      expect(inspectRateLimitDefinitions({ projectRoot: root, rootDir: root })[0]?.fields).toContainEqual({ label: "Counter", value: "kv, strict, one counter that every instance shares" })
    })

    it("fails the build when the default KV store is Workers KV", async () => {
      const root = await strictMinuteRoot()

      await expect(build(root, "cloudflare")).rejects.toMatchObject({
        code: "RATE_LIMIT_KV_STORE_UNSUPPORTED",
        message: expect.stringContaining("the default KV store uses cloudflare, which has no shared atomic increment"),
      })
    })

    it("does not check binding policies in `vite dev`", async () => {
      const root = await strictMinuteRoot()
      const plugin = hubRateLimit({ driver: "kv" })

      await (plugin.configResolved as (config: unknown) => Promise<void>)({
        build: { outDir: "dist" },
        command: "serve",
        nitro: { preset: "cloudflare-module" },
        plugins: [],
        resolve: { alias: [] },
        root,
        [VITEHUB_DEPLOYMENT_HOST]: "cloudflare",
        [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } },
      } as never)
      await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
    })
  })

  it("collects handler-local guards into the inspectable manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-manifest-"))
    roots.push(root)
    await writeFile(join(root, "search.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function search(event) {",
      '  await requireRateLimit(event, "search", { limit: 1, window: "1m" })',
      "}",
      "",
    ].join("\n"))
    const plugin = hubRateLimit({ driver: "memory" })
    const configResolved = plugin.configResolved as (config: unknown) => Promise<void>
    await configResolved({
      build: { outDir: "dist" },
      command: "serve",
      plugins: [],
      resolve: { alias: [] },
      root,
    } as never)
    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8").then(JSON.parse)).resolves.toEqual({
      rateLimits: [{
        capabilities: expect.objectContaining({ cost: true }),
        driver: "memory",
        enforcement: "strict",
        name: "search",
        rejectedAttempts: "not-counted",
        scope: "process",
      }],
      schemaVersion: 4,
    })
  })

  describe("dev server for a Cloudflare build", () => {
    async function devRoot(window: string, enforcement = "best-effort"): Promise<string> {
      const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-dev-cloudflare-"))
      roots.push(root)
      await writeFile(join(root, "upload.ts"), [
        'import { requireRateLimit } from "@vite-hub/rate-limit"',
        "export async function upload(event) {",
        `  await requireRateLimit(event, "upload", { enforcement: "${enforcement}", limit: 10, window: "${window}" })`,
        "}",
        "",
      ].join("\n"))
      return root
    }

    function serve(plugin: ReturnType<typeof hubRateLimit>, config: Record<string, unknown>): Promise<void> {
      return (plugin.configResolved as (config: unknown) => Promise<void>)({
        build: { outDir: "dist" },
        command: "serve",
        plugins: [],
        resolve: { alias: [] },
        ...config,
      } as never)
    }

    it("accepts any window, because the Durable Object counts what the binding cannot", async () => {
      const root = await devRoot("1h")

      await serve(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root })
      await serve(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })
      await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
    })

    it("rejects strict enforcement on the binding, as the build does", async () => {
      const root = await devRoot("1m", "strict")

      await serve(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root })
      await expect(serve(hubRateLimit({ driver: "cloudflare-binding" }), { nitro: { preset: "cloudflare-module" }, root }))
        .rejects.toMatchObject({ code: "RATE_LIMIT_R0015" })
      await expect(serve(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" }))
        .rejects.toMatchObject({ code: "RATE_LIMIT_R0015" })
    })

    it.each([
      ["1h", "best-effort"],
      ["1m", "strict"],
    ])("honors a resolved memory override for %s with %s enforcement in dev and build", async (window, enforcement) => {
      const root = await devRoot(window, enforcement)
      const config = { nitro: { preset: "cloudflare-module" }, [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root }

      await serve(hubRateLimit({ driver: "cloudflare-binding" }), config)
      await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
      const warn = vi.fn()
      const build = serve(hubRateLimit({ driver: "cloudflare-binding" }), { ...config, command: "build", logger: { warn } })
      if (enforcement === "strict") return await expect(build).rejects.toMatchObject({ code: "RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED" })
      await build
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("counts requests in the memory of each server process"))
    })

    it("logs an unsupported policy that a saved file adds", async () => {
      const root = await devRoot("1m")
      const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
      const errors: string[] = []
      const config = { build: { outDir: "dist" }, command: "serve", logger: { error: (message: string) => errors.push(message) }, nitro: { preset: "cloudflare-module" }, plugins: [], resolve: { alias: [] }, root }
      await serve(plugin, config)
      await writeFile(join(root, "upload.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { enforcement: "strict", limit: 10, window: "1m" })\n')

      await (plugin.handleHotUpdate as (context: unknown) => Promise<void>)({ file: join(root, "upload.ts"), server: { config } })

      expect(errors).toEqual([expect.stringMatching(/^RATE_LIMIT_R0015: /)])
    })

    it("keeps the memory driver for supported policies and for dev without a Cloudflare build", async () => {
      const valid = await devRoot("10s")
      await serve(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root: valid })
      await expect(readFile(join(valid, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
      await serve(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root: valid, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })
      await expect(readFile(join(valid, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')

      const local = await devRoot("1h")
      await serve(hubRateLimit(), { root: local })
      await serve(hubRateLimit({ driver: "memory" }), { nitro: { preset: "cloudflare-module" }, root: local })
    })
  })
})
