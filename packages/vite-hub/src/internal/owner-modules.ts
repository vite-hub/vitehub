import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

import { selectContentStorage } from "@vite-hub/internal/build/content-storage"
import { resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { findDefinitionActivations } from "@vite-hub/internal/build/suffix-definitions"
import { featureDiscovery } from "@vite-hub/internal/features"
import { findContentEntry } from "@vite-hub/source/vite"
import { parseAst } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { assertFeaturePackages, importOptionalOwner, type OptionalFeature } from "./optional-owners.ts"

import type { Plugin } from "vite"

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

export const flagsImports = {
  runtime: "vite-hub/flags/runtime",
  operations: "vite-hub/flags/operations",
  database: "vite-hub/flags/database",
  types: "vite-hub/flags",
}

export const ownerModules = {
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
        if (selection.kind === "ambiguous" && !ownerModules.cmsVite) {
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
