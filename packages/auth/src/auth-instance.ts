import discoveredDefinition from "#vitehub/auth/definition"
import { configuredPublicOrigins } from "@vite-hub/runtime/internal/public-url"
import { betterAuth, getBaseURL } from "better-auth"
import { authRequestInputKey, isDevelopmentServer, resolveAuthOptions, trustsProxyHeaders } from "./runtime-options.ts"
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

/**
 * The instance for these resolved options. Requests with an equal key share it once its context has resolved. Until
 * then only the request that started it gets it, because a Worker settles a promise only in the request that created
 * it.
 */
export function requestProvider(
  definition: AuthDefinition,
  resolved: { readonly providerKey: string | undefined, readonly providerOptions: AuthBetterAuthRuntimeOptions },
  request: Pick<Request, "url">,
): ViteHubAuth {
  const key = resolved.providerKey
  if (key === undefined) return createAuthenticationProvider(resolved.providerOptions)
  const state = getAuthRuntimeState()
  state.providers ??= new WeakMap()
  let providers = state.providers.get(definition)
  if (!providers) state.providers.set(definition, providers = { ready: new Map(), pending: new WeakMap() })
  const { ready, pending } = providers
  const cached = ready.get(key)
  if (cached) {
    ready.delete(key)
    ready.set(key, cached)
    return cached
  }
  let starting = pending.get(request)
  if (!starting) pending.set(request, starting = new Map())
  const started = starting.get(key)
  if (started) return started

  const auth = createAuthenticationProvider<ViteHubAuth>(resolved.providerOptions)
  starting.set(key, auth)
  const owner = starting
  void Promise.resolve(auth.$context).then(() => {
    owner.delete(key)
    if (ready.has(key)) return
    ready.set(key, auth)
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
  if (!hasRequestRuntimeOptions(definition) && !hasConfiguredPublicUrl() && (!isDevelopmentServer() || getBaseURL())) {
    return requestProvider(definition, {
      providerKey: "static",
      get providerOptions() { return createBetterAuthOptions(definition) },
    }, request) as RegisteredAuth
  }
  if (definition.cacheByInput && typeof definition.options === "function") {
    const env = envResolverFor(definition)?.(event) ?? {}
    const providerKey = authRequestInputKey({ env, event, request })
    const resolve = () => resolveAuthOptions(definition, { request, event, env: () => env })
    const resolved = providerKey === undefined ? resolve() : {
      providerKey,
      get providerOptions() { return resolve().providerOptions },
    }
    // SAFETY: Both paths construct the registered provider from the same Auth Definition.
    return requestProvider(definition, resolved, request) as RegisteredAuth
  }
  // SAFETY: resolveAuthOptions uses the same registered Definition that supplies the provider type.
  return requestProvider(definition, resolveAuthOptions(definition, { request, event, env: envResolverFor(definition) }), request) as RegisteredAuth
}
