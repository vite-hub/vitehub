import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { isRecordOrFunction } from "@vite-hub/internal/object"

import frameworkPackageManifest from "../../package.json" with { type: "json" }
import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { disabledRedisDriver, disabledUpstashDriver, hasRedisStore, hasUpstashStore, redisDriverSpecifier, upstashDriverSpecifier } from "./kv-runtime.ts"
import { forgetPackageChecks, isPackageInstalled, optionalFeaturePackages, requireOptionalOwner } from "./optional-owners.ts"
import { ownerFacadeFeature, ownerModules } from "./owner-modules.ts"

import type { EnvVitePlugin } from "@vite-hub/env/vite"
import type { ViteHubProviderImportContributor } from "@vite-hub/internal/build/vite"
import type { KVOptions } from "@vite-hub/kv/config"
import type { Plugin } from "vite"

type FrameworkDependencyName = Extract<keyof typeof frameworkPackageManifest.dependencies | keyof typeof frameworkPackageManifest.peerDependencies, `@vite-hub/${string}`>

const generatedOwnerPackageAccess = {
  "@vite-hub/agent": true,
  "@vite-hub/analytics": true,
  "@vite-hub/auth": true,
  "@vite-hub/blob": true,
  "@vite-hub/bundle": false,
  "@vite-hub/browser": true,
  "@vite-hub/sandbox": true,
  "@vite-hub/channels": true,
  "@vite-hub/cli": false,
  "@vite-hub/cms": true,
  "@vite-hub/comments": true,
  "@vite-hub/compress": true,
  "@vite-hub/connections": true,
  "@vite-hub/content": true,
  "@vite-hub/daemon": true,
  "@vite-hub/database": true,
  "@vite-hub/choices": true,
  "@vite-hub/device": false,
  "@vite-hub/docs": true,
  "@vite-hub/email": true,
  "@vite-hub/env": true,
  "@vite-hub/forge": true,
  "@vite-hub/flags": true,
  "@vite-hub/forms": true,
  "@vite-hub/gateways": true,
  "@vite-hub/i18n": true,
  "@vite-hub/kv": true,
  "@vite-hub/markdown-template": true,
  "@vite-hub/mcp": true,
  "@vite-hub/payments": true,
  "@vite-hub/quotas": true,
  "@vite-hub/presets": true,
  "@vite-hub/web-push": true,
  "@vite-hub/queue": true,
  "@vite-hub/rate-limit": true,
  "@vite-hub/realtime": true,
  "@vite-hub/runtime": true,
  "@vite-hub/schedule": true,
  "@vite-hub/search": true,
  "@vite-hub/shell": true,
  "@vite-hub/source": true,
  "@vite-hub/sync": true,
  "@vite-hub/ui": true,
  "@vite-hub/web-container": false,
  "@vite-hub/webhooks": true,
  "@vite-hub/workflow": true,
  "@vite-hub/workspace": true,
} satisfies Record<FrameworkDependencyName, boolean>

const generatedOwnerPackageNames = Object.entries(generatedOwnerPackageAccess)
  .filter(([, allowed]) => allowed)
  .map(([name]) => name)

const generatedOwnerPackageSet = new Set(generatedOwnerPackageNames)

let generatedOwnerProviderImportAliases: Record<string, string> | undefined

function getGeneratedOwnerProviderImportAliases(): Record<string, string> {
  return generatedOwnerProviderImportAliases ??= Object.fromEntries(generatedOwnerPackageNames.flatMap((packageName) => {
    if (!isPackageInstalled(packageName)) return []
    const manifestPath = fileURLToPath(import.meta.resolve(`${packageName}/package.json`))
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"))
    if (!isRecordOrFunction(manifest) || !("exports" in manifest)) return []
    const packageExports = manifest.exports
    if (!isRecordOrFunction(packageExports)) return []
    return Object.keys(packageExports).flatMap((subpath) => {
      if (subpath !== "." && !subpath.startsWith("./")) return []
      const specifier = subpath === "." ? packageName : `${packageName}/${subpath.slice(2)}`
      try {
        return [[specifier, fileURLToPath(import.meta.resolve(specifier))] as const]
      }
      catch {
        return []
      }
    })
  }))
}

const frameworkVirtualImporters = new Set([
  "\0#vitehub/auth/server",
  "\0#vitehub/env/server",
  "\0#vitehub/env/description",
  "\0#vitehub/schedule/registry",
  "\0virtual:vitehub-agent-cloudflare-state-exports",
])

const frameworkPackageName = "vite-hub"
const frameworkPackageRoot = new URL(".", import.meta.resolve(`${frameworkPackageName}/package.json`))

function packageExportImportTarget(target: unknown): string | undefined {
  if (typeof target === "string") return target
  if (!target || typeof target !== "object" || Array.isArray(target)) return undefined
  const importTarget = Reflect.get(target, "import")
  return typeof importTarget === "string" ? importTarget : undefined
}

export function exactSpecifier(specifier: string): RegExp {
  return new RegExp(`^${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)
}

function frameworkExportAliases(include: (importTarget: string) => boolean): [string, string][] {
  return Object.entries(frameworkPackageManifest.exports).flatMap(([subpath, target]): [string, string][] => {
    const importTarget = packageExportImportTarget(target)
    if (!subpath.startsWith("./") || importTarget === undefined || !include(importTarget)) return []
    return [[`${frameworkPackageName}/${subpath.slice(2)}`, fileURLToPath(new URL(importTarget, frameworkPackageRoot))]]
  })
}

export const frameworkProviderImportAliases: Record<string, string> = Object.fromEntries(
  frameworkExportAliases(importTarget => importTarget.endsWith(".js"))
    .sort(([left], [right]) => right.length - left.length),
)
const frameworkAssetImportAliases = Object.fromEntries(frameworkExportAliases(importTarget => !importTarget.endsWith(".js")))
const allFrameworkAliases: readonly [string, string][] = Object.entries({ ...frameworkProviderImportAliases, ...frameworkAssetImportAliases })

export function activeFrameworkAliases(blobEnabled: boolean): Map<string, string> {
  const featureInstalled = new Map<string, boolean>()
  const aliases = new Map<string, string>()
  for (const [specifier, replacement] of allFrameworkAliases) {
    if (!blobEnabled && specifier === "vite-hub/blob") continue
    const feature = ownerFacadeFeature(specifier)
    if (feature) {
      let installed = featureInstalled.get(feature)
      if (installed === undefined) {
        installed = optionalFeaturePackages[feature].every(isPackageInstalled)
        featureInstalled.set(feature, installed)
      }
      if (!installed) continue
    }
    aliases.set(specifier, replacement)
  }
  return aliases
}

function buildProviderFacadeMap(aliases: Record<string, string>): Map<string, string> {
  const facadeTargets = new Set<string>()
  const map = new Map<string, string>()
  for (const specifier in aliases) {
    if (!Object.hasOwn(frameworkProviderImportAliases, specifier)) continue
    const frameworkFacade = frameworkProviderImportAliases[specifier]
    if (!frameworkFacade) continue
    const providerFacade = aliases[specifier]!
    facadeTargets.add(providerFacade)
    map.set(frameworkFacade, providerFacade)
    map.set(specifier, providerFacade)
  }
  if (facadeTargets.size) {
    for (const specifier in aliases) {
      const target = aliases[specifier]!
      if (facadeTargets.has(target)) map.set(specifier, target)
    }
  }
  return map
}

function escapeRegExp(value: string): string {
  return value.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&")
}

const frameworkDependencyIds = [
  /^(?:vite-hub(?:\/|$)|@vite-hub\/|nitro(?:\/|$)|h3(?:\/|$)|#vitehub\/)/,
  new RegExp(`^${escapeRegExp(fileURLToPath(frameworkPackageRoot))}`),
]

export const optInImports: Map<string, { feature: "blob" | "kv", name: "Blob" | "KV", specifier: string }> = new Map(
  ([["blob", "Blob"], ["kv", "KV"]] as const).flatMap(([feature, name]) => {
    const specifier = `vite-hub/${feature}`
    const facade = frameworkProviderImportAliases[specifier]
    const entry = { feature, name, specifier }
    return facade !== undefined ? [[specifier, entry] as const, [facade, entry] as const] : [[specifier, entry] as const]
  }),
)
export const optInImportIds: RegExp = new RegExp(`^(?:${[...optInImports.keys()].map(escapeRegExp).join("|")})$`)

const disabledWorkspaceBlobId = "\0vite-hub/workspace-blob-disabled"
const blobUnavailableMessage = "[vitehub] Blob is unavailable for this host. Configure an explicit Blob store before using Blob APIs or Agent Capabilities."

let cachedWorkspaceStoreDir: string | undefined

function workspaceStoreDir(): string | undefined {
  if (!isPackageInstalled("@vite-hub/workspace")) {
    cachedWorkspaceStoreDir = undefined
    return undefined
  }
  return cachedWorkspaceStoreDir ??= `${dirname(fileURLToPath(import.meta.resolve("@vite-hub/workspace/blob-database"))).replace(/\\/g, "/")}/`
}

export function isWorkspaceStoreModule(importer: string | undefined): boolean {
  const dir = workspaceStoreDir()
  return Boolean(importer && dir && importer.replace(/\\/g, "/").startsWith(dir))
}

const nitroImport = /^nitro(?:\/|$)/
const h3Import = /^h3(?:\/|$)/
let nitroFallbackImporters: { h3: string, nitro: string } | undefined

function getNitroFallbackImporter(id: string): string | undefined {
  if (!nitroImport.test(id) && !h3Import.test(id)) return
  nitroFallbackImporters ??= {
    h3: fileURLToPath(import.meta.resolve("nitro/package.json")),
    nitro: fileURLToPath(import.meta.resolve("vite-hub/package.json")),
  }
  return nitroImport.test(id) ? nitroFallbackImporters.nitro : nitroFallbackImporters.h3
}

export function isGeneratedImporter(importer: string | undefined): boolean {
  const normalized = importer?.replace(/\\/g, "/")
  return Boolean(normalized && (/(?:^|\/)\.vitehub(?:\/|$)/.test(normalized) || frameworkVirtualImporters.has(normalized)))
}

export function configureProviderOptionalImportAliases(
  aliases: Record<string, string>,
  options: { kv?: boolean | KVOptions },
  configuredKV: KVOptions | undefined,
  hosting: string | undefined,
): void {
  const effectiveKV = configuredKV ?? options.kv
  const kv = effectiveKV
    ? requireOptionalOwner(ownerModules.kvVite, "kv").resolveKVViteConfig(effectiveKV === true ? undefined : effectiveKV, { hosting }).kv
    : false
  if (hasUpstashStore(kv)) delete aliases[upstashDriverSpecifier]
  else aliases[upstashDriverSpecifier] = disabledUpstashDriver
  if (hasRedisStore(kv)) delete aliases[redisDriverSpecifier]
  else aliases[redisDriverSpecifier] = disabledRedisDriver
}

export function createTrackedProviderAliases(): { aliases: Record<string, string>, version: () => number } {
  let count = 0
  const aliases = new Proxy<Record<string, string>>({}, {
    set(target, property, value) {
      count++
      return Reflect.set(target, property, value)
    },
    deleteProperty(target, property) {
      count++
      return Reflect.deleteProperty(target, property)
    },
  })
  return { aliases, version: () => count }
}

export function frameworkDependencyResolver(
  options: { kv?: boolean | KVOptions },
  envPlugin: EnvVitePlugin | undefined,
  providerImportAliases: Record<string, string>,
  getProviderAliasesVersion: () => number,
  blobEnabled: boolean,
  configuredKV: KVOptions | undefined,
  kvHosting: string | undefined,
): Plugin & ViteHubProviderImportContributor {
  let activeAliases: Map<string, string> | undefined
  let cachedProviderVersion = -1
  let providerFacadeMap = new Map<string, string>()

  const getActiveAliases = () => activeAliases ??= activeFrameworkAliases(blobEnabled)
  const resolveProviderFacade = (id: string) => {
    const version = getProviderAliasesVersion()
    if (version !== cachedProviderVersion) {
      providerFacadeMap = buildProviderFacadeMap(providerImportAliases)
      cachedProviderVersion = version
    }
    return providerFacadeMap.get(id)
  }

  return {
    name: "vite-hub/dependencies",
    vitehub: {
      providerOutput: {
        getImportAliases: getGeneratedOwnerProviderImportAliases,
      },
    },
    enforce: "pre",
    closeBundle() {
      forgetPackageChecks()
      cachedWorkspaceStoreDir = undefined
      activeAliases = undefined
    },
    configResolved(config) {
      if (envPlugin && config.root) {
        const envProjectRoot = envPlugin.api.resolveProjectRoot(config.root)
        providerImportAliases["#vitehub/env/server"] = resolve(envProjectRoot, ".vitehub/env/server.mjs")
        providerImportAliases["#vitehub/env/description"] = resolve(envProjectRoot, ".vitehub/env/description.mjs")
      }
      configureProviderOptionalImportAliases(
        providerImportAliases,
        options,
        configuredKV,
        kvHosting,
      )
      cachedProviderVersion = -1
    },
    resolveId: {
      filter: { id: frameworkDependencyIds },
      handler(id, importer, resolveOptions) {
        if (!blobEnabled && id === "@vite-hub/blob") {
          if (isWorkspaceStoreModule(importer)) return disabledWorkspaceBlobId
          throw viteHubErrorDiagnostics.VITE_HUB_R0075({ message: blobUnavailableMessage })
        }
        const providerFacade = resolveProviderFacade(id)
        if (providerFacade) return providerFacade
        if (id.startsWith("vite-hub/")) {
          const facade = getActiveAliases().get(id)
          if (facade) return this.resolve(facade, importer, { ...resolveOptions, skipSelf: true })
        }
        if (!isGeneratedImporter(importer)) return
        const nitroFallbackImporter = getNitroFallbackImporter(id)
        if (nitroFallbackImporter) {
          const options = { ...resolveOptions, skipSelf: true }
          return this.resolve(id, importer, options).then(resolved => resolved ?? this.resolve(id, nitroFallbackImporter, options))
        }
        const isFrameworkPackageImport = id === frameworkPackageName || id.startsWith(`${frameworkPackageName}/`)
        const isOwnerPackageImport = id.startsWith("@vite-hub/") && generatedOwnerPackageSet.has(id.split("/", 2).join("/"))
        if (!isFrameworkPackageImport && !isOwnerPackageImport) return
        return fileURLToPath(import.meta.resolve(id))
      },
    },
    load: {
      filter: { id: /^\0vite-hub\/workspace-blob-disabled$/ },
      handler() {
        return `export const blob = undefined; throw Object.assign(new Error(${JSON.stringify(blobUnavailableMessage)}), { code: "VITE_HUB_R0075" })`
      },
    },
  }
}
