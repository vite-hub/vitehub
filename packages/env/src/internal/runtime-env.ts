import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import type { ViteHubContext, ViteHubStandardProps } from "@vite-hub/runtime"

export type RuntimeEnv = Record<string, unknown>

export function processEnv(): RuntimeEnv {
  return typeof process === "object" && process && process.env ? process.env : {}
}

/**
 * The Cloudflare bindings in the request's Standard Context, else the bindings of the active Cloudflare request.
 * Installs Standard Context on H3 events when needed. A value without an event request, such as Auth's `Request`,
 * reads the active bindings.
 */
export function cloudflareEnv(event?: Request | ViteHubContext): RuntimeEnv | undefined {
  if (!event) return getActiveCloudflareEnv()
  let standard: ViteHubStandardProps
  try {
    standard = getStandardContext(event)
  }
  catch (error) {
    if ((error as { name?: unknown })?.name !== "RUNTIME_R0015") throw error
    return getActiveCloudflareEnv()
  }
  return standard.runtime?.cloudflare?.env ?? getActiveCloudflareEnv()
}

/** Match the own enumerable properties that a spread of the host and Worker bindings would copy. */
export function readHostVariable(name: string, host: RuntimeEnv, bindings: RuntimeEnv | undefined): unknown {
  if (bindings && Object.prototype.propertyIsEnumerable.call(bindings, name)) return Reflect.get(bindings, name)
  return Object.prototype.propertyIsEnumerable.call(host, name) ? Reflect.get(host, name) : undefined
}

/** The host variables of a request. In app tests, the values of `setEnv()` from `vite-hub/test` win over every other source. */
export function runtimeEnv(names: readonly string[], event?: Request | ViteHubContext): RuntimeEnv {
  const host = processEnv()
  const bindings = cloudflareEnv(event)
  const overrides = getViteHubTestMode()?.env
  const snapshot: RuntimeEnv = Object.create(null)
  for (const name of names) {
    snapshot[name] = overrides && Object.prototype.propertyIsEnumerable.call(overrides, name)
      ? overrides[name]
      : readHostVariable(name, host, bindings)
  }
  return snapshot
}

/** Reads one host variable in the same precedence order as `runtimeEnv()` without cloning env records. */
export function readRuntimeEnvValue(name: string, event?: Request | ViteHubContext): unknown {
  const testEnv = getViteHubTestMode()?.env
  if (testEnv && Object.hasOwn(testEnv, name)) return testEnv[name]
  const cfEnv = cloudflareEnv(event)
  if (cfEnv && Object.hasOwn(cfEnv, name)) return cfEnv[name]
  const host = processEnv()
  return Object.hasOwn(host, name) ? host[name] : undefined
}

/**
 * A request event: an H3 event, another event with Standard Context, or a web `Request`. An H3 event matches `{ req }`
 * even when the app does not load the types that add `~standard` to it.
 */
export type RequestEvent = Request | ViteHubContext | { readonly req: Request }

/** An H3 event without Standard Context reads it from its Request, which carries the same host data. */
export function standardSource(event: RequestEvent): Request | ViteHubContext {
  if ("~standard" in event) return event
  return event instanceof Request ? event : event.req
}
