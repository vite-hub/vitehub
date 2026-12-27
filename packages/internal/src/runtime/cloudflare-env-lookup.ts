export type CloudflareWorkerEnv = Record<string, unknown>

/** The key of the AsyncLocalStorage store on `globalThis`. Every bundled copy of this module shares the store. */
export const activeEnvStorageKey: unique symbol = Symbol.for("vitehub.cloudflare.env-storage")

/**
 * The key on `globalThis` of the Worker env that `cloudflare:workers` exports. The Nitro plugin of
 * `renderCloudflareWorkerEnvPlugin()` sets it when a Cloudflare Worker loads.
 */
export const workerEnvKey: unique symbol = Symbol.for("vitehub.cloudflare.worker-env")

interface ActiveEnvStore {
  getStore(): { env: CloudflareWorkerEnv | undefined } | undefined
}

let activeEnv: CloudflareWorkerEnv | undefined

/** The env that `setActiveCloudflareEnv()` installed in this bundled copy, outside a scoped run. */
export function getInstalledCloudflareEnv(): CloudflareWorkerEnv | undefined {
  return activeEnv
}

export function setInstalledCloudflareEnv(env: CloudflareWorkerEnv | undefined): void {
  activeEnv = env
}

/** The store of the current `runWithActiveCloudflareEnv()` call, or undefined outside one. */
export function getScopedCloudflareEnv(): { env: CloudflareWorkerEnv | undefined } | undefined {
  // SAFETY: cloudflare-env.ts stores an AsyncLocalStorage of this shape under the shared symbol.
  const storage = (globalThis as typeof globalThis & Record<symbol, ActiveEnvStore | undefined>)[activeEnvStorageKey]
  return storage?.getStore()
}

export function getActiveCloudflareEnv(): CloudflareWorkerEnv | undefined {
  const scoped = getScopedCloudflareEnv()
  if (scoped) return scoped.env
  const host = globalThis as { __env__?: CloudflareWorkerEnv }
  if (Object.hasOwn(host, "__env__") && host.__env__ !== undefined) return host.__env__
  // SAFETY: Only the generated Worker env plugin writes this key, with the env of `cloudflare:workers`.
  return activeEnv ?? (globalThis as typeof globalThis & Record<symbol, CloudflareWorkerEnv | undefined>)[workerEnvKey]
}

export function ownValue(value: unknown, key: PropertyKey): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function") || !Object.hasOwn(value, key)) return undefined
  return Reflect.get(value, key)
}

export function ownObject(value: unknown): Record<PropertyKey, unknown> | undefined {
  return value !== null && (typeof value === "object" || typeof value === "function")
    ? value as Record<PropertyKey, unknown>
    : undefined
}

/** The objects where H3 and Nitro hosts put Cloudflare `env` and `context`, in lookup order. */
export function cloudflareOwners(target: Record<PropertyKey, unknown> | undefined): Array<Record<PropertyKey, unknown> | undefined> {
  const context = ownObject(ownValue(target, "context"))
  const platform = ownObject(ownValue(context, "_platform"))
  const req = ownObject(ownValue(target, "req"))
  return [
    ownObject(ownValue(context, "cloudflare")),
    ownObject(ownValue(platform, "cloudflare")),
    ownObject(ownValue(ownObject(ownValue(req, "runtime")), "cloudflare")),
  ]
}

function envRecord(value: unknown): CloudflareWorkerEnv | undefined {
  // SAFETY: Host runtimes expose Cloudflare Worker bindings as a plain record or host Proxy.
  return value ? value as CloudflareWorkerEnv : undefined
}

export function getCloudflareEnv(event: unknown, options?: { fallback?: boolean }): CloudflareWorkerEnv | undefined {
  const target = ownObject(event)
  if (target) {
    const direct = envRecord(ownValue(target, "env"))
    if (direct) return direct
    const context = ownObject(ownValue(target, "context"))
    if (context) {
      const cf = envRecord(ownValue(ownObject(ownValue(context, "cloudflare")), "env"))
      if (cf) return cf
      const platformCf = envRecord(ownValue(ownObject(ownValue(ownObject(ownValue(context, "_platform")), "cloudflare")), "env"))
      if (platformCf) return platformCf
    }
    const reqCf = envRecord(ownValue(ownObject(ownValue(ownObject(ownValue(ownObject(ownValue(target, "req")), "runtime")), "cloudflare")), "env"))
    if (reqCf) return reqCf
    const runtimeCf = envRecord(ownValue(ownObject(ownValue(ownObject(ownValue(target, "runtime")), "cloudflare")), "env"))
    if (runtimeCf) return runtimeCf
  }
  return options?.fallback === false ? undefined : getActiveCloudflareEnv()
}
