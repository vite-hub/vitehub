import { packageInfos, readPackageManifest } from "./utils/repo"

export type PublicPackageExportKind
  = | "cli"
    | "framework-hook"
    | "svelte-source"
    | "node-import"
    | "provider-specific"
    | "static-asset"

export interface PublicPackageExportContract {
  kind: PublicPackageExportKind
  optionalDeclarationPeers: readonly string[]
  optionalRuntimePeers: readonly string[]
  packageName: string
  specifier: string
  subpath: string
  target: string
}

export interface PublicPackageBinContract {
  binName: string
  packageName: string
  target: string
}

type OptionalPeerUsage = "both" | "declaration" | "runtime"

const contentEditorPeers = {
  "@tiptap/core": "both",
  "@tiptap/extension-image": "both",
  "@tiptap/extension-list": "both",
  "@tiptap/extension-table": "both",
  "@tiptap/pm": "both",
  "@tiptap/starter-kit": "both",
} satisfies Readonly<Record<string, OptionalPeerUsage>>

const markdownEditorPeers = {
  "@floating-ui/dom": "both",
  "@tiptap/core": "both",
  "@tiptap/extension-drag-handle": "both",
  "@tiptap/extension-drag-handle-vue-3": "both",
  "@tiptap/extension-image": "both",
  "@tiptap/extension-list": "both",
  "@tiptap/extension-table": "both",
  "@tiptap/pm": "both",
  "@tiptap/starter-kit": "both",
  "@tiptap/vue-3": "both",
} satisfies Readonly<Record<string, OptionalPeerUsage>>

const markdownEditorCorePeers = {
  "@floating-ui/dom": "both",
  "@tiptap/core": "both",
  "@tiptap/extension-image": "both",
  "@tiptap/extension-list": "both",
  "@tiptap/pm": "both",
} satisfies Readonly<Record<string, OptionalPeerUsage>>

const optionalPeerUsage = new Map<string, Readonly<Record<string, OptionalPeerUsage>>>([
  ["@vite-hub/agent", { "@vite-hub/workflow": "declaration" }],
  ["@vite-hub/agent/server/internal", { "@vite-hub/workflow": "declaration" }],
  ["@vite-hub/agent/cli", { "vite": "both" }],
  ["@vite-hub/agent/observability", { "evlog": "both" }],
  ["@vite-hub/agent/observability/host", { "evlog": "both" }],
  ["@vite-hub/agent/observability/posthog", { "evlog": "both", "posthog-node": "both" }],
  ["@vite-hub/agent/eval", { "evalite": "both", "vitest": "both" }],
  ["@vite-hub/agent/test/emulate-models", { "@emulators/ai": "declaration" }],
  ["@vite-hub/agent/invocations/drizzle", { "drizzle-orm": "both" }],
  ["@vite-hub/agent/invocations/database", { "@vite-hub/database": "both", "drizzle-orm": "both" }],
  ["@vite-hub/agent/invocations/postgres", { "drizzle-orm": "both" }],
  ["@vite-hub/agent/state/postgres", { "@vite-hub/database": "runtime", "drizzle-orm": "runtime" }],
  ["@vite-hub/agent/react", { "@ai-sdk/react": "both", "react": "both" }],
  ["@vite-hub/agent/svelte", { "@ai-sdk/svelte": "both", "svelte": "both" }],
  ["@vite-hub/auth/react", { "@types/react": "declaration", "react": "both" }],
  ["@vite-hub/auth/svelte", { "svelte": "both" }],
  ["@vite-hub/agent/ui", { "@json-render/core": "both", "@json-render/vue": "runtime", "@vite-hub/forms": "both", "zod": "runtime" }],
  ["@vite-hub/agent/ui/vue", { "@json-render/vue": "both", "@ui-sdk/vue": "runtime", "@vite-hub/forms": "both", "zod": "runtime" }],
  ["@vite-hub/analytics/database", { "drizzle-orm": "both" }],
  ["@vite-hub/analytics/drivers/database", { "drizzle-orm": "both" }],
  ["@vite-hub/auth/agent", { "@vite-hub/agent": "both" }],
  ["@vite-hub/auth/database", { "@vite-hub/database": "runtime" }],
  ["@vite-hub/auth/mcp", { "@better-auth/oauth-provider": "both" }],
  ["@vite-hub/auth/nuxt", { "vite": "both" }],
  ["@vite-hub/browser/controllers/playwright", { "playwright-core": "declaration" }],
  ["@vite-hub/comments/vite", { "vite": "both" }],
  ["@vite-hub/cms/access", { "@vite-hub/comments": "declaration", "better-auth": "both" }],
  ["@vite-hub/connections/agent", { "drizzle-orm": "both" }],
  ["@vite-hub/content/collections", { "@vite-hub/workspace": "runtime" }],
  ["@vite-hub/content/database", { "drizzle-orm": "both" }],
  ["@vite-hub/content/database/postgres", { "drizzle-orm": "both" }],
  ["@vite-hub/daemon/database", { "drizzle-orm": "both" }],
  ["@vite-hub/docs/assistant", { "@vite-hub/agent": "both", "@vite-hub/gateways": "runtime" }],
  ["@vite-hub/content/editor", { ...contentEditorPeers, "@vite-hub/realtime": "declaration" }],
  ["@vite-hub/content/realtime", { ...contentEditorPeers, "@vite-hub/realtime": "both", "@vite-hub/workspace": "runtime" }],
  ["@vite-hub/connections/server", { "drizzle-orm": "both" }],
  ["@vite-hub/env/cli", { "vite": "runtime" }],
  ["@vite-hub/env/database", { "drizzle-orm": "both" }],
  ["@vite-hub/env/internal/agent", { "@vite-hub/agent": "runtime" }],
  ["@vite-hub/flags/vue", { "vue": "both" }],
  ["@vite-hub/forms/formisch", { "@formisch/vue": "both", "vue": "both" }],
  ["@vite-hub/gateways/ai-sdk", { "@ai-sdk/provider": "declaration" }],
  ["@vite-hub/kit/nuxt", { "@nuxt/kit": "runtime", "@nuxt/schema": "declaration" }],
  ["@vite-hub/kv/runtime/upstash-driver", { "@upstash/redis": "both" }],
  ["@vite-hub/mcp/eval", { "@ai-sdk/mcp": "runtime", "ai": "both" }],
  ["@vite-hub/source/client", { "vue": "both" }],
  ["@vite-hub/source/drizzle", { "drizzle-orm": "both" }],
  ["@vite-hub/source/mcp", { "@modelcontextprotocol/sdk": "runtime" }],
  ["@vite-hub/ui/editor", markdownEditorPeers],
  ["@vite-hub/ui/editor/core", markdownEditorCorePeers],
  ["@vite-hub/ui/editor-preview", markdownEditorPeers],
  ["@vite-hub/ui/markdown-editor", markdownEditorPeers],
  ["@vite-hub/web-container/vivari-assets", { "vite": "declaration" }],
  ["@vite-hub/workspace/blob-database", { "drizzle-orm": "both" }],
  ["@vite-hub/workspace/blob-database/postgres", { "drizzle-orm": "both" }],
  ["@vite-hub/workspace/internal/runtime/hosted-database", { "drizzle-orm": "runtime" }],
  ["vite-hub", { "vite": "both" }],
  ["vite-hub/agent/react", { "@ai-sdk/react": "both", "react": "both" }],
  ["vite-hub/agent/svelte", { "@ai-sdk/svelte": "both", "svelte": "both" }],
  ["vite-hub/auth/react", { "react": "both" }],
  ["vite-hub/auth/svelte", { "svelte": "both" }],
  ["vite-hub/agent/invocations/drizzle", { "drizzle-orm": "both" }],
  ["vite-hub/connections/server", { "drizzle-orm": "both" }],
  ["vite-hub/agent/invocations/database", { "@vite-hub/database": "both", "drizzle-orm": "both" }],
  ["vite-hub/agent/invocations/postgres", { "drizzle-orm": "both" }],
  ["vite-hub/web-push/database", { "drizzle-orm": "both" }],
  ["vite-hub/analytics/database", { "drizzle-orm": "both" }],
  ["vite-hub/analytics/drivers/database", { "drizzle-orm": "both" }],
  ["vite-hub/analytics/drivers/kv", { "@vite-hub/kv": "declaration" }],
  ["vite-hub/observability", { "@vite-hub/agent": "both", "evlog": "both" }],
  ["vite-hub/auth/database", { "@vite-hub/database": "runtime" }],
  ["vite-hub/auth/mcp", { "@better-auth/oauth-provider": "both" }],
  ["vite-hub/console", { "@vite-hub/agent": "declaration" }],
  ["vite-hub/console/server", { "@libsql/client": "both", "@vite-hub/agent": "both", "drizzle-orm": "both" }],
  ["vite-hub/console/vue", { "vue": "runtime" }],
  ["vite-hub/content/collections", { "@vite-hub/workspace": "runtime" }],
  ["vite-hub/daemon/database", { "drizzle-orm": "both" }],
  ["vite-hub/doctor", { "vite-doctor": "both" }],
  ["vite-hub/test/register", { "vite": "runtime" }],
  ["vite-hub/env/database", { "drizzle-orm": "both" }],
  ["vite-hub/events", { "@vite-hub/database": "both" }],
  ["vite-hub/forms/formisch", { "@formisch/vue": "both", "vue": "both" }],
  ["vite-hub/browser/controllers/playwright", { "playwright-core": "declaration" }],
  ["vite-hub/gateways/ai-sdk", { "@ai-sdk/provider": "declaration" }],
  ["vite-hub/logs", { "evlog": "declaration" }],
  ["vite-hub/logs/memory", { "evlog": "declaration" }],
  ["vite-hub/mcp/eval", { "@ai-sdk/mcp": "runtime", "ai": "both" }],
  ["vite-hub/nuxt", { "vite": "both" }],
  ["vite-hub/source/client", { "vue": "both" }],
  ["vite-hub/source/drizzle", { "drizzle-orm": "both" }],
  ["vite-hub/source/mcp", { "@modelcontextprotocol/sdk": "runtime" }],
  ["vite-hub/ui", { "vue": "both" }],
  ["vite-hub/ui/headless", { "vue": "both" }],
  ["vite-hub/console/ui", {
    "@json-render/core": "declaration",
    "@json-render/vue": "runtime",
    "@vite-hub/ui": "both",
    "@vueuse/core": "runtime",
    "vue": "both",
  }],
  ["@vite-hub/agent/vite", { "vite": "both" }],
  ["@vite-hub/analytics/drivers/kv", { "@vite-hub/kv": "declaration" }],
  ["@vite-hub/analytics/vite", { "vite": "declaration" }],
  ["@vite-hub/auth/vite", { "vite": "both" }],
  ["@vite-hub/blob/vite", { "vite": "declaration" }],
  ["@vite-hub/browser/vite", { "vite": "declaration" }],
  ["@vite-hub/channels/vite", { "vite": "both" }],
  ["@vite-hub/compress/vite", { "vite": "declaration" }],
  ["@vite-hub/connections/vite", { "vite": "declaration" }],
  ["@vite-hub/database/vite", { "vite": "both" }],
  ["@vite-hub/database/nuxt", { "vite": "both" }],
  ["@vite-hub/database/config", { "vite": "runtime" }],
  ["@vite-hub/kv/vite", { "vite": "declaration" }],
  ["@vite-hub/web-push/vite", { "vite": "declaration" }],
  ["@vite-hub/queue/vite", { "vite": "declaration" }],
  ["@vite-hub/queue/runtime/hosted", { "@vercel/functions": "runtime" }],
  ["@vite-hub/realtime/vite", { "vite": "declaration" }],
  ["@vite-hub/sandbox/task/vite", { "vite": "declaration" }],
  ["@vite-hub/schedule/vite", { "vite": "both" }],
  ["@vite-hub/workflow/vite", { "vite": "both" }],
  ["@vite-hub/workspace/vite", { "vite": "declaration" }],
  ["@vite-hub/schedule/internal/runtime/kv", { "@vite-hub/kv": "runtime" }],
])

function optionalPeersForExport(specifier: string, subpath: string, manifest: ReturnType<typeof readPackageManifest>) {
  const usage: Record<string, OptionalPeerUsage> = { ...optionalPeerUsage.get(specifier) }
  const feature = subpath.replace(/^\.\//, "").split("/")[0]
  const owner = `@vite-hub/${feature}`
  if (specifier.startsWith("vite-hub/") && manifest.peerDependenciesMeta?.[owner]?.optional) usage[owner] ??= "both"
  if (/(?:^|\/)vite$/.test(subpath)) usage.vite ??= "both"
  if (/(?:^|\/)vue$/.test(subpath)) usage.vue ??= "both"
  if (specifier === "vite-hub/ui" || specifier.startsWith("vite-hub/ui/")) usage.vue ??= "both"
  const entries = Object.entries(usage)
  return {
    optionalDeclarationPeers: entries.filter(([, mode]) => mode !== "runtime").map(([peer]) => peer),
    optionalRuntimePeers: entries.filter(([, mode]) => mode !== "declaration").map(([peer]) => peer),
  }
}

function exportTarget(rawTarget: NonNullable<ReturnType<typeof readPackageManifest>["exports"]>[string]) {
  if (typeof rawTarget === "string") return rawTarget
  const target = rawTarget.import || rawTarget.default || rawTarget.types
  return typeof target === "string" ? target : target?.import || target?.default || target?.node
}

function exportSpecifier(packageName: string, subpath: string) {
  return subpath === "." ? packageName : `${packageName}${subpath.slice(1)}`
}

function exportKind(packageName: string, subpath: string, specifier: string, target: string): PublicPackageExportKind {
  if (target.endsWith(".css") || target.endsWith(".json") || target.endsWith(".iife.js") || subpath === "./package.json" || subpath === "./tsconfig") {
    return "static-asset"
  }
  if (packageName === "@vite-hub/cli" && subpath === ".") return "cli"
  if (/(?:^|\/)(?:cloudflare|vercel|netlify|upstash|drivers?|providers?|hosted)(?:\/|-|$)/.test(subpath)) {
    return "provider-specific"
  }
  if (/(?:^|\/)svelte$/.test(subpath)) return "svelte-source"
  if (/(?:^|\/)(?:nuxt|react|vite|vue)$/.test(subpath)) return "framework-hook"
  return "node-import"
}

export const publicPackageExportContracts: readonly PublicPackageExportContract[] = packageInfos.flatMap((info) => {
  const manifest = readPackageManifest(info.name)
  return Object.entries(manifest.exports || {}).map(([subpath, rawTarget]) => {
    const target = exportTarget(rawTarget)
    if (!target) throw new Error(`${info.packageName} ${subpath} has no import, default, or types target`)
    const specifier = exportSpecifier(info.packageName, subpath)
    const optionalPeers = optionalPeersForExport(specifier, subpath, manifest)
    return {
      kind: exportKind(info.packageName, subpath, specifier, target),
      ...optionalPeers,
      packageName: info.packageName,
      specifier,
      subpath,
      target,
    }
  })
})

export const publicPackageBinContracts: readonly PublicPackageBinContract[] = packageInfos.flatMap((info) => {
  const manifest = readPackageManifest(info.name)
  return Object.entries(manifest.bin || {}).map(([binName, target]) => ({
    binName,
    packageName: info.packageName,
    target,
  }))
})
