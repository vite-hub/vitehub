import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  compressErrors,
  compressRuntimeModule,
  hubCompress,
  normalizeCompressOptions,
  resolveCompressPolicy,
  resolveStaticPrecompress,
} from "../src/vite.ts"

import type { ConfigEnv, Plugin, UserConfig } from "vite"

async function runConfigHook(plugin: Plugin, config: UserConfig & { nitro?: Record<string, unknown> }, env: ConfigEnv): Promise<void> {
  const hook = plugin.config
  if (!hook) throw new Error("Expected config hook")
  const handler = typeof hook === "function" ? hook : hook.handler
  await handler.call({} as never, config, env)
}

describe("@vite-hub/compress/vite", () => {
  it("exports compressRuntimeModule and helper entry points", () => {
    expect(compressRuntimeModule).toBe("@vite-hub/compress/runtime/install")
    expect(typeof normalizeCompressOptions).toBe("function")
    expect(typeof resolveCompressPolicy).toBe("function")
    expect(typeof resolveStaticPrecompress).toBe("function")
    expect(typeof compressErrors.COMPRESS_OPTION_INVALID).toBe("function")
  })

  it("validates options eagerly on hubCompress()", () => {
    expect(hubCompress(false)).toEqual([])
    expect(hubCompress()).toHaveLength(1)
    expect(hubCompress(true)).toHaveLength(1)
    expect(hubCompress({ mode: "always" })[0]).toMatchObject({
      enforce: "pre",
      name: "@vite-hub/compress/vite",
    })

    let caught: unknown
    try {
      hubCompress({ encodings: [] })
    }
    catch (error) {
      caught = error
    }
    expect(compressErrors.COMPRESS_OPTION_INVALID.is(caught)).toBe(true)
  })

  it("writes the Nitro plugin and configures Node static precompression without overriding user settings", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-compress-vite-"))
    try {
      const [plugin] = hubCompress({ exclude: ["/sse"], threshold: 512 })
      expect(plugin).toBeDefined()

      const nodeBuildConfig: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(plugin!, nodeBuildConfig, { command: "build", mode: "production" })

      const generatedPath = join(root, ".vitehub/nitro/compress/plugin.mjs")
      const generated = await readFile(generatedPath, "utf8")
      expect(generated).toContain(`import { installCompress } from "${compressRuntimeModule}"`)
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
      await runConfigHook(plugin!, userOverrideConfig, { command: "build", mode: "production" })
      expect(userOverrideConfig.nitro?.compressPublicAssets).toBe(false)

      const cloudflareConfig: UserConfig & { nitro?: Record<string, unknown> } = {
        nitro: { preset: "cloudflare-module" },
        root,
      }
      await runConfigHook(plugin!, cloudflareConfig, { command: "build", mode: "production" })
      expect(cloudflareConfig.nitro?.compressPublicAssets).toBeUndefined()
      const cloudflareGenerated = await readFile(generatedPath, "utf8")
      expect(cloudflareGenerated).toContain('"compressor":"host"')

      const devConfig: UserConfig & { nitro?: Record<string, unknown> } = { root }
      await runConfigHook(plugin!, devConfig, { command: "serve", mode: "development" })
      expect(devConfig.nitro?.compressPublicAssets).toBeUndefined()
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
