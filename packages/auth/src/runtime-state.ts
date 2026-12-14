import type { AccessAuthorizationContext, ViteHubContext } from "@vite-hub/runtime"
import type { AuthDefinition, AuthRequestInput, ViteHubAuth } from "./types.ts"

const authRuntimeStateKey = Symbol.for("vitehub.auth.runtime")

export type AuthRuntimeEnvResolver = (event?: ViteHubContext) => Record<string, unknown>
export type AuthAccessIdentityResolver = (request: Request, event: AuthRequestInput, hasSession: boolean) => Promise<AccessAuthorizationContext<unknown, false>["user"] | Response | undefined>

/** A request instance. `startedBy` is the request that built it, set until its context has resolved. */
export interface AuthRequestProvider {
  auth: ViteHubAuth
  startedBy?: object
}

export interface AuthRuntimeState {
  auth?: ViteHubAuth
  definition?: AuthDefinition
  /** The request instances of each Auth Definition, by the key of their resolved options. Oldest first. */
  providers?: WeakMap<object, Map<string, AuthRequestProvider>>
  /**
   * Set once by the generated Nitro plugin. It lives here, not in the server module, because a dev reload re-runs the
   * server module when the app's Auth Definition changes, and the plugin does not run again.
   */
  envResolver?: AuthRuntimeEnvResolver
  envResolvers?: WeakMap<object, AuthRuntimeEnvResolver>
  accessIdentityResolvers?: Map<string, AuthAccessIdentityResolver>
  /** The in-memory tables of each Auth Definition without a database, shared by all of its Better Auth instances. */
  memoryDatabases?: WeakMap<object, Record<string, unknown[]>>
  /** Serializes claim reservations across Auth instances in this process. */
  adminClaimQueues?: Map<string, Promise<boolean>>
}

export function getAuthRuntimeState(): AuthRuntimeState {
  // SAFETY: only this module writes the private `vitehub.auth.runtime` symbol, and it always stores an AuthRuntimeState.
  const globalScope = globalThis as typeof globalThis & {
    [authRuntimeStateKey]?: AuthRuntimeState
  }
  globalScope[authRuntimeStateKey] ??= {}
  globalScope[authRuntimeStateKey].envResolvers ??= new WeakMap()
  return globalScope[authRuntimeStateKey]
}

export function resetAuth(): void {
  const state = getAuthRuntimeState()
  state.auth = undefined
  state.definition = undefined
  state.providers = undefined
}
