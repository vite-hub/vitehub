/**
 * Contract: the Vite entry of `@vite-hub/compress`. It exports option normalization,
 * host plan resolution, the error catalog, and the `hubCompress` Vite plugin.
 * `hubCompress` validates options (and explicit host when provided) eagerly on call,
 * resolves the runtime installer via `ownModule` (`runtime/install.node` on Node, `runtime/install` otherwise),
 * and installs the Nitro middleware whenever `etag || encodings.length > 0`.
 */

import { resolve } from "node:path"

import { ownModule } from "@vite-hub/internal/build/paths"
import { createNoExternalAddition, getDeploymentHost, isServerEnvironment, resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { detectHost } from "@vite-hub/internal/deployment"
import { resolveHost } from "@vite-hub/internal/hosting"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"

import { compressErrors, type CompressErrorCode } from "./errors.ts"
import { normalizeCompressOptions, type NormalizedCompressOptions } from "./options.ts"
import {
  assertCompressHost,
  resolveCompressPlan,
  type CompressHost,
  type ResolveCompressPlanOptions,
  type ResolvedCompressPlan,
  type StaticPrecompressOptions,
} from "./plan.ts"

import { createCompressOperations } from "./operations.ts"

import type { OperationContributingPlugin } from "@vite-hub/internal/operations"
import type { Plugin } from "vite"
import type { CompressMode, CompressOption, CompressOptions, CompressPolicy, Encoding } from "./types.ts"

const packageName = "@vite-hub/compress"
const pluginName = "@vite-hub/compress/vite"
const generatedNitroPlugin = ".vitehub/nitro/compress/plugin.mjs"
const mergeNoExternal = createNoExternalAddition(packageName)
const operationsModule = ownModule(import.meta.url, "operations")

/** Optional host context passed by `vitehub()` so `hubCompress` does not have to infer the target host. */
export interface HubCompressContext {
  host?: CompressHost
}

export { compressErrors, normalizeCompressOptions, resolveCompressPlan }
export type {
  CompressErrorCode,
  CompressHost,
  CompressMode,
  CompressOption,
  CompressOptions,
  CompressPolicy,
  Encoding,
  NormalizedCompressOptions,
  ResolveCompressPlanOptions,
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

function shouldInstall(plan: ResolvedCompressPlan): boolean {
  return plan.etag || plan.encodings.length > 0
}

function isCloudflarePlugin(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isCloudflarePlugin)
  if (!value || typeof value !== "object") return false
  const name: unknown = Reflect.get(value, "name")
  return typeof name === "string" && (name === "vite-plugin-cloudflare" || name.startsWith("vite-plugin-cloudflare:"))
}

function hasWorkerdCondition(config: object): boolean {
  const environments: unknown = Reflect.get(config, "environments")
  if (!environments || typeof environments !== "object") return false
  for (const name of ["nitro", "ssr"]) {
    const env: unknown = Reflect.get(environments, name)
    if (!env || typeof env !== "object") continue
    const resolveConfig: unknown = Reflect.get(env, "resolve")
    if (!resolveConfig || typeof resolveConfig !== "object") continue
    const conditions: unknown = Reflect.get(resolveConfig, "conditions")
    if (Array.isArray(conditions) && conditions.some(condition => condition === "workerd" || condition === "worker")) {
      return true
    }
  }
  return false
}

function resolveCompressHost(config: object, explicitHost?: CompressHost): CompressHost {
  if (explicitHost !== undefined) return explicitHost
  const nitro = Reflect.get(config, "nitro")
  const resolved = resolveHost({ hosting: getDeploymentHost(config), nitro }) ?? detectHost()
  if (resolved) return resolved
  if (isCloudflarePlugin(Reflect.get(config, "plugins")) || hasWorkerdCondition(config)) return "cloudflare"
  return "node"
}

/** Registers the app's Compress plan without installing a second response wrapper. */
export function compressOperationsPlugin(options: CompressOption, explicitHost?: CompressHost): Plugin & OperationContributingPlugin {
  let host = explicitHost
  let file: string | undefined
  async function configure(config: { root?: string }) {
    host = resolveCompressHost(config, explicitHost)
    file = resolve(resolveViteHubProjectRoot(config.root || process.cwd()), ".vitehub/nitro/compress/operations.mjs")
    await writeFileIfChanged(file, [
      `import { createCompressOperations } from ${JSON.stringify(operationsModule)}`,
      `export { createStandaloneOperationHandler } from ${JSON.stringify(operationsModule)}`,
      `export const compressOperations = createCompressOperations(${JSON.stringify(options)}, ${JSON.stringify(host)})`,
      "",
    ].join("\n"))
  }
  return {
    name: "vite-hub/compress-operations",
    vitehub: {
      operations: () => file ? [{
        export: "compressOperations",
        load: async () => createCompressOperations(options, host),
        module: file,
      }] : [],
    },
    config: { order: "pre", handler: configure },
    async configResolved(config) {
      if (resolveCompressHost(config, explicitHost) !== host) await configure(config)
    },
  }
}

function renderCompressNitroPlugin(
  host: CompressHost,
  builtPlan: ResolvedCompressPlan,
  devPlan: ResolvedCompressPlan,
): string {
  const runtimeModule = ownModule(import.meta.url, host === "node" ? "runtime/install.node" : "runtime/install")
  return [
    `import { installCompress } from ${JSON.stringify(runtimeModule)}`,
    "",
    `const builtPolicy = ${JSON.stringify(toRuntimePolicy(builtPlan))}`,
    `const devPolicy = ${JSON.stringify(toRuntimePolicy(devPlan))}`,
    "",
    "export default function viteHubCompressPlugin(nitroApp) {",
    "  if (import.meta.prerender) return",
    "  const policy = import.meta.dev ? devPolicy : builtPolicy",
    "  if (!policy.etag && policy.encodings.length === 0) return",
    "  installCompress(nitroApp, { ...policy, dev: import.meta.dev })",
    "}",
    "",
  ].join("\n")
}

/**
 * Vite plugin that validates compression options eagerly and configures Nitro compression for the target host.
 * Returns an empty array when `options` is `false`.
 */
export function hubCompress(options: CompressOption = true, context?: HubCompressContext): Plugin[] {
  const explicitHost = context?.host
  if (explicitHost !== undefined) assertCompressHost(explicitHost)
  const normalized = normalizeCompressOptions(options)
  if (!normalized) return []
  if (explicitHost !== undefined) resolveCompressPlan(options, explicitHost, { dev: false })

  let writtenFile: string | undefined
  let writtenHost: CompressHost | undefined
  let setStaticPrecompress = false

  const plugin: Plugin = {
    name: pluginName,
    enforce: "pre",
    config: {
      order: "pre",
      async handler(config, env) {
        writtenFile = undefined
        writtenHost = undefined
        setStaticPrecompress = false

        const configuredNitro = Reflect.get(config, "nitro")
        const host = resolveCompressHost(config, explicitHost)
        const builtPlan = resolveCompressPlan(options, host, { dev: false })
        const devPlan = resolveCompressPlan(options, host, { dev: true })
        if (!builtPlan || !devPlan) return
        if (!shouldInstall(builtPlan) && !shouldInstall(devPlan)) return

        const projectRoot = resolveViteHubProjectRoot(config.root || process.cwd())
        const file = resolve(projectRoot, generatedNitroPlugin)
        await writeFileIfChanged(file, renderCompressNitroPlugin(host, builtPlan, devPlan))
        writtenFile = file
        writtenHost = host

        const kit = createNitroServerKit(configuredNitro)
        kit.addPlugin(file, "start")
        if (env?.command !== "serve" && builtPlan.staticPrecompress && kit.config.compressPublicAssets === undefined) {
          kit.config.compressPublicAssets = builtPlan.staticPrecompress
          setStaticPrecompress = true
        }
        Reflect.set(config, "nitro", kit.config)
      },
    },
    async configResolved(config) {
      if (explicitHost !== undefined || !writtenFile) return
      const host = resolveCompressHost(config, undefined)
      if (host === writtenHost) return
      const builtPlan = resolveCompressPlan(options, host, { dev: false })
      const devPlan = resolveCompressPlan(options, host, { dev: true })
      if (!builtPlan || !devPlan) return
      await writeFileIfChanged(writtenFile, renderCompressNitroPlugin(host, builtPlan, devPlan))
      writtenHost = host
      if (setStaticPrecompress && !builtPlan.staticPrecompress) {
        const nitro: unknown = Reflect.get(config, "nitro")
        if (nitro && typeof nitro === "object") Reflect.deleteProperty(nitro, "compressPublicAssets")
        setStaticPrecompress = false
      }
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) } }
    },
  }

  return [plugin, compressOperationsPlugin(normalized, explicitHost)]
}
