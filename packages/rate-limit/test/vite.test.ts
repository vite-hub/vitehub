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
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createTempRoot(prefix = "vitehub-rate-limit-"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function runConfig(plugin: ReturnType<typeof hubRateLimit>, config: Record<string, unknown>, env: { command: "build" | "serve" } = { command: "build" }): unknown {
  const hook = typeof plugin.config === "function" ? plugin.config : plugin.config!.handler
  return Reflect.apply(hook, undefined, [config, env])
}

async function runConfigResolved<T extends Record<string, unknown>>(plugin: ReturnType<typeof hubRateLimit>, config: T) {
  const resolved = {
    build: { outDir: "dist" },
    command: "build",
    plugins: [],
    resolve: { alias: [] },
    ...config,
  }
  await (plugin.configResolved as (config: unknown) => Promise<void>)(resolved as never)
  return resolved
}

function kvConfigPlugin(driver: string | (() => string)) {
  return {
    api: { getConfig: () => ({ kv: { store: { driver: typeof driver === "function" ? driver() : driver } } }) },
    name: "@vite-hub/kv/vite",
  }
}

const readInstaller = (root: string) => readFile(join(root, ".vitehub", "nitro", "rate-limit", "plugin.ts"), "utf8")
const readManifest = async (root: string) => JSON.parse(await readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8"))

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
    const root = await createTempRoot("vitehub-rate-limit-inspect-")
    await writeCloudflareDeclaration(root)
    await mkdir(join(root, ".vitehub/rate-limit"), { recursive: true })
    await writeFile(join(root, ".vitehub/rate-limit/manifest.json"), manifest)
    const definitions = inspectRateLimitDefinitions({ projectRoot: root, rootDir: root })
    expect(definitions.map(definition => definition.name)).toEqual(["upload"])
    expect(definitions[0]?.fields).not.toContainEqual(expect.objectContaining({ label: "Counter" }))
  })

  it("uses the active Nuxt server directories and extra scan directories for output and inspection", async () => {
    const workspace = await createTempRoot("vitehub-rate-limit-layers-")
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
    const manifest = await readManifest(root)
    expect(manifest.rateLimits.map(({ name }: { name: string }) => name)).toEqual(names)
    const inspection = await plugin.api.getInspectionOptions(config)
    expect(inspectRateLimitDefinitions({ projectRoot: root, ...inspection }).map(entry => entry.name)).toEqual(names)
  })

  it("writes generated files at the project root when Vite runs from app/", async () => {
    const root = await createTempRoot("vitehub-rate-limit-project-root-")
    await mkdir(join(root, "app"), { recursive: true })
    await writeFile(join(root, "package.json"), "{}")
    await runConfigResolved(hubRateLimit({ driver: "memory" }), { command: "serve", root: join(root, "app") })

    await expect(readInstaller(root)).resolves.toContain("setRateLimitRuntimeConfig")
    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8")).resolves.toContain('"schemaVersion"')
    await expect(readInstaller(join(root, "app"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("passes the KV store to the kv provider at boot", async () => {
    const root = await createTempRoot("vitehub-rate-limit-kv-")
    await writeFile(join(root, "package.json"), "{}")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ kvImport: "vite-hub/kv", driver: "kv" } as Parameters<typeof hubRateLimit>[0])
    const warn = vi.fn()
    await runConfigResolved(plugin, { logger: { warn }, plugins: [kvConfigPlugin("redis")], root })

    const generated = await readInstaller(root)
    expect(generated).toContain('import { getKVStoreDriver, kv } from "vite-hub/kv"')
    expect(generated).toContain("if (import.meta.prerender) return setRateLimitRuntimeConfig({ driver: 'memory', policies: config.policies }, undefined, true)")
    expect(generated).toContain("setRateLimitRuntimeConfig(config, { driver: () => getKVStoreDriver(), storage: kv, store: 'default' })")
    expect(generated).toContain("resolveRateLimitDriver()")
    const manifest = await readManifest(root)
    expect(manifest.rateLimits).toEqual([{ capabilities: expect.objectContaining({ cost: true }), driver: "kv", enforcement: "strict", name: "upload", rejectedAttempts: "counted", scope: "global" }])
    expect(warn).not.toHaveBeenCalled()
  })

  it.each(["fs-lite", "redis", "database", "upstash"])("reports the effective guarantees for KV driver %s when ViteHub selected kv", async (driver) => {
    const root = await createTempRoot("vitehub-rate-limit-kv-manifest-")
    await writeCloudflareDeclaration(root)
    const warn = vi.fn()
    const plugin = hubRateLimit({ memoryFallback: true, driver: "kv" } as Parameters<typeof hubRateLimit>[0])
    await runConfigResolved(plugin, { logger: { warn }, plugins: [kvConfigPlugin(driver)], root })
    const manifest = await readManifest(root)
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
    const root = await createTempRoot("vitehub-rate-limit-kv-final-manifest-")
    await writeCloudflareDeclaration(root)
    const warn = vi.fn()
    let driver = "fs-lite"
    const plugin = hubRateLimit({ driver: "kv" })
    await runConfigResolved(plugin, { logger: { warn }, plugins: [kvConfigPlugin(() => driver)], root })
    expect(warn).not.toHaveBeenCalled()
    driver = "database"
    await runBuildStart(plugin)
    const manifest = await readManifest(root)
    expect(manifest.rateLimits).toEqual([{
      capabilities: expect.objectContaining({ cost: true }), driver: "kv", enforcement: "strict", name: "upload", rejectedAttempts: "counted", scope: "global",
    }])
    expect(warn).not.toHaveBeenCalled()
  })

  it("fails a build with an explicit kv provider on a KV store that cannot share counts", async () => {
    const root = await createTempRoot("vitehub-rate-limit-kv-explicit-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "kv" })
    await runConfigResolved(plugin, { logger: { warn: vi.fn() }, plugins: [kvConfigPlugin("fs-lite")], root })

    await expect(runBuildStart(plugin)).rejects.toMatchObject({
      code: "RATE_LIMIT_KV_STORE_UNSUPPORTED",
      message: expect.stringContaining("the default KV store uses fs-lite, which has no shared atomic increment"),
    })
  })

  it("lets an explicit kv driver count in memory in `vite dev`", async () => {
    const root = await createTempRoot("vitehub-rate-limit-kv-dev-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "kv" })
    await runConfigResolved(plugin, { command: "serve", logger: { warn: vi.fn() }, plugins: [kvConfigPlugin("fs-lite")], root })

    await expect(runBuildStart(plugin)).resolves.toBeUndefined()
    expect(await readInstaller(root)).toContain('const config = {"driver":"kv"')
  })

  it("fails a build that counts a strict Rate Limit in memory, and accepts it in `vite dev`", async () => {
    const root = await createTempRoot("vitehub-rate-limit-memory-strict-")
    await writeFile(join(root, "login.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "login", { enforcement: "strict", limit: 5, window: "1m" })\n')
    const resolve = async (command: "build" | "serve") => {
      await runConfigResolved(hubRateLimit({ driver: "memory" }), { command, logger: { warn: vi.fn() }, root })
    }

    await expect(resolve("build")).rejects.toMatchObject({ code: "RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED", message: expect.stringContaining('Rate Limit "login" requires strict enforcement') })
    await expect(resolve("serve")).resolves.toBeUndefined()
  })

  it("warns when a build counts declared Rate Limits in memory", async () => {
    const root = await createTempRoot("vitehub-rate-limit-memory-build-")
    await writeFile(join(root, "package.json"), "{}")
    const warn = vi.fn()
    const resolveMemory = () => runConfigResolved(hubRateLimit({ driver: "memory" }), { logger: { warn }, root })

    await resolveMemory()
    expect(warn).not.toHaveBeenCalled()
    await writeCloudflareDeclaration(root)
    await resolveMemory()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("counts requests in the memory of each server process"))
    const hints = JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8"))
    expect(hints).toMatchObject({ version: 1, command: "build", hints: [{ code: "RATE_LIMIT_MEMORY_PER_PROCESS", docs: "https://vitehub.dev/docs/rate-limit/diagnostics/rate_limit_memory_per_process" }] })
    expect(hints.hints[0].fix).toContain("rateLimit.driver")

    await rm(join(root, "upload.ts"))
    await resolveMemory()
    expect(JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8")).hints).toEqual([])
  })

  it("fails configuration for conflicting policies with the same ID", async () => {
    const root = await createTempRoot("vitehub-rate-limit-conflicting-policies-")
    await writeFile(join(root, "first.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 1, window: "1m" })\n')
    await writeFile(join(root, "second.ts"), 'import { requireRateLimit } from "@vite-hub/rate-limit"\nrequireRateLimit(event, "upload", { limit: 2, window: "1m" })\n')

    expect(() => runConfig(hubRateLimit({ driver: "memory" }), { root }, { command: "serve" }))
      .toThrow(/Conflicting Rate Limit policies[\s\S]*first\.ts:2:1[\s\S]*second\.ts:2:1/)
  })

  it("composes discovered Rate Limits into a Nitro Cloudflare Worker", async () => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-cloudflare-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const userConfig = {
      nitro: {
        cloudflare: { wrangler: { ratelimits: [{ name: "MANUAL", namespace_id: "9", simple: { limit: 1, period: 10 } }] } },
        preset: "cloudflare-module",
      },
      root,
    }

    expect(await runConfig(plugin, userConfig)).toBeUndefined()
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

    const resolvedConfig = await runConfigResolved(plugin, { ...userConfig, plugins: [{ name: "nitro:main" }] })
    expect(resolvedConfig.nitro.cloudflare.wrangler.ratelimits).toHaveLength(2)
    runBuildEnd(plugin)
    await expect(access(join(root, "dist"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("requires a namespace for discovered Nitro Cloudflare Rate Limits", async () => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-namespace-")
    await writeCloudflareDeclaration(root)

    expect(() => runConfig(hubRateLimit({ driver: "cloudflare-binding" }), { nitro: { preset: "cloudflare-module" }, root }))
      .toThrow("requires rateLimit.namespace")
  })

  it("composes after a Cloudflare Nitro preset resolves late", async () => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-late-preset-")
    await writeCloudflareDeclaration(root)
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test", projectRoot: "." })

    expect(() => runConfig(plugin, { nitro: {}, root })).not.toThrow()
    const resolvedConfig = await runConfigResolved(plugin, {
      nitro: { preset: "cloudflare_module" },
      plugins: [{ name: "nitro:main" }],
      root,
    })
    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [
      expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") }),
    ])
  })

  it("does not compose bindings for memory or non-Cloudflare Nitro builds", async () => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-other-")
    await writeCloudflareDeclaration(root)
    const memoryUserConfig = { nitro: { preset: "cloudflare-module" }, root }
    runConfig(hubRateLimit({ driver: "memory" }), memoryUserConfig)
    expect(memoryUserConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")

    const vercelUserConfig = { nitro: { preset: "vercel" }, root }
    runConfig(hubRateLimit({ namespace: "vite-test", driver: "cloudflare-binding" }), vercelUserConfig)
    expect(vercelUserConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")
  })

  it.each(["NITRO_PRESET", "SERVER_PRESET", "VITEHUB_HOST"])("composes Nitro hosting selected by %s", async (environmentVariable) => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-cloudflare-env-")
    await writeCloudflareDeclaration(root)
    vi.stubEnv(environmentVariable, "cloudflare")
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const userConfig = { nitro: {}, root }

    runConfig(plugin, userConfig)
    await runConfigResolved(plugin, { ...userConfig, plugins: [{ name: "nitro:main" }] })
    expect(userConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [
      expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") }),
    ])
    runBuildEnd(plugin)

    await expect(access(join(root, "dist"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  it("rejects Nitro Rate Limit declarations generated after config resolution", async () => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-late-declaration-")
    const plugin = hubRateLimit({ driver: "cloudflare-binding", namespace: "vite-test" })
    const userConfig = { nitro: { preset: "cloudflare-module" }, root }

    runConfig(plugin, userConfig)
    await runConfigResolved(plugin, { ...userConfig, plugins: [{ name: "nitro:main" }] })
    await writeCloudflareDeclaration(root)

    expect(() => runBuildEnd(plugin)).toThrow("changed after config resolution")
  })

  it("registers provider runtime without global request middleware", async () => {
    const root = await createTempRoot("vitehub-rate-limit-vite-")
    const plugin = hubRateLimit({ namespace: "vite-test", projectRoot: ".", driver: "cloudflare-binding" })
    const userConfig = {
      nitro: {
        handlers: [{ handler: "server/middleware.ts", middleware: true, route: "/**" }],
        plugins: ["server/plugin.ts"],
      },
      [VITEHUB_FEATURES]: { rateLimit: { projectRoot: ".", driver: "memory" } },
      root,
    }
    expect(await runConfig(plugin, userConfig)).toBeUndefined()
    expect(userConfig).toMatchObject({
      nitro: {
        handlers: [
          { handler: "server/middleware.ts", middleware: true, route: "/**" },
        ],
        plugins: [join(root, ".vitehub/nitro/rate-limit/plugin.ts"), "server/plugin.ts"],
      },
    })

    await runConfigResolved(plugin, { nitro: userConfig.nitro, [VITEHUB_FEATURES]: userConfig[VITEHUB_FEATURES], root })

    expect(await readInstaller(root)).toContain('const config = {"driver":"memory"')
  })

  it("imports its runtime by file path, not through a package export", async () => {
    const root = await createTempRoot("vitehub-rate-limit-runtime-path-")
    await runConfigResolved(hubRateLimit(), { command: "serve", root })
    const installer = await readInstaller(root)
    expect(installer).toContain(`from ${JSON.stringify(join(import.meta.dirname, "../dist/runtime.js"))}`)
    expect(installer).not.toContain("@vite-hub/rate-limit/runtime")
  })

  it("leaves operation RPC installation to the root integration", async () => {
    const root = await createTempRoot("vitehub-rate-limit-operations-")
    const plugin = hubRateLimit()
    const serveConfig: Record<string, unknown> = { nitro: { baseURL: "/app/" }, root, plugins: [plugin, { name: "vite-hub/dependencies" }] }
    expect(await runConfig(plugin, serveConfig, { command: "serve" })).toBeUndefined()
    expect(serveConfig.nitro).toMatchObject({ baseURL: "/app/", handlers: [] })

    await runConfigResolved(plugin, { command: "serve", root })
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
    const root = await createTempRoot("vitehub-rate-limit-netlify-")
    vi.stubEnv("VITEHUB_HOST", "netlify")
    await expect(runConfigResolved(hubRateLimit(), { root })).rejects.toThrow("no native netlify driver")
  })

  it("counts in KV on Vercel and fails when the app has no KV store", async () => {
    const root = await createTempRoot("vitehub-rate-limit-vercel-")
    await writeCloudflareDeclaration(root)
    vi.stubEnv("VITEHUB_HOST", "vercel")
    const plugin = hubRateLimit()
    await runConfigResolved(plugin, { logger: { warn: vi.fn() }, plugins: [kvConfigPlugin("upstash")], root })
    await runBuildStart(plugin)
    const manifest = await readManifest(root)
    expect(manifest.rateLimits).toEqual([expect.objectContaining({ driver: "kv" })])

    const withoutKV = hubRateLimit()
    await runConfigResolved(withoutKV, { logger: { warn: vi.fn() }, root })
    await expect(runBuildStart(withoutKV)).rejects.toMatchObject({
      code: "RATE_LIMIT_KV_STORE_UNSUPPORTED",
      message: expect.stringContaining("Rate Limit on this host counts in KV, but the app has no KV store"),
    })
  })

  it("uses the preset from Nitro when Vite config has no preset", async () => {
    const root = await createTempRoot("vitehub-rate-limit-nitro-host-")
    const plugin = hubRateLimit()
    plugin.nitro.setup({ options: { preset: "vercel" } })
    plugin.nitro.setup({ options: { preset: "nitro-prerender" } })
    await runConfigResolved(plugin, { plugins: [kvConfigPlugin("upstash")], root })
    await runBuildStart(plugin)
    await expect(readInstaller(root)).resolves.toContain('const config = {"driver":"kv"')
  })

  it("requires an explicit driver for unknown production hosting", async () => {
    const root = await createTempRoot("vitehub-rate-limit-unknown-build-")
    vi.stubEnv("VITEHUB_HOST", undefined)
    await expect(runConfigResolved(hubRateLimit(), { root })).rejects.toThrow("cannot be inferred for a production build")
  })

  it("infers Cloudflare only for a known Cloudflare production build", async () => {
    const root = await createTempRoot("vitehub-rate-limit-cloudflare-build-")
    await runConfigResolved(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root })
    expect(await readInstaller(root)).toContain('const config = {"driver":"durable-object"')
  })

  it("counts every Cloudflare window in the ViteHubRateLimit Durable Object by default", async () => {
    const root = await createTempRoot("vitehub-rate-limit-cloudflare-durable-object-")
    await writeFile(join(root, "tutor.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function ask(event) {",
      '  await requireRateLimit(event, "tutor", { enforcement: "strict", limit: 5, window: "1d" })',
      "}",
      "",
    ].join("\n"))
    const plugin = hubRateLimit()
    const userConfig: { nitro: Record<string, unknown>, root: string } = { nitro: { preset: "cloudflare-module" }, root }

    runConfig(plugin, userConfig)
    expect(userConfig.nitro).not.toHaveProperty("cloudflare.wrangler.ratelimits")
    expect(userConfig.nitro).toHaveProperty("cloudflare.wrangler.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
    expect(userConfig.nitro).toHaveProperty("cloudflare.wrangler.migrations", [{ new_sqlite_classes: ["ViteHubRateLimit"], tag: "vitehub-rate-limit-v1" }])
    expect(userConfig.nitro).toHaveProperty("rollupConfig.plugins", [expect.objectContaining({ name: "vitehub-rate-limit-cloudflare-exports" })])

    await runConfigResolved(plugin, userConfig)
    await expect(readManifest(root)).resolves.toEqual({
      rateLimits: [{ capabilities: expect.objectContaining({ cost: true }), driver: "durable-object", enforcement: "strict", name: "tutor", rejectedAttempts: "counted", scope: "global" }],
      schemaVersion: 4,
    })
  })

  it("rejects an unknown driver during config", () => {
    expect(() => runConfig(hubRateLimit({ driver: "other" } as never), { nitro: { preset: "cloudflare-module" }, root: tmpdir() })).toThrow(expect.objectContaining({
      code: "RATE_LIMIT_B0003",
      why: expect.stringContaining('Unknown Rate Limit driver "other"'),
    }))
  })

  it("counts a window that the cloudflare-binding driver cannot bind in the Durable Object", async () => {
    const root = await createTempRoot("vitehub-rate-limit-cloudflare-binding-window-")
    await writeCloudflareDeclaration(root)
    await writeFile(join(root, "tutor.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function ask(event) {",
      '  const decision = await requireRateLimit(event, "tutor", { key: "learner", limit: 5, window: "1d" })',
      "  await decision.refund()",
      "}",
      "",
    ].join("\n"))
    const resolvedConfig = await runConfigResolved(hubRateLimit({ namespace: "formula", driver: "cloudflare-binding" }), { nitro: { preset: "cloudflare-module" }, root })

    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.ratelimits", [expect.objectContaining({ name: getCloudflareRateLimitBindingName("upload") })])
    expect(resolvedConfig).toHaveProperty("nitro.cloudflare.wrangler.durable_objects.bindings", [{ class_name: "ViteHubRateLimit", name: "VITEHUB_RATE_LIMIT" }])
    const installer = await readInstaller(root)
    expect(installer).toContain('const config = {"driver":"cloudflare-binding"')
    expect(installer).toContain('"durableObjectPolicies":["tutor"],"namespace":"formula"}')
    expect(installer).toContain('"policies":{"tutor":')
    expect(installer).not.toContain("kv")
    const manifest = await readManifest(root)
    expect(manifest.rateLimits.map((entry: { name: string, driver: string }) => [entry.name, entry.driver])).toEqual([["tutor", "durable-object"], ["upload", "cloudflare-binding"]])
  })

  describe("kv driver on the Cloudflare host", () => {
    async function strictMinuteRoot(): Promise<string> {
      const root = await createTempRoot("vitehub-rate-limit-cloudflare-kv-driver-")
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
      const plugin = hubRateLimit({ driver: "kv", kvImport: "vite-hub/kv", namespace: "formula" } as Parameters<typeof hubRateLimit>[0])
      const config = await runConfigResolved(plugin, {
        logger: { warn: vi.fn() },
        nitro: { preset: "cloudflare-module" },
        plugins: [kvConfigPlugin(kvDriver)],
        root,
        [VITEHUB_DEPLOYMENT_HOST]: "cloudflare",
        [VITEHUB_FEATURES]: { rateLimit: { driver: "kv", namespace: "formula" } },
      })
      await runBuildStart(plugin)
      return { config, plugin }
    }

    it("counts every window in one shared KV counter, without a binding", async () => {
      const root = await strictMinuteRoot()
      const { config } = await build(root, "upstash")

      expect(config).not.toHaveProperty("nitro.cloudflare.wrangler.ratelimits")
      expect(await readInstaller(root)).toContain('const config = {"driver":"kv"')
      await expect(readManifest(root)).resolves.toEqual({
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

      await runConfigResolved(hubRateLimit({ driver: "kv" }), {
        command: "serve",
        nitro: { preset: "cloudflare-module" },
        root,
        [VITEHUB_DEPLOYMENT_HOST]: "cloudflare",
        [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } },
      })
      await expect(readInstaller(root)).resolves.toContain('"driver":"memory"')
    })
  })

  it("collects handler-local guards into the inspectable manifest", async () => {
    const root = await createTempRoot("vitehub-rate-limit-manifest-")
    await writeFile(join(root, "search.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function search(event) {",
      '  await requireRateLimit(event, "search", { limit: 1, window: "1m" })',
      "}",
      "",
    ].join("\n"))
    await runConfigResolved(hubRateLimit({ driver: "memory" }), { command: "serve", root })
    await expect(readManifest(root)).resolves.toEqual({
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
      const root = await createTempRoot("vitehub-rate-limit-dev-cloudflare-")
      await writeFile(join(root, "upload.ts"), [
        'import { requireRateLimit } from "@vite-hub/rate-limit"',
        "export async function upload(event) {",
        `  await requireRateLimit(event, "upload", { enforcement: "${enforcement}", limit: 10, window: "${window}" })`,
        "}",
        "",
      ].join("\n"))
      return root
    }

    const serve = (plugin: ReturnType<typeof hubRateLimit>, config: Record<string, unknown>) =>
      runConfigResolved(plugin, { command: "serve", ...config })

    it("accepts any window, because the Durable Object counts what the binding cannot", async () => {
      const root = await devRoot("1h")

      await serve(hubRateLimit(), { nitro: { preset: "cloudflare-module" }, root })
      await serve(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })
      await expect(readInstaller(root)).resolves.toContain('"driver":"memory"')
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
      await expect(readInstaller(root)).resolves.toContain('"driver":"memory"')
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
      await expect(readInstaller(valid)).resolves.toContain('"driver":"memory"')
      await serve(hubRateLimit({ driver: "cloudflare-binding" }), { [VITEHUB_FEATURES]: { rateLimit: { driver: "memory" } }, root: valid, [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })
      await expect(readInstaller(valid)).resolves.toContain('"driver":"memory"')

      const local = await devRoot("1h")
      await serve(hubRateLimit(), { root: local })
      await serve(hubRateLimit({ driver: "memory" }), { nitro: { preset: "cloudflare-module" }, root: local })
    })
  })
})
