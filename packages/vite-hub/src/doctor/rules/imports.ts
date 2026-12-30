import { join } from "node:path"

import { createRule } from "vite-doctor/extension"
import type { DoctorRule, RuleContext } from "vite-doctor/extension"

import frameworkPackageManifest from "../../../package.json" with { type: "json" }
import { moduleSourceVisitors, vitehubModule } from "../ast.ts"
import { workspacePrefix } from "../config-object.ts"
import { diagnostics, scriptMeta } from "../diagnostics.ts"
import { dependsOn } from "./integrations.ts"

export const generatedFile: RegExp = /(?:^|\/)\.vitehub\//
const generatedImport = /(?:^|\/)(?:\.vitehub|\.nuxt\/vitehub)(?:\/|$)/
const internalImport = /^(?:vite-hub\/_internal|@vite-hub\/internal|@vite-hub\/[^/]+\/_?internal)(?:\/|$)/
const publicAliases = /^#vitehub\/(?:auth\/server|emails\/.+|env\/public|schedule\/registry)$/
const movedAliases = /^#vitehub\/env\/server$/

export const noInternalImports: DoctorRule = createRule({
  meta: scriptMeta("vitehub/no-internal-imports", "Import ViteHub through its public paths", "warn", "imports"),
  create(ctx) {
    if (generatedFile.test(ctx.file.relativePath)) return
    return moduleSourceVisitors((node, { specifier }) => {
      if (generatedImport.test(specifier) && !ctx.file.relativePath.endsWith(".d.ts")) {
        ctx.report(diagnostics.VHUB0001({
          why: `\`${specifier}\` imports a file that ViteHub generates. ViteHub can replace or remove generated files on the next build.`,
          fix: "Import the stable `#vitehub/*` alias or the `vite-hub/*` path that the ViteHub import paths reference lists.",
        }), { range: ctx.range(node) })
      }
      else if (internalImport.test(specifier)) {
        ctx.report(diagnostics.VHUB0001({
          why: `\`${specifier}\` is an internal ViteHub path. Only generated ViteHub code and package implementations use it, and it can change in any release.`,
          fix: "Import the public `vite-hub/*` path for this feature. The ViteHub import paths reference lists each one.",
        }), { range: ctx.range(node) })
      }
      else if (specifier.startsWith("#vitehub/") && !publicAliases.test(specifier) && !movedAliases.test(specifier)) {
        ctx.report(diagnostics.VHUB0001({
          why: `\`${specifier}\` is a module that ViteHub generates for its own runtime code. Its exports can change in any release.`,
          fix: "Import the public `vite-hub/*` path for this feature. The public aliases are `#vitehub/env/public` for browser code, `#vitehub/auth/server`, `#vitehub/emails/<name>`, and `#vitehub/schedule/registry`.",
        }), { range: ctx.range(node) })
      }
    })
  },
})

const serverOnlyAliases = new Set(["#vitehub/env/server", "#vitehub/auth/server"])
const serverOnlyModules = new Set([
  "agent", "agent/capabilities", "agent/channels", "agent/mcp",
  "analytics", "analytics/database", "analytics/operations", "analytics/runtime",
  "blob", "browser", "channels", "channels/adapters", "channels/operations", "comments", "content",
  "choices", "daemon", "daemon/cloudflare", "daemon/database", "daemon/operations", "daemon/runtime", "database", "email", "flags", "flags/database", "flags/operations", "flags/runtime", "forms", "forms/database", "forms/operations", "forms/runtime",
  "payments", "payments/database", "payments/operations", "payments/runtime",
  "env", "env/bridge", "env/database", "env/seal", "events",
  "forge", "gateways", "kv", "markdown-template/file", "queue", "quotas", "quotas/database", "quotas/operations", "quotas/runtime", "rate-limit",
  "sandbox", "sandbox/ssh", "sandbox/task",
  "schedule", "schedule/os",
  "search", "search/operations", "search/runtime",
  "sync", "sync/database", "sync/operations", "sync/runtime",
  "web-push", "web-push/database", "web-push/runtime",
  "webhooks", "webhooks/database", "webhooks/operations", "webhooks/runtime",
  "workflow", "workspace", "workspace/runtime",
])
const clientAppDirs = ["components", "composables", "layouts", "middleware", "pages", "plugins", "stores", "utils"]

function isServerOnly(specifier: string): boolean {
  if (serverOnlyAliases.has(specifier)) return true
  const module = vitehubModule(specifier)
  if (!module) return false
  return serverOnlyModules.has(module) || /(?:^|\/)server(?:\/|$)/.test(module) || /^browser\/(?:controllers|providers)\//.test(module)
}

export function isClientFile(ctx: RuleContext): boolean {
  const path = ctx.file.relativePath
  if (/(?:^|\/)server\//.test(path) || /\.server\.[^/]+$/.test(path)) return false
  if (path.endsWith(".vue")) return true
  return ctx.project.framework === "nuxt" && clientAppDirs.some(dir => ctx.file.inAppDir(dir))
}

export const noServerImportsInClient: DoctorRule = createRule({
  meta: scriptMeta("vitehub/no-server-imports-in-client", "Keep server-only ViteHub imports out of client code", "error", "security"),
  create(ctx) {
    if (!isClientFile(ctx)) return
    return moduleSourceVisitors((node, source) => {
      if (source.typeOnly || !isServerOnly(source.specifier)) return
      ctx.report(diagnostics.VHUB0002({
        why: `\`${source.specifier}\` is server-only, and \`${ctx.file.relativePath}\` runs in the browser. ViteHub does not block this import, so the client bundle can include server code and Server Env values.`,
        fix: "Move this code to a server route under `server/` and call that route from the client. Use `#vitehub/env/public` for values that the browser can read.",
      }), { range: ctx.range(node) })
    })
  },
})

const ownerPackages = new Set(Object.keys({ ...frameworkPackageManifest.dependencies, ...frameworkPackageManifest.peerDependencies }))
const facadePaths = new Set(Object.keys(frameworkPackageManifest.exports).flatMap((subpath) => {
  const path = subpath.replace(/^\.\/?/, "")
  return path && ownerPackages.has(`@vite-hub/${path.split("/")[0]}`) ? [path] : []
}))
const facadeAliases = new Map([["agent/observability", "observability"]])
const h3Imports = new Set(["h3", "nitro/h3"])
/** The `vite-hub` package and the owner packages import each other through `@vite-hub/*`. */
export const viteHubPackage: RegExp = /^(?:vite-hub|@vite-hub\/.+)$/

function owningPackageName(ctx: RuleContext): string {
  const manifest = ctx.fs.readJson(join(workspacePrefix(ctx), "package.json"))
  const name: unknown = manifest && typeof manifest === "object" ? Reflect.get(manifest, "name") : undefined
  return typeof name === "string" ? name : ""
}

export const preferViteHubImports: DoctorRule = createRule({
  meta: scriptMeta("vitehub/prefer-vite-hub-imports", "Import ViteHub features from vite-hub/*", "warn", "imports"),
  create(ctx) {
    if (generatedFile.test(ctx.file.relativePath)) return
    if (viteHubPackage.test(owningPackageName(ctx)) || !dependsOn(ctx, "vite-hub")) return
    return moduleSourceVisitors((node, { specifier }) => {
      if (h3Imports.has(specifier)) {
        ctx.report(diagnostics.VHUB0036({
          why: `This app uses \`vite-hub\`, but imports the H3 server API from \`${specifier}\`. \`vite-hub/server\` re-exports the H3 API of Nitro 3, so the app does not install \`h3\` and keeps its imports when Nitro changes.`,
          fix: specifier === "h3"
            ? "Check your imports against Nitro 3's H3 API and migrate any incompatible APIs before switching to `vite-hub/server`."
            : "Import `vite-hub/server` instead of `nitro/h3`.",
        }), { range: ctx.range(node) })
        return
      }
      const path = specifier.startsWith("@vite-hub/") ? vitehubModule(specifier) : undefined
      if (!path) return
      const facade = facadeAliases.get(path) ?? (facadePaths.has(path) ? path : undefined)
      if (!facade) return
      ctx.report(diagnostics.VHUB0036({
        why: `This app uses \`vite-hub\`, but imports \`${specifier}\` from the owner package. Apps import ViteHub features from \`vite-hub/*\`, and \`vite-hub/${facade}\` re-exports \`${specifier}\`.`,
        fix: `Import \`vite-hub/${facade}\` instead of \`${specifier}\`.`,
      }), { range: ctx.range(node) })
    })
  },
})

export const rules: DoctorRule[] = [noInternalImports, noServerImportsInClient, preferViteHubImports]
