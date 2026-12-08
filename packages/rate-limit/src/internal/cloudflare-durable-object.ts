import { mergeNitroExternal } from "@vite-hub/internal/nitro-kit"
import { isObject } from "@vite-hub/internal/object"

import { rateLimitDurableObjectBinding, rateLimitDurableObjectClassName, rateLimitDurableObjectMigrationTag } from "./durable-object-counter.ts"

import type { ViteHubResourceSummary } from "@vite-hub/internal/inspect"
import type { Plugin } from "vite"

const pluginName = "vitehub-rate-limit-cloudflare-exports"
const fileName = "rate-limit-cloudflare-exports.mjs"

function record(value: unknown): Record<string, unknown> {
  return isObject(value) ? { ...value } : {}
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : []
}

function exportsPlugin(module: string): Plugin {
  return {
    name: pluginName,
    buildStart() {
      this.emitFile({ fileName, id: module, type: "chunk" })
    },
    renderChunk(code, chunk) {
      if (!chunk.isEntry || !/^index\.m?js$/.test(chunk.fileName)) return null
      return { code: `${code}\nexport { ${rateLimitDurableObjectClassName} } from './${fileName}'\n`, map: null }
    },
  }
}

/**
 * Adds the `VITEHUB_RATE_LIMIT` Durable Object to a Nitro config for Cloudflare: the binding, the SQLite migration, and
 * the export of its class from the Worker entry. It keeps a binding or migration that the app already declares.
 */
export function addRateLimitDurableObject(nitro: Record<string, unknown>, module: string): void {
  const cloudflare = record(nitro.cloudflare)
  const wrangler = record(cloudflare.wrangler)
  const durableObjects = record(wrangler.durable_objects)
  const bindings = list(durableObjects.bindings)
  if (!bindings.some(entry => entry.name === rateLimitDurableObjectBinding)) {
    bindings.push({ class_name: rateLimitDurableObjectClassName, name: rateLimitDurableObjectBinding })
  }
  const migrations = list(wrangler.migrations)
  const declared = migrations.some(entry => ["new_sqlite_classes", "new_classes"].some((key) => {
    const classes = entry[key]
    return Array.isArray(classes) && classes.includes(rateLimitDurableObjectClassName)
  }))
  if (!declared) migrations.push({ new_sqlite_classes: [rateLimitDurableObjectClassName], tag: rateLimitDurableObjectMigrationTag })
  nitro.cloudflare = { ...cloudflare, wrangler: { ...wrangler, durable_objects: { ...durableObjects, bindings }, migrations } }

  const rollupConfig = record(nitro.rollupConfig)
  const plugins: unknown[] = Array.isArray(rollupConfig.plugins) ? [...rollupConfig.plugins] : rollupConfig.plugins ? [rollupConfig.plugins] : []
  if (!plugins.some(plugin => isObject(plugin) && plugin.name === pluginName)) plugins.push(exportsPlugin(module))
  nitro.rollupConfig = { ...rollupConfig, external: mergeNitroExternal(rollupConfig.external, "cloudflare:workers"), plugins }
}

/** The Durable Object that counts Rate Limits on Cloudflare, for `vitehub inspect resources`. */
export function rateLimitDurableObjectResource(): ViteHubResourceSummary {
  return {
    binding: rateLimitDurableObjectBinding,
    definition: "Rate limits",
    host: "cloudflare",
    kind: "cloudflare-durable-object",
    migration: rateLimitDurableObjectMigrationTag,
    name: rateLimitDurableObjectClassName,
    note: "One Durable Object for each Rate Limit name and key. Wrangler creates the class from the vitehub-rate-limit-v1 migration in the generated wrangler.json.",
    owner: "rate-limit",
    source: "name",
  }
}
