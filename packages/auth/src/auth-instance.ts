import discoveredDefinition from "#vitehub/auth/definition"
import { configuredPublicOrigins } from "@vite-hub/runtime/internal/public-url"
import { betterAuth, getBaseURL } from "better-auth"
import { isDevelopmentServer, resolveAuthOptions, trustsProxyHeaders } from "./runtime-options.ts"
import { throwAuthenticationProviderError } from "./errors.ts"
import { getAuthRuntimeState } from "./runtime-state.ts"
import { withSessionMarker } from "./session-marker.ts"
import { withClientAddress } from "./client-address.ts"
import { withEndpointRateLimits } from "./rate-limit-endpoints.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { authRequestEvent } from "./request.ts"

import type { AuthRequestProvider, AuthRuntimeEnvResolver } from "./runtime-state.ts"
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
  if (!providers) state.providers.set(definition, providers = new Map())
  const cached = providers.get(key)
  if (cached && (!cached.startedBy || cached.startedBy === request)) {
    providers.delete(key)
    providers.set(key, cached)
    return cached.auth
  }
  const auth = createAuthenticationProvider<ViteHubAuth>(resolved.providerOptions)
  const entry: AuthRequestProvider = { auth, startedBy: request }
  providers.delete(key)
  providers.set(key, entry)
  if (providers.size > maxRequestProviders) providers.delete(providers.keys().next().value!)
  const owner = providers
  void (async () => {
    try {
      await auth.$context
      entry.startedBy = undefined
      if (owner.get(key)?.startedBy) owner.set(key, entry)
    }
    catch {
      if (owner.get(key) === entry) owner.delete(key)
    }
  })()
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
    return getAuthForDefinition(definition) as RegisteredAuth
  }
  return requestProvider(definition, resolveAuthOptions(definition, { request, event, env: envResolverFor(definition) }), request) as RegisteredAuth
}
