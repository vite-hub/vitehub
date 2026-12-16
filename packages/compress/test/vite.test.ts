import { access, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { VITEHUB_DEPLOYMENT_HOST } from "@vite-hub/internal/build/vite"
import { collectOperationContributions, createOperationRegistry, operationResultOf } from "@vite-hub/internal/operations"
import { loadOperationContributions } from "@vite-hub/internal/operations-vite"
import { describe, expect, it, vi } from "vitest"

import {
  compressErrors,
  hubCompress,
  normalizeCompressOptions,
  resolveCompressPlan,
} from "../src/vite.ts"

import type { ConfigEnv, Plugin, UserConfig } from "vite"

async function runConfigHook(plugin: Plugin, config: UserConfig & { nitro?: Record<string, unknown> }, env: ConfigEnv): Promise<void> {
  const hook = plugin.config
  if (!hook) throw new Error("Expected config hook")
  const handler = typeof hook === "function" ? hook : hook.handler
  await handler.call({} as never, config, env)
}

async function runConfigResolvedHook(plugin: Plugin, config: UserConfig & { nitro?: Record<string, unknown> }): Promise<void> {
  const hook = plugin.configResolved
  if (!hook) return
  const handler = typeof hook === "function" ? hook : hook.handler
  await handler.call({} as never, config as never)
}

describe("@vite-hub/compress/vite", () => {
  it("contributes the configured plan and uses the resolved host in the generated module", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-compress-operations-"))
    try {
      const plugins = hubCompress({ mode: "off", etag: false })
      const config = { root, [VITEHUB_DEPLOYMENT_HOST]: "vercel" }
      for (const plugin of plugins) await runConfigHook(plugin, config, { command: "build", mode: "production" })
      const contributions = await collectOperationContributions(plugins)
      expect(contributions).toHaveLength(1)
      const [entry] = contributions
      expect(await readFile(entry!.module, "utf8")).toContain('"vercel")')
      const [loaded] = await loadOperationContributions(contributions)
      const [runtime] = await loadOperationContributions([{ ...entry!, load: undefined }])
      for (const result of [loaded, runtime]) {
        if (result?.status !== "fulfilled") throw result?.reason ?? new Error("Missing Compress operations")
        const registry = createOperationRegistry([{ operations: result.value }])
        expect(await registry.call("compress.plan", {}, { app: { access: { mode: "app", sections: "all" }, user: null }, caller: "http" }).then(operationResultOf))
          .toMatchObject({ ok: true, value: { mode: "off", etag: false } })
      }
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("exports helper entry points", () => {
    expect(typeof normalizeCompressOptions).toBe("function")
    expect(typeof resolveCompressPlan).toBe("function")
    expect(typeof compressErrors.COMPRESS_OPTION_INVALID).toBe("function")
    expect(typeof compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED).toBe("function")
  })

  it("validates options and explicit host eagerly on hubCompress()", () => {
    expect(hubCompress(false)).toEqual([])
    expect(hubCompress()).toHaveLength(2)
    expect(hubCompress(true, { host: "node" })).toHaveLength(2)
    expect(hubCompress({ mode: "always" }, { host: "cloudflare" })[0]).toMatchObject({
      enforce: "pre",
      name: "@vite-hub/compress/vite",
    })

    let caughtInvalid: unknown
    try {
      hubCompress({ encodings: [] })
    }
    catch (error) {
      caughtInvalid = error
    }
    expect(compressErrors.COMPRESS_OPTION_INVALID.is(caughtInvalid)).toBe(true)

    let caughtUnsupported: unknown
    try {
      hubCompress({ encodings: ["zstd"], mode: "always" }, { host: "cloudflare" })
    }
    catch (error) {
      caughtUnsupported = error
    }
    expect(compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED.is(caughtUnsupported)).toBe(true)
  })

  it("writes the Nitro plugin using ownModule (install.node on node, install on managed hosts) and skips prerender", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-compress-vite-"))
    try {
      const [nodePlugin] = hubCompress({ exclude: ["/sse"], static: true, threshold: 512 }, { host: "node" })
      expect(nodePlugin).toBeDefined()

      const nodeBuildConfig: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(nodePlugin!, nodeBuildConfig, { command: "build", mode: "production" })

      const generatedPath = join(root, ".vitehub/nitro/compress/plugin.mjs")
      const generated = await readFile(generatedPath, "utf8")
      expect(generated).toMatch(/import \{ installCompress \} from ".*runtime\/install\.node\.(?:js|ts)"/)
      expect(generated).not.toContain("@vite-hub/compress/runtime/install")
      expect(generated).toContain("if (import.meta.prerender) return")
      expect(generated).toContain("installCompress(nitroApp, { ...policy, dev: import.meta.dev })")
      expect(generated).toContain('"compressor":"server"')
      expect(generated).toContain('"compressor":"off"')
      expect(generated).toContain('"exclude":["/sse"]')
      expect(generated).toContain('"threshold":512')
      expect(nodeBuildConfig.nitro?.plugins).toEqual([generatedPath])
      expect(nodeBuildConfig.nitro?.compressPublicAssets).toEqual({ brotli: true, gzip: true, zstd: true })

      const userOverrideConfig: UserConfig & { nitro?: Record<string, unknown> } = {
        nitro: { compressPublicAssets: false },
        root,
      }
      await runConfigHook(nodePlugin!, userOverrideConfig, { command: "build", mode: "production" })
      expect(userOverrideConfig.nitro?.compressPublicAssets).toBe(false)

      const [cfPlugin] = hubCompress({ exclude: ["/sse"], threshold: 512 }, { host: "cloudflare" })
      const cloudflareConfig: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(cfPlugin!, cloudflareConfig, { command: "build", mode: "production" })
      expect(cloudflareConfig.nitro?.compressPublicAssets).toBeUndefined()
      const cloudflareGenerated = await readFile(generatedPath, "utf8")
      expect(cloudflareGenerated).toMatch(/import \{ installCompress \} from ".*runtime\/install\.(?:js|ts)"/)
      expect(cloudflareGenerated).not.toContain("install.node")
      expect(cloudflareGenerated).toContain('"compressor":"host"')

      const devConfig: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(nodePlugin!, devConfig, { command: "serve", mode: "development" })
      expect(devConfig.nitro?.compressPublicAssets).toBeUndefined()
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("detects Cloudflare without misclassifying it as node when context.host is omitted", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-compress-cf-"))
    try {
      const [plugin] = hubCompress(true)
      const generatedPath = join(root, ".vitehub/nitro/compress/plugin.mjs")

      const viaDeploymentHost: UserConfig & { nitro?: Record<string, unknown> } = { root }
      Reflect.set(viaDeploymentHost, VITEHUB_DEPLOYMENT_HOST, "cloudflare")
      await runConfigHook(plugin!, viaDeploymentHost, { command: "build", mode: "production" })
      expect(viaDeploymentHost.nitro?.compressPublicAssets).toBeUndefined()
      const fromDeploymentHost = await readFile(generatedPath, "utf8")
      expect(fromDeploymentHost).toMatch(/runtime\/install\.(?:js|ts)"/)
      expect(fromDeploymentHost).not.toContain("install.node")

      const viaLateResolved: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(plugin!, viaLateResolved, { command: "build", mode: "production" })
      Reflect.set(viaLateResolved, VITEHUB_DEPLOYMENT_HOST, "cloudflare")
      await runConfigResolvedHook(plugin!, viaLateResolved)
      expect(viaLateResolved.nitro?.compressPublicAssets).toBeUndefined()
      const fromLateResolved = await readFile(generatedPath, "utf8")
      expect(fromLateResolved).toMatch(/runtime\/install\.(?:js|ts)"/)
      expect(fromLateResolved).not.toContain("install.node")

      vi.stubEnv("WORKERS_CI", "1")
      try {
        const viaWorkersCi: UserConfig & { nitro?: Record<string, unknown> } = { root }
        await runConfigHook(plugin!, viaWorkersCi, { command: "build", mode: "production" })
        expect(viaWorkersCi.nitro?.compressPublicAssets).toBeUndefined()
        const fromWorkersCi = await readFile(generatedPath, "utf8")
        expect(fromWorkersCi).not.toContain("install.node")
      }
      finally {
        vi.unstubAllEnvs()
      }
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("installs middleware only when etag || encodings.length > 0", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-compress-install-"))
    try {
      const generatedPath = join(root, ".vitehub/nitro/compress/plugin.mjs")

      const [offNoEtag] = hubCompress({ etag: false, mode: "off" }, { host: "node" })
      const configOffNoEtag: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(offNoEtag!, configOffNoEtag, { command: "build", mode: "production" })
      expect(configOffNoEtag.nitro).toBeUndefined()
      await expect(access(generatedPath)).rejects.toThrow()

      const [offWithEtag] = hubCompress({ etag: true, mode: "off" }, { host: "node" })
      const configOffWithEtag: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(offWithEtag!, configOffWithEtag, { command: "build", mode: "production" })
      expect(configOffWithEtag.nitro?.plugins).toEqual([generatedPath])
      const generated = await readFile(generatedPath, "utf8")
      expect(generated).toContain('"compressor":"off"')
      expect(generated).toContain('"etag":true')
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("marks @vite-hub/compress as noExternal in server environments only", () => {
    const [plugin] = hubCompress()
    const hook = plugin!.configEnvironment
    const handler = typeof hook === "function" ? hook : hook?.handler
    expect(handler?.call({} as never, "client", { consumer: "client" }, { command: "build", mode: "production" })).toBeUndefined()
    expect(handler?.call({} as never, "ssr", { consumer: "server" }, { command: "build", mode: "production" })).toEqual({
      resolve: { noExternal: ["@vite-hub/compress"] },
    })
  })
})
