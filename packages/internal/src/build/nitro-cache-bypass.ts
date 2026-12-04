import { cacheBypassKey } from "../runtime/cache-bypass.ts"

const virtualPrefix = "\0vitehub-nitro-cache:"
const cacheModule = /[\\/]nitro[\\/]dist[\\/]runtime[\\/]internal[\\/]cache\.mjs$/
const nitroRuntime = /[\\/]nitro[\\/]dist[\\/]runtime[\\/]/
const cacheImport = /(?:^|\/)cache\.mjs$/
const ruleHandlersModule = /[\\/]nitro[\\/]dist[\\/]runtime[\\/]internal[\\/]route-rule-handlers\.mjs$/
const ruleHandlersImport = /(?:^|\/)route-rule-handlers(?:\.mjs)?$/
const seamImports = /(?:^|\/)(?:cache\.mjs|route-rule-handlers(?:\.mjs)?)$/
const seamModules = /^\0vitehub-nitro-cache:/

interface ResolvedModule {
  external?: boolean | string
  id: string
}

interface ResolveContext {
  resolve(source: string, importer: string, options: Record<string, unknown>): Promise<ResolvedModule | null>
}

/** A Rollup and Vite plugin. Vite runs it before its own resolver. */
export interface NitroCacheBypassPlugin {
  enforce: "pre"
  name: "vite-hub/nitro-cache-bypass"
  load: {
    filter: { id: RegExp }
    handler(id: string): string | null
  }
  resolveId: {
    filter: { id: RegExp }
    handler(this: ResolveContext, source: string, importer: string | undefined, options?: Record<string, unknown>): Promise<string | null>
  }
}

function seam(flavor: string, path: string): string {
  const module = JSON.stringify(path)
  const lines = [
    `import * as nitroCache from ${module}`,
    `export * from ${module}`,
    `const checks = globalThis[Symbol.for(${JSON.stringify(cacheBypassKey)})] ??= new Set()`,
    `function bypass() {`,
    `  for (const check of checks) if (check()) return true`,
    `  return false`,
    `}`,
  ]
  if (flavor === "rules") {
    lines.push(
      `export const cache = {`,
      `  ...nitroCache.cache,`,
      `  handler: (rule) => {`,
      `    const cached = nitroCache.cache.handler(rule)`,
      `    return (event, next) => bypass() ? next() : cached(event, next)`,
      `  },`,
      `}`,
    )
  }
  else {
    lines.push(
      `function withBypass(options) {`,
      `  const own = options?.shouldBypassCache`,
      `  return { ...options, shouldBypassCache: (...args) => bypass() || (own ? own(...args) : false) }`,
      `}`,
      `export function defineCachedFunction(fn, options) {`,
      `  return nitroCache.defineCachedFunction(fn, withBypass(options))`,
      `}`,
      `export function defineCachedHandler(handler, options) {`,
      `  return nitroCache.defineCachedHandler(handler, withBypass(options))`,
      `}`,
    )
  }
  return `${lines.join("\n")}\n`
}

/** Route Nitro's cache module through ViteHub's cache-bypass seam. */
export function nitroCacheBypass(): NitroCacheBypassPlugin {
  return {
    name: "vite-hub/nitro-cache-bypass",
    enforce: "pre",
    resolveId: {
      filter: { id: seamImports },
      async handler(source, importer, options = {}) {
        if (!importer || importer.startsWith(virtualPrefix)) return null
        const rules = ruleHandlersImport.test(source)
        if (!rules && (!cacheImport.test(source) || !nitroRuntime.test(importer))) return null
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
        if (!resolved || resolved.external) return null
        if (resolved.id.startsWith(virtualPrefix)) return resolved.id
        const path = resolved.id.split("?", 1)[0]!
        if (rules) return ruleHandlersModule.test(path) ? `${virtualPrefix}rules:${resolved.id}` : null
        return cacheModule.test(path) ? `${virtualPrefix}nitro:${resolved.id}` : null
      },
    },
    load: {
      filter: { id: seamModules },
      handler(id) {
        if (!id.startsWith(virtualPrefix)) return null
        const rest = id.slice(virtualPrefix.length)
        const separator = rest.indexOf(":")
        return seam(rest.slice(0, separator), rest.slice(separator + 1))
      },
    },
  }
}
