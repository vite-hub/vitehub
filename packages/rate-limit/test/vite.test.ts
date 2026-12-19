import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resolveConfig } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { VITEHUB_DEPLOYMENT_HOST, VITEHUB_FEATURES, VITEHUB_NITRO_SCAN_DIRS } from "@vite-hub/internal/build/vite"

import { getCloudflareRateLimitBindingName } from "../src/integrations/cloudflare.ts"
import { hubRateLimit, inspectRateLimitDefinitions } from "../src/vite.ts"
import { tempRoot } from "./support/temp.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

function configure(plugin: ReturnType<typeof hubRateLimit>, config: Record<string, unknown>): Promise<void> {
  return (plugin.configResolved as (config: unknown) => Promise<void>)({
    build: { outDir: "dist" },
    command: "serve",
    plugins: [],
    resolve: { alias: [] },
    ...config,
  } as never)
}

type Plugin = ReturnType<typeof hubRateLimit>

function runConfig(plugin: Plugin, config: Record<string, unknown>, command: "build" | "serve"): unknown {
  const hook = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" | "serve" }) => unknown
  return hook(config, { command })
}

function resolveConfigured(plugin: Plugin, config: unknown): Promise<void> {
  return (plugin.configResolved as (config: unknown) => Promise<void>)(config as never)
}

function runBuildEnd(plugin: ReturnType<typeof hubRateLimit>): void {
  // doctor-disable-next-line typescript/evidence/no-chained-type-assertions
  ;(plugin.buildEnd as unknown as () => void)()
}

async function runBuildStart(plugin: ReturnType<typeof hubRateLimit>): Promise<void> {
  await (plugin.buildStart as () => Promise<void>)()
}

async function writeHandler(root: string, file: string, name: string, ...body: string[]): Promise<void> {
  await writeFile(join(root, file), [
    'import { requireRateLimit } from "@vite-hub/rate-limit"',
    `export async function ${name}(event) {`,
    ...body,
    "}",
    "",
  ].join("\n"))
}

async function writeCloudflareDeclaration(root: string): Promise<void> {
  await writeHandler(root, "upload.ts", "upload", '  await requireRateLimit(event, "upload", { enforcement: "best-effort", limit: 10, window: "1m" })')
}

describe("hubRateLimit", () => {
  it.each(['{"schemaVersion":2,"rateLimits":[', '{"schemaVersion":2,"rateLimits":[null]}'])("ignores a malformed optional manifest: %s", async (manifest) => {
    const root = await tempRoot("vitehub-rate-limit-inspect-")
    await writeCloudflareDeclaration(root)
    await mkdir(join(root, ".vitehub/rate-limit"), { recursive: true })
    await writeFile(join(root, ".vitehub/rate-limit/manifest.json"), manifest)
    const definitions = inspectRateLimitDefinitions({ projectRoot: root, rootDir: root })
    expect(definitions.map(definition => definition.name)).toEqual(["upload"])
    expect(definitions[0]?.fields).not.toContainEqual(expect.objectContaining({ label: "Counter" }))
  })

  it("uses the active Nuxt server directories and extra scan directories for output and inspection", async () => {
    const workspace = await tempRoot("vitehub-rate-limit-layers-")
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
    const root = await tempRoot("vitehub-rate-limit-project-root-")
    await mkdir(join(root, "app"), { recursive: true })
    await writeFile(join(root, "package.json"), "{}")
    const plugin = hubRateLimit({ driver: "memory" })
    await configure(plugin, { root: join(root, "app") })

    await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain("setRateLimitRuntimeConfig")
    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8")).resolves.toContain('"schemaVersion"')
    await expect(readFile(join(root, "app", ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("passes the KV store to the kv provider at boot", async () => {
    const root = await tempRoot("vitehub-rate-limit-kv-")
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
    const root = await tempRoot("vitehub-rate-limit-kv-manifest-")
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
    const root = await tempRoot("vitehub-rate-limit-kv-final-manifest-")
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
    const root = await tempRoot("vitehub-rate-limit-kv-explicit-")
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
    const root = await tempRoot("vitehub-rate-limit-kv-dev-")
    await writeCloudflareDeclaration(root)
    const kvPlugin = { api: { getConfig: () => ({ kv: { store: { driver: "fs-lite" } } }) }, name: "@vite-hub/kv/vite" }
    const plugin = hubRateLimit({ driver: "kv" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "serve", logger: { warn: vi.fn() }, plugins: [kvPlugin], root } as never)

    await expect(runBuildStart(plugin)).resolves.toBeUndefined()
    expect(await readFile(join(root, ".vitehub/nitro/rate-limit/plugin.ts"), "utf8")).toContain('const config = {"driver":"kv"')
  })

  it("fails a build that counts a strict Rate Limit in memory, and accepts it in `vite dev`", async () => {
    const root = await tempRoot("vitehub-rate-limit-memory-strict-")
    await writeFile(join(root, "login.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "login", { enforcement: "strict", limit: 5, window: "1m" })\n')
    const resolve = (command: "build" | "serve") => (hubRateLimit({ driver: "memory" }).configResolved as (config: unknown) => Promise<void>)({ command, logger: { warn: vi.fn() }, plugins: [], root } as never)

    await expect(resolve("build")).rejects.toMatchObject({ code: "RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED", message: expect.stringContaining('Rate Limit "login" requires strict enforcement') })
    await expect(resolve("serve")).resolves.toBeUndefined()
  })

  it("warns when a build counts declared Rate Limits in memory", async () => {
    const root = await tempRoot("vitehub-rate-limit-memory-build-")
    await writeFile(join(root, "package.json"), "{}")
    const warn = vi.fn()
    const configResolved = (plugin: Plugin) => configure(plugin, { command: "build", logger: { warn }, root })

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
    const root = await tempRoot("vitehub-rate-limit-conflicting-policies-")
    await writeFile(join(root, "first.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 1, window: "1m" })\n')
    await writeFile(join(root, "second.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 2, window: "1m" })\n')
    const plugin = hubRateLimit({ driver: "memory" })

    expect(() => runConfig(plugin, { root }, "serve"))
      .toThrow(/Conflicting Rate Limit policies[\s\S]*first\.ts:2:1[\s\S]*second\.ts:2:1/)
  })

  it("composes discovered Rate Limits into a Nitro Cloudflare Worker", async () => {
    const root = await tempRoot("vitehub-rate-limit-nitro-cloudflare-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const userConfig = {
      nitro: {
        cloudflare: { wrangler: { ratelimits: [{ name: "MANUAL", namespace_id: "9", simple: { limit: 1, period: 10 } }] } },
        preset: "cloudflare-module",
      },
      root,
    }

    expect(await runConfig(plugin, userConfig, "build")).toBeUndefined()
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
    await resolveConfigured(plugin, resolvedConfig)
    expect(resolvedConfig.nitro.cloudflare.wrangler.ratelimits).toHaveLength(2)
    runBuildEnd(plugin)
    await expect(access(join(root, "dist"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("requires a namespace for discovered Nitro Cloudflare Rate Limits", async () => {
    const root = await tempRoot("vitehub-rate-limit-nitro-namespace-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding" })

    expect(() => runConfig(plugin, { nitro: { preset: "cloudflare-module" }, root }, "build")).toThrow("requires rateLimit.namespace")
  })

  it("composes after a Cloudflare Nitro preset resolves late", async () => {
    const root = await tempRoot("vitehub-rate-limit-nitro-late-preset-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test", projectRoot: "." })

    expect(() => runConfig(plugin, { nitro: {}, root }, "build")).not.toThrow()
    const resolvedConfig = {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare_module" },
      plugins: [{ name: "nitro:main" }],
      resolve: { alias: [] },
      root,
    }
    await resolveConfigured(plugin, resolvedConfig)
    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [
      expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") }),
    ])
  })

  it("does not compose bindings for memory or non-Cloudflare Nitro builds", async () => {
    const root = await tempRoot("vitehub-rate-limit-nitro-other-")
    await writeCloudflareDeclaration(root)
    const memoryPlugin = hubRateLimit({ driver: "memory" })
    const memoryUserConfig = { nitro: { preset: "cloudflare-module" }, root }
    runConfig(memoryPlugin, memoryUserConfig, "build")
    expect(memoryUserConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")

    const vercelPlugin = hubRateLimit({ namespace: "vite-test", driver: "cloudflare-binding" })
    const vercelUserConfig = { nitro: { preset: "vercel" }, root }
    runConfig(vercelPlugin, vercelUserConfig, "build")
    expect(vercelUserConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")
  })

  it.each(["NITRO_PRESET", "SERVER_PRESET", "VITEHUB_HOST"])("composes Nitro hosting selected by %s", async (environmentVariable) => {
    const root = await tempRoot("vitehub-rate-limit-nitro-cloudflare-env-")
    await writeCloudflareDeclaration(root)
    vi.stubEnv(environmentVariable, "cloudflare")
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const userConfig = { nitro: {}, root }

    runConfig(plugin, userConfig, "build")
    await resolveConfigured(plugin, { ...userConfig, build: { outDir: "dist" }, command: "build", plugins: [{ name: "nitro:main" }], resolve: { alias: [] } })
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [
      expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") }),
    ])
    runBuildEnd(plugin)

    await expect(access(join(root, "dist"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects Nitro Rate Limit declarations generated after config resolution", async () => {
    const root = await tempRoot("vitehub-rate-limit-nitro-late-declaration-")
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const userConfig = { nitro: { preset: "cloudflare-module" }, root }

    runConfig(plugin, userConfig, "build")
    await resolveConfigured(plugin, { ...userConfig, build: { outDir: "dist" }, command: "build", plugins: [{ name: "nitro:main" }], resolve: { alias: [] } })
    await writeCloudflareDeclaration(root)

    expect(() => runBuildEnd(plugin)).toThrow("changed after config resolution")
  })

  it("registers provider runtime without global request middleware", async () => {
    const root = await tempRoot("vitehub-rate-limit-vite-")
    const plugin = hubRateLimit({ namespace: "vite-test", projectRoot: ".", driver: "cloudflare-binding" })
    const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>) => unknown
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

    await resolveConfigured(plugin, {
      build: { outDir: "dist" },
      command: "build",
      nitro: userConfig.nitro,
      plugins: [],
      [VITEHUB_FEATURES]: userConfig[VITEHUB_FEATURES],
      resolve: { alias: [] },
      root,
    })

    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain('const config = {"driver":"memory"')
  })

  it("imports its runtime by file path, not through a package export", async () => {
    const root = await tempRoot("vitehub-rate-limit-runtime-path-")
    await configure(hubRateLimit(), { root })
    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain(`from ${JSON.stringify(join(import.meta.dirname, "../dist/runtime.js"))}`)
    expect(installer).not.toContain("@vite-hub/rate-limit/runtime")
  })

  it("leaves operation RPC installation to the root integration", async () => {
    const root = await tempRoot("vitehub-rate-limit-operations-")
    const plugin = hubRateLimit()
    const serveConfig: Record<string, unknown> = { nitro: { baseURL: "/app/" }, root, plugins: [plugin, { name: "vite-hub/dependencies" }] }
    expect(await runConfig(plugin, serveConfig, "serve")).toBeUndefined()
    expect(serveConfig.nitro).toMatchObject({ baseURL: "/app/", handlers: [] })

    await configure(plugin, { root })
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
    const root = await tempRoot("vitehub-rate-limit-netlify-")
    vi.stubEnv("VITEHUB_HOST", "netlify")
    await expect(configure(hubRateLimit(), { command: "build", root })).rejects.toThrow("no native netlify driver")
  })

  it("counts in KV on Vercel and fails when the app has no KV store", async () => {
    const root = await tempRoot("vitehub-rate-limit-vercel-")
    await writeCloudflareDeclaration(root)
    vi.stubEnv("VITEHUB_HOST", "vercel")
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
  })

  it("uses the preset from Nitro when Vite config has no preset", async () => {
    const root = await tempRoot("vitehub-rate-limit-nitro-host-")
    const plugin = hubRateLimit()
    plugin.nitro.setup({ options: { preset: "vercel" } })
    plugin.nitro.setup({ options: { preset: "nitro-prerender" } })
    const kv = { api: { getConfig: () => ({ kv: { store: { driver: "upstash" } } }) }, name: "@vite-hub/kv/vite" }
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ command: "build", plugins: [kv], root } as never)
    await runBuildStart(plugin)
    await expect(readFile(join(root, ".vitehub/nitro/rate-limit/plugin.ts"), "utf8")).resolves.toContain('const config = {"driver":"kv"')
  })

  it("requires an explicit driver for unknown production hosting", async () => {
    const root = await tempRoot("vitehub-rate-limit-unknown-build-")
    vi.stubEnv("VITEHUB_HOST", undefined)
    await expect(configure(hubRateLimit(), { command: "build", root })).rejects.toThrow("cannot be inferred for a production build")
  })

  it("infers Cloudflare only for a known Cloudflare production build", async () => {
    const root = await tempRoot("vitehub-rate-limit-cloudflare-build-")
    await configure(hubRateLimit(), { command: "build", nitro: { preset: "cloudflare-module" }, root })
    const installer = await readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
    expect(installer).toContain('const config = {"driver":"durable-object"')
  })

  it("counts every Cloudflare window in the ViteHubRateLimit Durable Object by default", async () => {
    const root = await tempRoot("vitehub-rate-limit-cloudflare-durable-object-")
    await writeHandler(root, "tutor.ts", "ask", '  await requireRateLimit(event, "tutor", { enforcement: "strict", limit: 5, window: "1d" })')
    const plugin = hubRateLimit()
    const userConfig: { nitro: Record<string, unknown>, root: string } = { nitro: { preset: "cloudflare-module" }, root }

    runConfig(plugin, userConfig, "build")
    expect(userConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")
    expect(userConfig.nitro).toHaveProperty("cloudflare.wrangler.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
    expect(userConfig.nitro).toHaveProperty("cloudflare.wrangler.migrations", [{ new_sqlite_classes: ["ViteHubRateLimit"], tag: "vitehub-rate-limit-v1" }])
    expect(userConfig.nitro).toHaveProperty("rollupConfig.plugins", [expect.objectContaining({ name: "vitehub-rate-limit-cloudflare-exports" })])

    await configure(plugin, { ...userConfig, command: "build" })
    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8").then(JSON.parse)).resolves.toEqual({
      rateLimits: [{ capabilities: expect.objectContaining({ cost: true }), driver: "durable-object", enforcement: "strict", name: "tutor", rejectedAttempts: "counted", scope: "global" }],
      schemaVersion: 4,
    })
  })

  it("rejects an unknown driver during config", () => {
    const plugin = hubRateLimit({ driver: "other" } as never)

    expect(() => runConfig(plugin, { nitro: { preset: "cloudflare-module" }, root: tmpdir() }, "build")).toThrow(expect.objectContaining({
      code: "RATE_LIMIT_B0003",
      why: expect.stringContaining('Unknown Rate Limit driver "other"'),
    }))
  })

  it("counts a window that the cloudflare-binding driver cannot bind in the Durable Object", async () => {
    const root = await tempRoot("vitehub-rate-limit-cloudflare-binding-window-")
    await writeCloudflareDeclaration(root)
    await writeHandler(
      root,
      "tutor.ts",
      "ask",
      '  const decision = await requireRateLimit(event, "tutor", { key: "learner", limit: 5, window: "1d" })',
      "  await decision.refund()",
    )
    const resolvedConfig = {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare-module" },
      plugins: [],
      resolve: { alias: [] },
      root,
    }
    await resolveConfigured(hubRateLimit({ namespace: "formula", driver: "cloudflare-binding" }), resolvedConfig)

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
      const root = await tempRoot("vitehub-rate-limit-cloudflare-kv-driver-")
      await writeHandler(root, "login.ts", "login", '  await requireRateLimit(event, "login", { enforcement: "strict", limit: 3, window: "1m" })')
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
    const root = await tempRoot("vitehub-rate-limit-manifest-")
    await writeHandler(root, "search.ts", "search", '  await requireRateLimit(event, "search", { limit: 1, window: "1m" })')
    await configure(hubRateLimit({ driver: "memory" }), { root })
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
      const root = await tempRoot("vitehub-rate-limit-dev-cloudflare-")
      await writeHandler(root, "upload.ts", "upload", `  await requireRateLimit(event, "upload", { enforcement: "${enforcement}", limit: 10, window: "${window}" })`)
      return root
    }

    it("accepts any window, because the Durable Object counts what the binding cannot", async () => {
      const root = await devRoot("1h")

      await configure(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root })
      await configure(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })
      await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
    })

    it("rejects strict enforcement on the binding, as the build does", async () => {
      const root = await devRoot("1m", "strict")

      await configure(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root })
      await expect(configure(hubRateLimit({ driver: "cloudflare-binding" }), { nitro: { preset: "cloudflare-module" }, root }))
        .rejects.toMatchObject({ code: "RATE_LIMIT_R0015" })
      await expect(configure(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" }))
        .rejects.toMatchObject({ code: "RATE_LIMIT_R0015" })
    })

    it.each([
      ["1h", "best-effort"],
      ["1m", "strict"],
    ])("honors a resolved memory override for %s with %s enforcement in dev and build", async (window, enforcement) => {
      const root = await devRoot(window, enforcement)
      const config = { nitro: { preset: "cloudflare-module" }, [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root }

      await configure(hubRateLimit({ driver: "cloudflare-binding" }), config)
      await expect(readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
      const warn = vi.fn()
      const build = configure(hubRateLimit({ driver: "cloudflare-binding" }), { ...config, command: "build", logger: { warn } })
      if (enforcement === "strict") return await expect(build).rejects.toMatchObject({ code: "RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED" })
      await build
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("counts requests in the memory of each server process"))
    })

    it("logs an unsupported policy that a saved file adds", async () => {
      const root = await devRoot("1m")
      const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
      const errors: string[] = []
      const config = { build: { outDir: "dist" }, command: "serve", logger: { error: (message: string) => errors.push(message) }, nitro: { preset: "cloudflare-module" }, plugins: [], resolve: { alias: [] }, root }
      await configure(plugin, config)
      await writeFile(join(root, "upload.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { enforcement: "strict", limit: 10, window: "1m" })\n')

      await (plugin.handleHotUpdate as (context: unknown) => Promise<void>)({ file: join(root, "upload.ts"), server: { config } })

      expect(errors).toEqual([expect.stringMatching(/^RATE_LIMIT_R0015: /)])
    })

    it("keeps the memory driver for supported policies and for dev without a Cloudflare build", async () => {
      const valid = await devRoot("10s")
      await configure(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root: valid })
      await expect(readFile(join(valid, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')
      await configure(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root: valid, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })
      await expect(readFile(join(valid, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")).resolves.toContain('"driver":"memory"')

      const local = await devRoot("1h")
      await configure(hubRateLimit(), { root: local })
      await configure(hubRateLimit({ driver: "memory" }), { nitro: { preset: "cloudflare-module" }, root: local })
    })
  })
})
