import { AsyncLocalStorage } from "node:async_hooks"

import {
  activeEnvStorageKey,
  getActiveCloudflareEnv,
  getCloudflareEnv,
  getInstalledCloudflareEnv,
  ownObject,
  ownValue,
  setInstalledCloudflareEnv,
} from "./cloudflare-env-lookup.ts"
import type { CloudflareWorkerEnv } from "./cloudflare-env-lookup.ts"

export { getActiveCloudflareEnv, getCloudflareEnv }
export type { CloudflareWorkerEnv }

export interface CloudflareWorkerExecutionContext {
  waitUntil?: (promise: Promise<unknown>) => void
}

interface ActiveEnvScope {
  env: CloudflareWorkerEnv | undefined
  request?: object
}

const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
// SAFETY: Only this module writes `activeEnvStorageKey` on `globalThis`, always storing this AsyncLocalStorage instance.
const activeEnvStorage = (runtimeGlobal[activeEnvStorageKey] ||= new AsyncLocalStorage<ActiveEnvScope>()) as AsyncLocalStorage<ActiveEnvScope>
let enterWithUnsupported = typeof activeEnvStorage.enterWith !== "function"

const globalEnvProbe = Symbol("vitehub.cloudflare.global-env-probe")

function readsGlobalEnv(env: CloudflareWorkerEnv): boolean {
  const scope = globalThis as { __env__?: CloudflareWorkerEnv }
  const owned = Object.hasOwn(scope, "__env__")
  const previous = scope.__env__
  scope.__env__ = { [globalEnvProbe]: true }
  try {
    return Reflect.get(env, globalEnvProbe) === true
  }
  catch {
    return false
  }
  finally {
    if (owned) scope.__env__ = previous
    else delete scope.__env__
  }
}

export function setActiveCloudflareEnv(env: CloudflareWorkerEnv | undefined): void {
  setInstalledCloudflareEnv(env)
  if (!env || (Reflect.get(globalThis, "__env__") !== env && !readsGlobalEnv(env))) Reflect.set(globalThis, "__env__", env)
  if (enterWithUnsupported) return
  const current = activeEnvStorage.getStore()
  if (current && current.env === env) return
  try {
    activeEnvStorage.enterWith({ env })
  }
  catch {
    enterWithUnsupported = true
  }
}

export function clearActiveCloudflareEnv(): void {
  setActiveCloudflareEnv(undefined)
  delete (globalThis as { __env__?: CloudflareWorkerEnv }).__env__
}

export function runWithActiveCloudflareEnv<T>(env: CloudflareWorkerEnv | undefined, callback: () => T): T {
  const current = activeEnvStorage.getStore()
  const request = current && current.env === env ? current.request ?? {} : {}
  return activeEnvStorage.run({ env, request }, callback)
}

/**
 * Identifies the active Cloudflare request. `runWithActiveCloudflareEnv()` shares the request across nested calls with the same env.
 * Without that wrapper, the scope is the env object last installed with `setActiveCloudflareEnv()`.
 * Workers reuse the host env object across requests, so the host's `globalThis.__env__` is never a scope.
 * Returns undefined outside a Cloudflare request.
 */
export function getActiveCloudflareRequestScope(): object | undefined {
  const scoped = activeEnvStorage.getStore()
  if (scoped) return scoped.env ? scoped.request ?? scoped : undefined
  return getInstalledCloudflareEnv()
}

export function getActiveCloudflareBinding<T>(name: string): T | undefined {
  const env = getActiveCloudflareEnv()
  // SAFETY: The caller chooses T, and the binding name is an own property of the environment.
  return env && Object.hasOwn(env, name) ? env[name] as T : undefined
}

/**
 * Installs the Cloudflare env of a request event, so code without the event, such as a KV or Blob store, finds its
 * bindings. Nitro middleware of Cloudflare primitives call this. A Node dev runner gives the event no env, so without a
 * `fallback` the active env stays as it is.
 */
export function installCloudflareRequestEnv(event: unknown, fallback?: CloudflareWorkerEnv): void {
  const env = getCloudflareEnv(event, { fallback: false }) ?? fallback
  if (env) setActiveCloudflareEnv(env)
}

function asExecutionContext(value: Record<PropertyKey, unknown>): CloudflareWorkerExecutionContext {
  // SAFETY: Cloudflare hosts store the Worker ExecutionContext as the `context` of their cloudflare object.
  return value as CloudflareWorkerExecutionContext
}

/** Return the Cloudflare Worker execution context of a request event, if the host provides one. */
export function getCloudflareExecutionContext(event: unknown): CloudflareWorkerExecutionContext | undefined {
  const target = ownObject(event)
  if (!target) return undefined
  const context = ownObject(ownValue(target, "context"))
  if (context) {
    const cloudflareContext = ownObject(ownValue(ownObject(ownValue(context, "cloudflare")), "context"))
    if (cloudflareContext) return asExecutionContext(cloudflareContext)
    const platform = ownObject(ownValue(context, "_platform"))
    const platformContext = ownObject(ownValue(ownObject(ownValue(platform, "cloudflare")), "context"))
    if (platformContext) return asExecutionContext(platformContext)
  }
  const req = ownObject(ownValue(target, "req"))
  if (req) {
    const reqContext = ownObject(ownValue(ownObject(ownValue(ownObject(ownValue(req, "runtime")), "cloudflare")), "context"))
    if (reqContext) return asExecutionContext(reqContext)
  }
  return undefined
}

type WaitUntilFn = (promise: Promise<unknown>) => void

function boundWaitUntil(owner: Record<PropertyKey, unknown> | undefined): WaitUntilFn | undefined {
  if (!owner) return undefined
  const waitUntil = ownValue(owner, "waitUntil")
  return typeof waitUntil === "function" ? waitUntil.bind(owner) : undefined
}

function cloudflareWaitUntil(cloudflare: Record<PropertyKey, unknown> | undefined): WaitUntilFn | undefined {
  if (!cloudflare) return undefined
  return boundWaitUntil(cloudflare) ?? boundWaitUntil(ownObject(ownValue(cloudflare, "context")))
}

export function resolveWaitUntil(event: unknown, options: { preferHost?: boolean } = {}): WaitUntilFn | undefined {
  const target = ownObject(event)
  if (!target) return undefined
  if (!options.preferHost) {
    const direct = boundWaitUntil(target)
    if (direct) return direct
  }
  const context = ownObject(ownValue(target, "context"))
  if (context) {
    const fromContext = boundWaitUntil(context)
      ?? cloudflareWaitUntil(ownObject(ownValue(context, "cloudflare")))
      ?? cloudflareWaitUntil(ownObject(ownValue(ownObject(ownValue(context, "_platform")), "cloudflare")))
    if (fromContext) return fromContext
  }
  const req = ownObject(ownValue(target, "req"))
  if (req) {
    const fromReq = boundWaitUntil(req)
      ?? cloudflareWaitUntil(ownObject(ownValue(ownObject(ownValue(req, "runtime")), "cloudflare")))
    if (fromReq) return fromReq
  }
  return options.preferHost ? boundWaitUntil(target) : undefined
}

export interface CloudflareRuntimeEvent {
  context: {
    cloudflare: { context: CloudflareWorkerExecutionContext | undefined, env: CloudflareWorkerEnv }
    waitUntil?: WaitUntilFn
  }
  env: CloudflareWorkerEnv
  waitUntil?: WaitUntilFn
}

export function createCloudflareRuntimeEvent(
  env: CloudflareWorkerEnv,
  context: CloudflareWorkerExecutionContext | undefined,
): CloudflareRuntimeEvent {
  const waitUntil = typeof context?.waitUntil === "function" ? context.waitUntil.bind(context) : undefined
  return {
    context: { cloudflare: { env, context }, waitUntil },
    env,
    waitUntil,
  }
}
