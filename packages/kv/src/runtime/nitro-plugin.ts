import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { disposeKVStores, getKVStoreDriver } from "@vite-hub/kv"

import { kvInferredStoreNotice } from "../store-options.ts"

interface NitroAppLike {
  hooks: { hook(name: "close", callback: () => Promise<void>): unknown }
}

async function readKVConfig(): Promise<void> {
  const { durabilityReportsStores, kv } = await import("#vitehub/kv/config")
  if (!kv) return
  const stores = Object.entries(kv.stores ?? { default: kv.store })
  for (const [name, store] of durabilityReportsStores ? [] : stores) {
    const notice = kvInferredStoreNotice(name, store)
    if (notice) console.info(notice)
  }
  await Promise.all(stores.map(([name]) => getKVStoreDriver(name)))
}

/**
 * Nitro plugin of KV for Redis connections and inferred-store boot notices. On close it releases KV connections,
 * so the process can exit.
 */
export default function kvNitroPlugin(nitroApp: NitroAppLike): void {
  nitroApp.hooks.hook("close", disposeKVStores)
  void readKVConfig().catch((error: unknown) => {
    logFailure({ field: "kv", fields: { op: "read-config" }, message: "KV could not read its configuration", error }, () => console.warn("[vitehub] Could not read the KV configuration.", error))
  })
}
