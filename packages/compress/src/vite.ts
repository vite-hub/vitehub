/**
 * Contract: the Vite entry of `@vite-hub/compress`. It exports the runtime installer module specifier,
 * option normalization, host policy planning, error catalog, and the `hubCompress` Vite plugin.
 * `hubCompress` validates options eagerly on call so invalid configuration throws immediately.
 */

import { resolve } from "node:path"

import { createNoExternalAddition, isServerEnvironment, resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { resolveHost } from "@vite-hub/internal/hosting"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import { compressErrors, type CompressErrorCode } from "./errors.ts"
import { normalizeCompressOptions, type NormalizedCompressOptions } from "./options.ts"
import {
  resolveCompressPolicy,
  resolveStaticPrecompress,
  type CompressHost,
  type ResolveCompressPolicyOptions,
  type ResolvedCompressPlan,
  type StaticPrecompressOptions,
} from "./plan.ts"

import type { Plugin } from "vite"
import type { CompressMode, CompressOption, CompressOptions, CompressPolicy, Encoding } from "./types.ts"

/** Module specifier injected into Nitro builds to install response compression. */
export const compressRuntimeModule = "@vite-hub/compress/runtime/install"

const packageName = "@vite-hub/compress"
const pluginName = "@vite-hub/compress/vite"
const generatedNitroPlugin = ".vitehub/nitro/compress/plugin.mjs"
const mergeNoExternal = createNoExternalAddition(packageName)

export { compressErrors, normalizeCompressOptions, resolveCompressPolicy, resolveStaticPrecompress }
export type {
  CompressErrorCode,
  CompressHost,
  CompressMode,
  CompressOption,
  CompressOptions,
  CompressPolicy,
  Encoding,
  NormalizedCompressOptions,
  ResolveCompressPolicyOptions,
  ResolvedCompressPlan,
  StaticPrecompressOptions,
}

function toRuntimePolicy(plan: ResolvedCompressPlan): CompressPolicy {
  return {
    compressor: plan.compressor,
    encodings: plan.encodings,
    etag: plan.etag,
    exclude: plan.exclude,
    threshold: plan.threshold,
  }
}

function renderCompressNitroPlugin(builtPlan: ResolvedCompressPlan, devPlan: ResolvedCompressPlan): string {
  return [
    `import { installCompress } from ${JSON.stringify(compressRuntimeModule)}`,
    "",
    `const builtPolicy = ${JSON.stringify(toRuntimePolicy(builtPlan))}`,
    `const devPolicy = ${JSON.stringify(toRuntimePolicy(devPlan))}`,
    "",
    "export default function viteHubCompressPlugin(nitroApp) {",
    "  installCompress(nitroApp, { ...(import.meta.dev ? devPolicy : builtPolicy), dev: import.meta.dev })",
    "}",
    "",
  ].join("\n")
}

/**
 * Vite plugin that validates compression options eagerly and configures Nitro compression for the target host.
 * Returns an empty array when `options` is `false`.
 */
export function hubCompress(options: CompressOption = true): Plugin[] {
  const normalized = normalizeCompressOptions(options)
  if (!normalized) return []

  const plugin: Plugin = {
    name: pluginName,
    enforce: "pre",
    config: {
      order: "pre",
      async handler(config, env) {
        const configuredNitro = Reflect.get(config, "nitro")
        const host: CompressHost = resolveHost({ nitro: configuredNitro }) ?? "node"
        const builtPlan = resolveCompressPolicy(options, host, { dev: false })
        const devPlan = resolveCompressPolicy(options, host, { dev: true })
        if (!builtPlan || !devPlan) return

        const projectRoot = resolveViteHubProjectRoot(config.root || process.cwd())
        const file = resolve(projectRoot, generatedNitroPlugin)
        await writeFileIfChanged(file, renderCompressNitroPlugin(builtPlan, devPlan))

        const kit = createNitroServerKit(configuredNitro)
        kit.addPlugin(file, "start")
        if (env?.command !== "serve" && builtPlan.staticPrecompress && kit.config.compressPublicAssets === undefined) {
          kit.config.compressPublicAssets = builtPlan.staticPrecompress
        }
        Reflect.set(config, "nitro", kit.config)
      },
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) } }
    },
  }

  return [plugin]
}
