import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

import { selectContentStorage } from "@vite-hub/internal/build/content-storage"
import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { findDefinitionActivations } from "@vite-hub/internal/build/suffix-definitions"
import { featureDiscovery } from "@vite-hub/internal/features"
import { findContentEntry } from "@vite-hub/source/vite"
import { parseAst } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { assertFeaturePackages, importOptionalOwner, isPackageInstalled, type OptionalFeature, type OptionalOwnerPackage } from "./optional-owners.ts"

import type { Plugin } from "vite"

export interface OwnerModules {
  agentVite: typeof import("@vite-hub/agent/vite") | undefined
  analyticsVite: typeof import("@vite-hub/analytics/vite") | undefined
  authConsole: typeof import("@vite-hub/auth/console") | undefined
  authVite: typeof import("@vite-hub/auth/vite") | undefined
  blobVite: typeof import("@vite-hub/blob/vite") | undefined
  browserVite: typeof import("@vite-hub/browser/vite") | undefined
  channelsVite: typeof import("@vite-hub/channels/vite") | undefined
  cmsVite: typeof import("@vite-hub/cms/vite") | undefined
  commentsVite: typeof import("@vite-hub/comments/vite") | undefined
  compressVite: typeof import("@vite-hub/compress/vite") | undefined
  connectionsVite: typeof import("@vite-hub/connections/vite") | undefined
  contentVite: typeof import("@vite-hub/content/vite") | undefined
  daemonVite: typeof import("@vite-hub/daemon/vite") | undefined
  databaseConfig: typeof import("@vite-hub/database/config") | undefined
  databaseVite: typeof import("@vite-hub/database/vite") | undefined
  emailVite: typeof import("@vite-hub/email/vite") | undefined
  flagsVite: typeof import("@vite-hub/flags/vite") | undefined
  formsVite: typeof import("@vite-hub/forms/vite") | undefined
  i18nNuxt: typeof import("@vite-hub/i18n/nuxt") | undefined
  i18nVite: typeof import("@vite-hub/i18n/vite") | undefined
  kvVite: typeof import("@vite-hub/kv/vite") | undefined
  markdownTemplateVite: typeof import("@vite-hub/markdown-template/vite") | undefined
  mcpVite: typeof import("@vite-hub/mcp/vite") | undefined
  paymentsVite: typeof import("@vite-hub/payments/vite") | undefined
  webPushVite: typeof import("@vite-hub/web-push/vite") | undefined
  queueVite: typeof import("@vite-hub/queue/vite") | undefined
  quotasVite: typeof import("@vite-hub/quotas/vite") | undefined
  rateLimitVite: typeof import("@vite-hub/rate-limit/vite") | undefined
  realtimeVite: typeof import("@vite-hub/realtime/vite") | undefined
  sandboxTaskVite: typeof import("@vite-hub/sandbox/task/vite") | undefined
  sandboxVite: typeof import("@vite-hub/sandbox/vite") | undefined
  scheduleVite: typeof import("@vite-hub/schedule/vite") | undefined
  searchVite: typeof import("@vite-hub/search/vite") | undefined
  syncVite: typeof import("@vite-hub/sync/vite") | undefined
  webContainerVite: typeof import("@vite-hub/web-container/vite") | undefined
  webhooksVite: typeof import("@vite-hub/webhooks/vite") | undefined
  workflowVite: typeof import("@vite-hub/workflow/vite") | undefined
  workspaceVite: typeof import("@vite-hub/workspace/vite") | undefined
}

export type OwnerModuleKey = keyof OwnerModules

const ownerModuleSpecs: Record<OwnerModuleKey, readonly [OptionalOwnerPackage, string]> = {
  agentVite: ["@vite-hub/agent", "@vite-hub/agent/vite"],
  analyticsVite: ["@vite-hub/analytics", "@vite-hub/analytics/vite"],
  authConsole: ["@vite-hub/auth", "@vite-hub/auth/console"],
  authVite: ["@vite-hub/auth", "@vite-hub/auth/vite"],
  blobVite: ["@vite-hub/blob", "@vite-hub/blob/vite"],
  browserVite: ["@vite-hub/browser", "@vite-hub/browser/vite"],
  channelsVite: ["@vite-hub/channels", "@vite-hub/channels/vite"],
  cmsVite: ["@vite-hub/cms", "@vite-hub/cms/vite"],
  commentsVite: ["@vite-hub/comments", "@vite-hub/comments/vite"],
  compressVite: ["@vite-hub/compress", "@vite-hub/compress/vite"],
  connectionsVite: ["@vite-hub/connections", "@vite-hub/connections/vite"],
  contentVite: ["@vite-hub/content", "@vite-hub/content/vite"],
  daemonVite: ["@vite-hub/daemon", "@vite-hub/daemon/vite"],
  databaseConfig: ["@vite-hub/database", "@vite-hub/database/config"],
  databaseVite: ["@vite-hub/database", "@vite-hub/database/vite"],
  emailVite: ["@vite-hub/email", "@vite-hub/email/vite"],
  flagsVite: ["@vite-hub/flags", "@vite-hub/flags/vite"],
  formsVite: ["@vite-hub/forms", "@vite-hub/forms/vite"],
  i18nNuxt: ["@vite-hub/i18n", "@vite-hub/i18n/nuxt"],
  i18nVite: ["@vite-hub/i18n", "@vite-hub/i18n/vite"],
  kvVite: ["@vite-hub/kv", "@vite-hub/kv/vite"],
  markdownTemplateVite: ["@vite-hub/markdown-template", "@vite-hub/markdown-template/vite"],
  mcpVite: ["@vite-hub/mcp", "@vite-hub/mcp/vite"],
  paymentsVite: ["@vite-hub/payments", "@vite-hub/payments/vite"],
  webPushVite: ["@vite-hub/web-push", "@vite-hub/web-push/vite"],
  queueVite: ["@vite-hub/queue", "@vite-hub/queue/vite"],
  quotasVite: ["@vite-hub/quotas", "@vite-hub/quotas/vite"],
  rateLimitVite: ["@vite-hub/rate-limit", "@vite-hub/rate-limit/vite"],
  realtimeVite: ["@vite-hub/realtime", "@vite-hub/realtime/vite"],
  sandboxTaskVite: ["@vite-hub/sandbox", "@vite-hub/sandbox/task/vite"],
  sandboxVite: ["@vite-hub/sandbox", "@vite-hub/sandbox/vite"],
  scheduleVite: ["@vite-hub/schedule", "@vite-hub/schedule/vite"],
  searchVite: ["@vite-hub/search", "@vite-hub/search/vite"],
  syncVite: ["@vite-hub/sync", "@vite-hub/sync/vite"],
  webContainerVite: ["@vite-hub/web-container", "@vite-hub/web-container/vite"],
  webhooksVite: ["@vite-hub/webhooks", "@vite-hub/webhooks/vite"],
  workflowVite: ["@vite-hub/workflow", "@vite-hub/workflow/vite"],
  workspaceVite: ["@vite-hub/workspace", "@vite-hub/workspace/vite"],
}

function isOptionalOwnerLoadFallback(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false
  return error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND" || error.code === "ERR_REQUIRE_ASYNC_MODULE"
}

/** Creates a lazy `ownerModules` container backed by synchronous `require(esm)` on Node 24+. */
export function createLazyOwnerModules(
  loadSync: (specifier: string) => unknown,
  isInstalled: (packageName: OptionalOwnerPackage) => boolean = isPackageInstalled,
): { has: (key: OwnerModuleKey) => boolean, modules: OwnerModules } {
  const overrides = new Map<OwnerModuleKey, unknown>()
  const loaded = new Map<OwnerModuleKey, unknown>()
  const target: Partial<OwnerModules> = {}
  // SAFETY: Object.keys on ownerModuleSpecs returns only the declared OwnerModuleKey property names.
  const keys = Object.keys(ownerModuleSpecs) as OwnerModuleKey[]
  for (const key of keys) {
    const [packageName, specifier] = ownerModuleSpecs[key]
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      get() {
        if (overrides.has(key)) return overrides.get(key)
        if (loaded.has(key)) return loaded.get(key)
        if (!isInstalled(packageName)) return undefined
        try {
          const mod = loadSync(specifier)
          loaded.set(key, mod)
          return mod
        }
        catch (error) {
          if (isOptionalOwnerLoadFallback(error)) return undefined
          throw error
        }
      },
      set(value: unknown) {
        overrides.set(key, value)
      },
    })
  }
  // SAFETY: Every key of OwnerModules is defined above with a getter returning the matching owner module or undefined.
  const modules = target as OwnerModules
  const has = (key: OwnerModuleKey): boolean => {
    if (overrides.has(key)) return overrides.get(key) !== undefined
    if (loaded.has(key)) return loaded.get(key) !== undefined
    return isInstalled(ownerModuleSpecs[key][0])
  }
  return { has, modules }
}

async function loadEagerOwnerModules(): Promise<OwnerModules> {
  const [
    agentVite,
    analyticsVite,
    authConsole,
    authVite,
    blobVite,
    browserVite,
    channelsVite,
    cmsVite,
    commentsVite,
    compressVite,
    connectionsVite,
    contentVite,
    daemonVite,
    databaseConfig,
    databaseVite,
    emailVite,
    flagsVite,
    formsVite,
    i18nNuxt,
    i18nVite,
    kvVite,
    markdownTemplateVite,
    mcpVite,
    paymentsVite,
    webPushVite,
    queueVite,
    quotasVite,
    rateLimitVite,
    realtimeVite,
    sandboxTaskVite,
    sandboxVite,
    scheduleVite,
    searchVite,
    syncVite,
    webContainerVite,
    webhooksVite,
    workflowVite,
    workspaceVite,
  ] = await Promise.all([
    importOptionalOwner("@vite-hub/agent", () => import("@vite-hub/agent/vite")),
    importOptionalOwner("@vite-hub/analytics", () => import("@vite-hub/analytics/vite")),
    importOptionalOwner("@vite-hub/auth", () => import("@vite-hub/auth/console")),
    importOptionalOwner("@vite-hub/auth", () => import("@vite-hub/auth/vite")),
    importOptionalOwner("@vite-hub/blob", () => import("@vite-hub/blob/vite")),
    importOptionalOwner("@vite-hub/browser", () => import("@vite-hub/browser/vite")),
    importOptionalOwner("@vite-hub/channels", () => import("@vite-hub/channels/vite")),
    importOptionalOwner("@vite-hub/cms", () => import("@vite-hub/cms/vite")),
    importOptionalOwner("@vite-hub/comments", () => import("@vite-hub/comments/vite")),
    importOptionalOwner("@vite-hub/compress", () => import("@vite-hub/compress/vite")),
    importOptionalOwner("@vite-hub/connections", () => import("@vite-hub/connections/vite")),
    importOptionalOwner("@vite-hub/content", () => import("@vite-hub/content/vite")),
    importOptionalOwner("@vite-hub/daemon", () => import("@vite-hub/daemon/vite")),
    importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/config")),
    importOptionalOwner("@vite-hub/database", () => import("@vite-hub/database/vite")),
    importOptionalOwner("@vite-hub/email", () => import("@vite-hub/email/vite")),
    importOptionalOwner("@vite-hub/flags", () => import("@vite-hub/flags/vite")),
    importOptionalOwner("@vite-hub/forms", () => import("@vite-hub/forms/vite")),
    importOptionalOwner("@vite-hub/i18n", () => import("@vite-hub/i18n/nuxt")),
    importOptionalOwner("@vite-hub/i18n", () => import("@vite-hub/i18n/vite")),
    importOptionalOwner("@vite-hub/kv", () => import("@vite-hub/kv/vite")),
    importOptionalOwner("@vite-hub/markdown-template", () => import("@vite-hub/markdown-template/vite")),
    importOptionalOwner("@vite-hub/mcp", () => import("@vite-hub/mcp/vite")),
    importOptionalOwner("@vite-hub/payments", () => import("@vite-hub/payments/vite")),
    importOptionalOwner("@vite-hub/web-push", () => import("@vite-hub/web-push/vite")),
    importOptionalOwner("@vite-hub/queue", () => import("@vite-hub/queue/vite")),
    importOptionalOwner("@vite-hub/quotas", () => import("@vite-hub/quotas/vite")),
    importOptionalOwner("@vite-hub/rate-limit", () => import("@vite-hub/rate-limit/vite")),
    importOptionalOwner("@vite-hub/realtime", () => import("@vite-hub/realtime/vite")),
    importOptionalOwner("@vite-hub/sandbox", () => import("@vite-hub/sandbox/task/vite")),
    importOptionalOwner("@vite-hub/sandbox", () => import("@vite-hub/sandbox/vite")),
    importOptionalOwner("@vite-hub/schedule", () => import("@vite-hub/schedule/vite")),
    importOptionalOwner("@vite-hub/search", () => import("@vite-hub/search/vite")),
    importOptionalOwner("@vite-hub/sync", () => import("@vite-hub/sync/vite")),
    importOptionalOwner("@vite-hub/web-container", () => import("@vite-hub/web-container/vite")),
    importOptionalOwner("@vite-hub/webhooks", () => import("@vite-hub/webhooks/vite")),
    importOptionalOwner("@vite-hub/workflow", () => import("@vite-hub/workflow/vite")),
    importOptionalOwner("@vite-hub/workspace", () => import("@vite-hub/workspace/vite")),
  ])
  return {
    agentVite,
    analyticsVite,
    authConsole,
    authVite,
    blobVite,
    browserVite,
    channelsVite,
    cmsVite,
    commentsVite,
    compressVite,
    connectionsVite,
    contentVite,
    daemonVite,
    databaseConfig,
    databaseVite,
    emailVite,
    flagsVite,
    formsVite,
    i18nNuxt,
    i18nVite,
    kvVite,
    markdownTemplateVite,
    mcpVite,
    paymentsVite,
    webPushVite,
    queueVite,
    quotasVite,
    rateLimitVite,
    realtimeVite,
    sandboxTaskVite,
    sandboxVite,
    scheduleVite,
    searchVite,
    syncVite,
    webContainerVite,
    webhooksVite,
    workflowVite,
    workspaceVite,
  }
}

export const flagsImports = {
  runtime: "vite-hub/flags/runtime",
  operations: "vite-hub/flags/operations",
  database: "vite-hub/flags/database",
  types: "vite-hub/flags",
}

const ownerState = process.env.VITEST
  ? (() => {
      let modules!: OwnerModules
      return {
        init: async () => { modules = await loadEagerOwnerModules() },
        getModules: () => modules,
        has: (key: OwnerModuleKey) => modules[key] !== undefined,
      }
    })()
  : (() => {
      const ownerRequire = createRequire(import.meta.url)
      const lazy = createLazyOwnerModules(specifier => ownerRequire(specifier), isPackageInstalled)
      return {
        init: undefined,
        getModules: () => lazy.modules,
        has: lazy.has,
      }
    })()

if (ownerState.init) await ownerState.init()

export const ownerModules: OwnerModules = ownerState.getModules()

/** Checks whether an optional owner module is available without loading it in production. */
export function hasOwnerModule(key: OwnerModuleKey): boolean {
  return ownerState.has(key)
}

/** Whether the app has a `server/sync/` folder. The Nuxt module then imports `useSync`. */
export function hasSyncDirectory(projectRoot: string, serverDirs: readonly string[] | undefined): boolean {
  return (serverDirs ?? ["server"]).some(directory => existsSync(resolve(projectRoot, directory, "sync")))
}

/** Whether the app has a `server/events/` folder. Events then needs `@vite-hub/database`. */
export function hasEventsDirectory(projectRoot: string, serverDirs: readonly string[] | undefined): boolean {
  return (serverDirs ?? ["server"]).some(directory => existsSync(resolve(projectRoot, directory, "events")))
}

function asResolvedViteHubConfig<T extends object>(config: T): T & { [VITEHUB_PROJECT_ROOT]?: string, [VITEHUB_SERVER_DIRS]?: string[] } {
  // SAFETY: The resolved config keeps ViteHub's shared keys from the config hook.
  return config as T & { [VITEHUB_PROJECT_ROOT]?: string, [VITEHUB_SERVER_DIRS]?: string[] }
}

/**
 * Comments, Forms, Payments, Quotas, Search, Sync, Webhooks, and Content are on when the app has `server/comments.ts`,
 * `server/payments.ts`, `server/quotas.ts`, a Definition file directly in `server/forms/`, `server/search/`,
 * `server/sync/`, or `server/webhooks/`, or `server/content.ts`, as the owner packages read them. A `server/content.ts`
 * whose `defineContent()` has `collections` and no `workspace` also needs `@vite-hub/cms`, which adds the default store.
 * This plugin fails the build when such a file exists but its package is not installed.
 */
export function optionalOwnerEntriesPlugin(options: { database?: boolean } = {}): Plugin {
  return {
    name: "vite-hub/optional-owner-entries",
    async configResolved(config) {
      const viteConfig = asResolvedViteHubConfig(config)
      const projectRoot = viteConfig[VITEHUB_PROJECT_ROOT] ? resolve(viteConfig[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      const serverDirs = viteConfig[VITEHUB_SERVER_DIRS]
      const content = await findContentEntry({ projectRoot, serverDirs: serverDirs?.slice() })
      const features: OptionalFeature[] = []
      const has = (id: "comments" | "flags" | "forms" | "payments" | "quotas" | "search" | "sync" | "webhooks") => findDefinitionActivations(featureDiscovery(id), projectRoot, serverDirs ?? ["server"]).length > 0
      if (has("comments")) features.push("comments", "database")
      if (has("flags")) features.push("flags", "database")
      if (has("forms")) {
        features.push("forms")
        if (options.database !== false) features.push("database")
      }
      if (has("payments")) features.push("payments", "database")
      if (has("search")) features.push("search", "database")
      if (has("sync")) features.push("sync", "database")
      if (has("quotas")) features.push("quotas", "database")
      if (has("webhooks")) features.push("webhooks")
      if (hasEventsDirectory(projectRoot, serverDirs)) features.push("database")
      if (content) {
        features.push("content")
        const selection = selectContentStorage(readFileSync(content, "utf8"), content, parseAst)
        if (selection.kind === "ambiguous" && !hasOwnerModule("cmsVite")) {
          throw viteHubErrorDiagnostics.VITE_HUB_CONTENT_STORE_AMBIGUOUS({ file: selection.file })
        }
        if (selection.kind === "default") features.push("cms", "database", "workspace")
      }
      assertFeaturePackages([...new Set(features)], {}, false)
    },
  }
}

/** With `comments: false`, a `server/comments.ts` would do nothing, so the build says so instead. */
export function commentsOffPlugin(): Plugin {
  return {
    name: "vite-hub/comments-off",
    configResolved(config) {
      const viteConfig = asResolvedViteHubConfig(config)
      const projectRoot = viteConfig[VITEHUB_PROJECT_ROOT] ? resolve(viteConfig[VITEHUB_PROJECT_ROOT]) : resolveViteHubProjectRoot(config.root)
      const file = findDefinitionActivations(featureDiscovery("comments"), projectRoot, viteConfig[VITEHUB_SERVER_DIRS] ?? ["server"])[0]
      if (file) throw viteHubErrorDiagnostics.VITE_HUB_B0019({ message: `[vitehub] \`comments: false\` turns Comments off, but the app has ${file}. Remove the file, or remove \`comments: false\`.` })
    },
  }
}

const ownerFacadeFeatures = new Map<string, OptionalFeature>(Object.entries({
  "analytics": "analytics",
  "blob": "blob",
  "browser": "browser",
  "channels": "channels",
  "compress": "compress",
  "connections": "connections",
  "console/ui": "console ui",
  "choices": "choices",
  "daemon": "daemon",
  "device": "device",
  "email": "email",
  "events": "database",
  "forge": "forge",
  "flags": "flags",
  "forms": "forms",
  "quotas": "quotas",
  "gateways": "gateways",
  "kv": "kv",
  "markdown-template": "markdown-template",
  "mcp": "mcp",
  "payments": "payments",
  "presets": "presets",
  "web-push": "webPush",
  "queue": "queue",
  "rate-limit": "rateLimit",
  "sandbox": "sandbox",
  "search": "search",
  "shell": "shell",
  "sync": "sync",
  "ui": "ui",
  "webhooks": "webhooks",
  "workflow": "workflow",
} satisfies Record<string, OptionalFeature>))

const ownerFacade = new RegExp(`^vite-hub/(${[...ownerFacadeFeatures.keys()].join("|")})(?:/|$)`)
const markdownTemplateFile = /\.template\.md$/
const optionalOwnerImport = new RegExp(`${ownerFacade.source}|${markdownTemplateFile.source}`)

/** The feature of a `vite-hub` subpath that re-exports an optional owner package, such as `vite-hub/kv`. */
export function ownerFacadeFeature(specifier: string): OptionalFeature | undefined {
  const root = ownerFacade.exec(specifier)?.[1]
  return root === undefined ? undefined : ownerFacadeFeatures.get(root)
}

/**
 * The `vite-hub` facades of optional owners, such as `vite-hub/kv` and `vite-hub/ui`, import packages that the app
 * installs. A `.template.md` import needs `@vite-hub/markdown-template`. This plugin fails such an import with the
 * install command when the app did not install the packages.
 */
export function optionalOwnerImportsPlugin(): Plugin {
  return {
    name: "vite-hub/optional-owner-imports",
    enforce: "pre",
    resolveId: {
      filter: { id: optionalOwnerImport },
      handler(source) {
        const feature = markdownTemplateFile.test(source) ? "markdown-template" : ownerFacadeFeature(source)
        if (feature) assertFeaturePackages([feature])
      },
    },
  }
}
