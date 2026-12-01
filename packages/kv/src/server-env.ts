import type { PackageServerEnvFields } from "@vite-hub/internal/build/vite"

import { upstashTokenEnvNames, upstashUrlEnvNames } from "./integrations/upstash.ts"

import type { ResolvedKVModuleOptions, ResolvedKVStoreConfig } from "./types.ts"

const maskedRuntimeValue = "********"

function storeFields(name: string, store: ResolvedKVStoreConfig): PackageServerEnvFields {
  const label = name === "default" ? "the default KV store" : `the ${name} KV store`
  if (store.driver === "upstash") {
    return {
      ...store.url === maskedRuntimeValue ? { url: { names: upstashUrlEnvNames, secret: true, description: `The Upstash REST URL of ${label}.` } } : {},
      ...store.token === maskedRuntimeValue ? { token: { names: upstashTokenEnvNames, secret: true, description: `The Upstash REST token of ${label}.` } } : {},
    }
  }
  if (store.driver === "redis" && store.url.startsWith("env:")) {
    return { url: { names: [store.url.slice("env:".length)], secret: true, description: `The Redis URL of ${label}.` } }
  }
  return {}
}

/** The Server Env fields of the KV stores, by store name, so Setup pages show them. The same variables as `kvDeploymentEnv()`. */
export function kvServerEnv(config: false | ResolvedKVModuleOptions): PackageServerEnvFields {
  if (!config) return {}
  const fields: PackageServerEnvFields = {}
  for (const [name, store] of Object.entries(config.stores ?? { default: config.store })) {
    const group = storeFields(name, store)
    if (Object.keys(group).length) fields[name] = group
  }
  return fields
}
