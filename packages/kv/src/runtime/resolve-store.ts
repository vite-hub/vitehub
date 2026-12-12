import type { ResolvedKVModuleOptions, ResolvedKVStoreConfig } from "../types.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"

export function assertHostedConfig(config: false | ResolvedKVModuleOptions | undefined): ResolvedKVModuleOptions {
  if (!config) throw kvErrorDiagnostics.KV_DISABLED()
  return config
}

/** The line that `vite dev` prints when a store uses real data. Only `vite dev` resolves a store with `remote: true`. */
export function kvRemoteNotice(name: string, store: ResolvedKVStoreConfig): string | undefined {
  if (store.driver === "upstash" && store.remote) {
    return `[vitehub] KV store "${name}" is remote: \`vite dev\` uses the real Upstash database. Writes change real data.`
  }
  if (store.driver === "cloudflare" && store.remote) {
    const namespace = store.namespaceId ? ` ${store.namespaceId}` : ""
    return `[vitehub] KV store "${name}" is remote: \`vite dev\` uses the real Cloudflare KV namespace${namespace} through the \`${store.binding}\` binding. Writes change real data.`
  }
}

export function resolveHostedKVStore(config: false | ResolvedKVModuleOptions | undefined, name = "default"): ResolvedKVStoreConfig {
  const resolved = assertHostedConfig(config)
  const stores = resolved.stores || { default: resolved.store }
  const store = Object.hasOwn(stores, name) ? stores[name] : undefined
  if (!store) throw kvErrorDiagnostics.KV_STORE_NOT_FOUND({ store: name })
  return store
}
