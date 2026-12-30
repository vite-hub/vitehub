import discoveredDefinition from "#vitehub/auth/definition"
import { configuredPublicOrigins } from "@vite-hub/runtime/internal/public-url"
import { betterAuth, getBaseURL } from "better-auth"
import { authRequestInputKey, providerOptionsFromSnapshot, resolveAuthOptions, trustsProxyHeaders } from "./runtime-options.ts"
import { throwAuthenticationProviderError } from "./errors.ts"
import { getAuthRuntimeState } from "./runtime-state.ts"
import { withSessionMarker } from "./session-marker.ts"
import { withClientAddress } from "./client-address.ts"
import { withEndpointRateLimits } from "./rate-limit-endpoints.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { authRequestEvent } from "./request.ts"

import type { AuthRuntimeEnvResolver } from "./runtime-state.ts"
import type { ViteHubContext } from "@vite-hub/runtime"
import type {
  AuthBetterAuthRuntimeOptions,
  AuthDefinition,
  AuthFor,
  AuthRuntimeOptions,
  RegisteredAuth,
  ViteHubAuth,
} from "./types.ts"

function hasRequestRuntimeOptions(definition: AuthDefinition): boolean {
  return typeof definition.options === "function" || trustsProxyHeaders(definition.options)
}

function hasConfiguredPublicUrl(): boolean {
  return configuredPublicOrigins().length > 0
}

export function envResolverFor(definition: AuthDefinition): AuthRuntimeEnvResolver | undefined {
  return getAuthRuntimeState().envResolvers?.get(definition as object) ?? getAuthRuntimeState().envResolver
}

export function resolveDefaultDefinition(): AuthDefinition {
  if (!discoveredDefinition) {
    throw authErrorDiagnostics.AUTH_R0005({ message: "[vitehub] No Auth Definition was discovered. Add `server/auth.ts` or `server.auth.ts`." })
  }
  return discoveredDefinition
}

export async function findVerifiedAuthUserId(email: string, request: Request): Promise<string | undefined> {
  if (!discoveredDefinition) return undefined
  const context = await authForRequest(request, authRequestEvent(request), discoveredDefinition).$context
  if (!context.options.database) return undefined
  const found = await context.internalAdapter.findUserByEmail(email)
  return found?.user.emailVerified === true && found.user.email.trim().toLowerCase() === email ? found.user.id : undefined
}

export function createBetterAuthOptions(definition: AuthDefinition): AuthBetterAuthRuntimeOptions {
  return resolveAuthOptions(definition, { env: envResolverFor(definition) }).providerOptions
}

export function createAuthenticationProvider<TAuth = ViteHubAuth>(options: AuthBetterAuthRuntimeOptions): TAuth {
  try {
    // SAFETY: callers pass the options of the Auth Definition that TAuth is inferred from.
    return withSessionMarker(withEndpointRateLimits(withClientAddress(betterAuth(options)))) as TAuth
  }
  catch (cause) {
    throwAuthenticationProviderError(cause, "get-auth-for-request")
  }
}

export function getAuthForDefinition<TDefinition extends AuthDefinition>(definition: TDefinition): AuthFor<TDefinition> {
  return cachedAuth(definition)
}

function cachedAuth<TAuth>(definition: AuthDefinition): TAuth {
  const state = getAuthRuntimeState()
  if (!state.auth || state.definition !== definition) {
    state.auth = createAuthenticationProvider(createBetterAuthOptions(definition))
    state.definition = definition
  }
  // SAFETY: state.auth is the instance of `definition`, the Auth Definition that TAuth is inferred from.
  return state.auth as TAuth
}

const maxRequestProviders = 16

function requestProviders(definition: AuthDefinition) {
  const state = getAuthRuntimeState()
  state.providers ??= new WeakMap()
  let providers = state.providers.get(definition)
  if (!providers) state.providers.set(definition, providers = { options: new Map(), ready: new Map(), pending: new WeakMap() })
  return providers
}

/**
 * The instance for these resolved options. Requests with an equal key share it once its context has resolved. Until
 * then only the request that started it gets it, because a Worker settles a promise only in the request that created
 * it.
 */
export function requestProvider(
  definition: AuthDefinition,
  resolved: RequestAuthOptions | Pick<RequestAuthOptions, "providerKey" | "providerOptions">,
  request: Pick<Request, "url">,
): ViteHubAuth {
  const key = resolved.providerKey
  if (key === undefined) return createAuthenticationProvider(resolved.providerOptions)
  const { ready, pending } = requestProviders(definition)
  const cached = ready.get(key)
  if (cached) {
    if (ready.size > 1) {
      ready.delete(key)
      ready.set(key, cached)
    }
    return cached.auth
  }
  let starting = pending.get(request)
  if (!starting) pending.set(request, starting = new Map())
  const started = starting.get(key)
  if (started) return started

  const auth = createAuthenticationProvider<ViteHubAuth>(resolved.providerOptions)
  starting.set(key, auth)
  const options = definition.cacheByInput && "options" in resolved ? resolved.options : undefined
  const owner = starting
  void Promise.resolve(auth.$context).then(() => {
    owner.delete(key)
    if (ready.has(key)) return
    ready.set(key, { auth, options })
    if (ready.size > maxRequestProviders) ready.delete(ready.keys().next().value!)
  }, () => {
    owner.delete(key)
  })
  return auth
}

/**
 * The Better Auth instance of the app's Auth Definition for a request that can differ from the event's own. Apps call
 * `useAuth(event)`. The Console reads it through `@vite-hub/auth/runtime/console`.
 */
export function authForRequest(
  request: Pick<Request, "headers" | "url">,
  event?: ViteHubContext,
  definition: AuthDefinition = resolveDefaultDefinition(),
): RegisteredAuth {
  const configuredURL = !hasRequestRuntimeOptions(definition) && !hasConfiguredPublicUrl() && getBaseURL()
  if (configuredURL) {
    const resolved = resolveAuthOptions(definition, { event })
    const key = resolved.providerKey
    // SAFETY: The configured URL branch uses the registered Definition without request origin overrides.
    return requestProvider(definition, {
      providerKey: key === undefined ? undefined : JSON.stringify([configuredURL, key]),
      get providerOptions() { return resolved.providerOptions },
    }, request) as RegisteredAuth
  }
  // SAFETY: resolveRequestAuthOptions uses the same registered Definition that supplies the provider type.
  return requestProvider(definition, resolveRequestAuthOptions(definition, request, event), request) as RegisteredAuth
}

interface RequestAuthOptions {
  readonly options: AuthRuntimeOptions & Record<string, unknown>
  readonly providerKey: string | undefined
  readonly providerOptions: AuthBetterAuthRuntimeOptions
}

/**
 * The options of one request, for `requestProvider()` and for the code that reads them. A `cacheByInput` Definition
 * runs its callback once per input key, so equal inputs share one options object. A request without a key, such as
 * one whose forwarded origin differs from its own, always gets fresh options.
 */
export function resolveRequestAuthOptions(
  definition: AuthDefinition,
  request: Pick<Request, "headers" | "url">,
  event?: ViteHubContext,
): RequestAuthOptions {
  if (!definition.cacheByInput || typeof definition.options !== "function") {
    return resolveAuthOptions(definition, { request, event, env: envResolverFor(definition) })
  }
  const env = envResolverFor(definition)?.(event) ?? {}
  const resolve = () => resolveAuthOptions(definition, { request, event, env: () => env })
  const providerKey = authRequestInputKey({ env, event, request })
  if (providerKey === undefined) return resolve()
  const { options, ready } = requestProviders(definition)
  const cached = ready.get(providerKey)?.options ?? options.get(providerKey) ?? resolve().options
  if (options.size > 1 || !options.has(providerKey)) {
    options.delete(providerKey)
    options.set(providerKey, cached)
    if (options.size > maxRequestProviders) options.delete(options.keys().next().value!)
  }
  return {
    options: cached,
    providerKey,
    get providerOptions() { return providerOptionsFromSnapshot(definition, cached, event) },
  }
}
