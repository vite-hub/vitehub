import { createAuthConsole, type AuthConsole } from "../console-runtime.ts";
import type { AuthConsoleHostOptions, AuthConsoleOptions } from "../console-types.ts";
import abilities from "#vitehub/auth/abilities"
import { toResultError } from "@vite-hub/runtime"
import { isRequest } from "@vite-hub/runtime/internal/response"
import { isRuntimeResponse } from "@vite-hub/runtime/internal/runtime-type"
import { betterAuth } from "better-auth"
import { parseUserOutput } from "better-auth/db"
import { isRecord } from "@vite-hub/internal/object"
import { HTTPError } from "nitro/h3"
import { canonicalAccessPath, resolveAuthMountPath } from "../application-path.ts"
import { normalizeAuthBasePath } from "../shared.ts"
import { hasRole } from "../roles.ts"
import { authRequestEvent, unwrapAuthRequest } from "../request.ts"
import { clientRequestOrigin } from "../client-request.ts"
import { resolveAuthOptions, trustsProxyHeaders } from "../runtime-options.ts"
import { authenticationRefusalError, authenticationRefusalResponse, getAuthenticationSession, type AuthenticationRefusal, type AuthenticationSessionSnapshot } from "../session.ts"
import { prepareSessionCookies, sendSessionCookies } from "../session-cookies.ts"
import { getAuthRuntimeState } from "../runtime-state.ts"
import { withSessionMarker } from "../session-marker.ts"
import { readSetCookies } from "../set-cookie.ts"
import { eventClientAddress, setRequestClientAddress, withClientAddress } from "../client-address.ts"
import { withEndpointRateLimits } from "../rate-limit-endpoints.ts"
import { createAuthAccessRouteMatcher, runMatchedAccessHandler, type AuthAccessRouteMatch } from "../runtime/server.ts"
import { checkAbility } from "../ability-check.ts"
import { runWithAuthEvent, setAuthOutcome, setAuthRequestIdentity, setAuthResponseOutcome } from "../request-log.ts"
import { AbilityError } from "../ability-error.ts"
import {
  authForRequest,
  createBetterAuthOptions,
  envResolverFor,
  getAuthForDefinition,
  requestProvider,
  resolveDefaultDefinition,
  resolveRequestAuthOptions,
} from "../auth-instance.ts"

import type { AbilityArgs, AbilityAuthorization, AbilityName } from "../abilities.ts"
import { parseAuthEventList, parseAuthEventWindow, type AuthEventAggregates, type AuthEventListInput, type AuthEventPage, type AuthEventStore, type AuthEventWindow } from "../events.ts"
import type { AuthAccessIdentityResolver } from "../runtime-state.ts"
import type { AccessAuthorizationContext, AccessAuthorizeOption, AnonymousAccessAuthorizationContext, ViteHubContext } from "@vite-hub/runtime"
import type {
  AuthAccessConfiguration,
  AuthAccessAuthorizationContext,
  AuthAccessRoute,
  AuthAnonymousAuthorization,
  AuthAnonymousAuthorize,
  AuthAnonymousGuardedHandler,
  AuthAuthorization,
  AuthDefinition,
  AuthGuardedHandler,
  AuthRequest,
  AuthRequestInput,
  AuthRuntimeOptions,
  AuthSignInConfiguration,
  RegisteredAuth,
  ResolvedAuthAccessRoute,
  ViteHubAuth,
} from "../types.ts"
import { authErrorDiagnostics } from "../error-diagnostics.ts"
import { findAccessPolicyPlugin } from "../access-policy.ts"
import { notMemberError } from "../members.ts"
import type { AuthMemberErrorCode } from "../members.ts"
import type { Result } from "@vite-hub/runtime"
import { signedOutError } from "../caller.ts"
import { isJwsToken, mcpOAuthResources } from "../mcp-config.ts"
import type { AuthCaller, AuthCallerResult, AuthCallerUser } from "../caller.ts"

export { createBetterAuthOptions, getAuthForDefinition } from "../auth-instance.ts"
export { findVerifiedAuthUserId } from "../auth-instance.ts"
export { resetAuth } from "../runtime-state.ts"
export { sendSessionCookies } from "../session-cookies.ts"
export { AbilityError } from "../ability-error.ts"
export type { AbilityErrorData } from "../ability-error.ts"
export { setAuthAccessIdentityResolver, setAuthRuntimeEnvResolver } from "../runtime/server.ts"

interface RequestInitWithDuplex extends RequestInit {
  duplex?: "half"
}

type HeadersInput = ConstructorParameters<typeof Headers>[0]

type AuthSignInURLs = Pick<AuthProviderSignIn, "callbackURL" | "errorCallbackURL">

type AuthProviderSignIn = AuthSignInConfiguration & { callbackURL?: string }

function providerSignIn(options: AuthRuntimeOptions & Record<string, unknown>): AuthProviderSignIn | undefined {
  const access = (options as { access?: AuthAccessConfiguration }).access
  const signIn = access?.signIn
  return typeof signIn === "object"
    ? { ...signIn, callbackURL: `${resolveAuthMountPath("/")}${(appPath(access?.afterSignIn ?? "/") ?? "/").slice(1)}` }
    : undefined
}

function headersInit(headers: AuthRequest["headers"]): HeadersInput {
  const value: unknown = headers
  if (typeof value !== "object" || value === null || typeof Reflect.get(value, Symbol.iterator) === "function") return headers as HeadersInput
  const entries: unknown = Reflect.get(value, "entries")
  if (typeof entries !== "function") return headers as HeadersInput
  // SAFETY: The Headers constructor validates each entry and throws for an invalid one.
  return Array.from(Reflect.apply(entries, value, []) as Iterable<[string, string]>)
}

function toRequest(request: AuthRequest): Request {
  if (isRequest(request)) return request
  const init: RequestInitWithDuplex = {
    method: request.method,
  }
  init.headers = new Headers(headersInit(request.headers))
  if (request.signal instanceof AbortSignal) init.signal = request.signal
  if (request.body) {
    init.body = request.body
    init.duplex = "half"
  }
  return new Request(request.url, init)
}

export function createAuthRequestRuntimeOptions(
  definition: AuthDefinition,
  request: Pick<Request, "headers" | "url">,
  event?: ViteHubContext,
): AuthRuntimeOptions {
  return resolveAuthOptions(definition, { request, event, env: envResolverFor(definition) }).requestRuntimeOptions
}

export function createAuth(definition: AuthDefinition): ViteHubAuth {
  return withSessionMarker(withEndpointRateLimits(withClientAddress(betterAuth(createBetterAuthOptions(definition))))) as ViteHubAuth
}

export function createAuthForRequest(
  definition: AuthDefinition,
  request: Pick<Request, "headers" | "url">,
  event?: ViteHubContext,
): ViteHubAuth {
  return withSessionMarker(withEndpointRateLimits(withClientAddress(betterAuth(resolveAuthOptions(definition, { request, event, env: envResolverFor(definition) }).providerOptions)))) as ViteHubAuth
}

export function handleAuthRequest(
  definition: AuthDefinition,
  input: AuthRequestInput,
  event: ViteHubContext = authRequestEvent(input),
): Promise<Response> {
  const request = unwrapAuthRequest(input)
  const address = eventClientAddress(event)
  const resolved = resolveRequestAuthOptions(definition, request, event)
  const auth = requestProvider(definition, resolved, request)
  return runWithAuthEvent(event, async () => {
    const response = await (handleSignInRoute(auth, resolved.options, request, address)
      ?? auth.handler(setRequestClientAddress(toRequest(request), address)))
    await setAuthResponseOutcome(event, response)
    return response
  })
}

function handleSignInRoute(
  auth: ViteHubAuth,
  options: AuthRuntimeOptions & Record<string, unknown>,
  request: AuthRequest,
  address: string | undefined,
): Promise<Response> | undefined {
  const signIn = providerSignIn(options)
  if (!signIn || request.method !== "GET") return
  const basePath = resolveAuthMountPath(normalizeAuthBasePath(typeof options.basePath === "string" ? options.basePath : undefined))
  const url = new URL(request.url)
  const path = canonicalAccessPath(url.pathname)
  if (path !== `${basePath}/sign-in` && path !== `${basePath}/sign-out`) return
  const headers = new Headers(headersInit(request.headers))
  const query = url.searchParams.get("redirect")
  const redirect = query === null ? undefined : appPath(query)
  if (redirect === null) {
    return Promise.resolve(textResponse("The redirect must be a path of this site, such as /docs.", 400))
  }
  const appRoot = resolveAuthMountPath("/")
  const destination = redirect === undefined ? undefined : `${appRoot}${redirect.slice(1)}`
  if (path === `${basePath}/sign-out`) {
    const site = headers.get("sec-fetch-site")
    if (site !== null && site !== "same-origin" && site !== "none") {
      return Promise.resolve(textResponse("A sign-out from another site is not allowed.", 403))
    }
    if (/prefetch/i.test(`${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""}`)) {
      return Promise.resolve(textResponse("A prefetch does not sign out.", 403))
    }
    return endSession(auth, headers, destination ?? appRoot)
  }
  return startSignIn(auth, options, headers, { ...signIn, callbackURL: destination ?? signIn.callbackURL }, address)
}

async function startSignIn(
  auth: ViteHubAuth,
  options: AuthRuntimeOptions & Record<string, unknown>,
  headers: Headers,
  signIn: AuthProviderSignIn,
  address: string | undefined,
): Promise<Response> {
  const { session, setCookies } = await getAuthenticationSession(auth, { headers })
  const response = session
    ? new Response(null, {
        headers: { location: (signIn.callbackURL ?? "/").replace(/[^\u0020-\u007E]+/gu, encodeURI) },
        status: 302,
      })
    : await createSignInResponse(auth, options, signIn, address)
  const sent = new Headers()
  for (const cookie of setCookies) sent.append("set-cookie", cookie)
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") sent.set(name, value)
  })
  for (const cookie of readSetCookies(response.headers)) sent.append("set-cookie", cookie)
  sent.set("cache-control", "no-store")
  return new Response(response.body, { headers: sent, status: response.status, statusText: response.statusText })
}

function textResponse(text: string, status: number): Response {
  return new Response(text, { headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" }, status })
}

function appPath(value: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!value.startsWith("/") || /^\/[/\\]/.test(value) || /[\u0000-\u001F\u007F]/.test(value)) return null
  const url = new URL(value, "http://app.invalid")
  if (url.pathname.startsWith("//")) return null
  return `${url.pathname}${url.search}${url.hash}`
}

/** Return a Web Request itself, or the request in the Standard Context of a request event. */
export function toAuthRequest(input: AuthRequestInput): AuthRequest {
  return unwrapAuthRequest(input)
}

/** Create a handler whose optional host context supplies the peer address, never a client-sent header. */
export function createAuthHandler(definition: AuthDefinition) {
  const auth = createAuth(definition)
  return (request: Request, host?: { clientAddress?: string }): Promise<Response> =>
    auth.handler(setRequestClientAddress(request, host?.clientAddress))
}

/** The Better Auth instance of the app's Auth Definition, for sibling packages. Apps call `useAuth()`. */
export function getAuth(): RegisteredAuth {
  return getAuthForDefinition(resolveDefaultDefinition()) as RegisteredAuth
}

/**
 * Checks `VITEHUB_MEMBERS` for a user, with the rules of sign-in, for code that has a user id but no session, such as
 * an upload ticket or a signed link. Returns `[undefined, undefined]` when the list lets the user in, or when
 * `VITEHUB_MEMBERS` is not set. Returns `AUTH_NOT_MEMBER` for a refused or unknown user, and `AUTH_GITHUB_UNAVAILABLE`
 * when GitHub cannot confirm an organization membership. Pass the request event so that Auth reads the variable from
 * the request's Cloudflare bindings.
 */
export async function checkAuthMember(userId: string, event?: AuthRequestInput): Promise<Result<void, AuthMemberErrorCode>> {
  const context = await useAuth(event).$context
  const members = findAccessPolicyPlugin(context.options.plugins)?.members
  if (!members) return [undefined, undefined]
  const user = await context.internalAdapter.findUserById(userId)
  if (!user) return [notMemberError(), undefined]
  return await members.check(context, user)
}

/**
 * Return the Better Auth instance of the app's Auth Definition for a request event or a Web `Request`.
 * The generated types give it the endpoints and fields of the Definition's plugins, so `useAuth(event).api.banUser`
 * type-checks when `server/auth.ts` uses `admin()`.
 *
 * Pass the event in a route. The instance then reads the request's host and Cloudflare bindings. Leave it out only
 * where no request exists, such as in a Schedule or a Queue job.
 */
export function useAuth(event?: AuthRequestInput): RegisteredAuth {
  if (!event) return getAuth()
  return authForRequest(unwrapAuthRequest(event), authRequestEvent(event))
}

export async function assertAuthOrigin(
  request: Pick<Request, "headers" | "url">,
  event?: ViteHubContext,
): Promise<RegisteredAuth> {
  const origin = request.headers.get("origin")
  if (!origin) throw authErrorDiagnostics.AUTH_R0006({ message: "The request origin is required." })
  const auth = authForRequest(request, event)
  if (!(await auth.$context).isTrustedOrigin(origin)) {
    throw authErrorDiagnostics.AUTH_R0007({ message: "The request origin is not trusted." })
  }
  return auth
}

export function handleAuth(input: AuthRequestInput): Promise<Response> {
  return handleAuthRequest(resolveDefaultDefinition(), input)
}

/** The options of `signOut()`. */
export interface AuthSignOutOptions {
  /** The app path to open after the sign-out, such as `/login`. Without it, `signOut()` answers `204`. */
  redirectTo?: string
}

/**
 * Signs out the session of a request event or a Web `Request` from server code, such as a GET `/logout` route.
 * Better Auth deletes the session, and the response clears its cookies. Returns a `303` redirect to `redirectTo`, or
 * `204` without it. Provider logout uses a `303` to the provider first, with `redirectTo` as its callback.
 * A request without a session gets the same answer. Throws `AUTH_SIGN_OUT_REDIRECT_INVALID` when
 * `redirectTo` is not a path of the app.
 */
export async function signOut(input: AuthRequestInput, options: AuthSignOutOptions = {}): Promise<Response> {
  const { redirectTo } = options
  if (redirectTo === undefined) return await endSession(useAuth(input), unwrapAuthRequest(input).headers, undefined)
  const location = appPath(redirectTo)
  if (location === null) {
    throw authErrorDiagnostics.AUTH_SIGN_OUT_REDIRECT_INVALID({ redirectTo })
  }
  return await endSession(useAuth(input), unwrapAuthRequest(input).headers, location)
}

async function endSession(auth: Pick<ViteHubAuth, "api">, requestHeaders: AuthRequest["headers"], redirectTo: string | undefined): Promise<Response> {
  const result = await auth.api.signOut({ asResponse: true, headers: requestHeaders, body: { callbackURL: redirectTo } })
  if (!result.ok && result.status !== 400) return result
  const headers = new Headers({ "cache-control": "no-store" })
  for (const cookie of readSetCookies(result.headers)) headers.append("set-cookie", cookie)
  const location = result.ok ? result.headers.get("location") ?? redirectTo : redirectTo
  if (location === undefined) return new Response(null, { headers, status: 204 })
  headers.set("location", location)
  return new Response(null, { headers, status: 303 })
}

function wantsHtml(request: Pick<Request, "headers" | "method">): boolean {
  return request.method === "GET" && request.headers.get("accept")?.includes("text/html") === true
}

type AuthRefusalCode = "SIGNED_OUT" | "FORBIDDEN"

const refusalCodes = new WeakMap<Response, string>()

function refusal(response: Response, code: AuthRefusalCode): Response {
  refusalCodes.set(response, code)
  return response
}

function createRefusalResponse(code: AuthRefusalCode): Response {
  const status = code === "SIGNED_OUT" ? 401 : 403
  const statusText = code === "SIGNED_OUT" ? "Unauthorized" : "Forbidden"
  return refusal(Response.json({ status, statusText, message: `${statusText}.`, data: { code } }, { status, statusText }), code)
}

function createTextRefusalResponse(text: string, code: AuthRefusalCode): Response {
  return refusal(new Response(text, {
    headers: { "content-type": "text/plain; charset=utf-8" },
    status: 403,
    statusText: "Forbidden",
  }), code)
}

function createProviderRefusalResponse(provider: AuthenticationRefusal): Response {
  const response = authenticationRefusalResponse(provider)
  if (provider.code) refusalCodes.set(response, provider.code)
  return response
}

function createForbiddenResponse(request: Pick<Request, "headers" | "method">): Response {
  return wantsHtml(request)
    ? createTextRefusalResponse("Forbidden.", "FORBIDDEN")
    : createRefusalResponse("FORBIDDEN")
}

function accessConfiguration(options: AuthRuntimeOptions & Record<string, unknown>): AuthAccessConfiguration | undefined {
  // SAFETY: Auth Definitions validate `access` before the runtime resolves their options.
  return (options as { access?: AuthAccessConfiguration }).access
}

function authAccessRoutes(
  options: AuthRuntimeOptions & Record<string, unknown>,
  routeIndexes: number[],
): AuthAccessRoute[] {
  const routes = accessConfiguration(options)?.routes
  return routeIndexes.map((routeIndex) => {
    const route = routes?.[routeIndex]
    if (!route) {
      throw authErrorDiagnostics.AUTH_R0008({ message: `[vitehub] Auth access route ${routeIndex} is unavailable at runtime.` })
    }
    return route
  })
}

async function createSignInResponse(
  auth: ViteHubAuth,
  options: AuthRuntimeOptions & Record<string, unknown>,
  signIn: AuthProviderSignIn,
  address?: string,
): Promise<Response> {
  // SAFETY: The request resolver supplies baseURL from the runtime configuration or request origin.
  const origin = new URL(options.baseURL as string).origin
  const basePath = resolveAuthMountPath(normalizeAuthBasePath(typeof options.basePath === "string" ? options.basePath : undefined))
  const response = await auth.handler(setRequestClientAddress(new Request(`${origin}${basePath}/sign-in/social`, {
    body: JSON.stringify({
      callbackURL: signIn.callbackURL,
      errorCallbackURL: signIn.errorCallbackURL,
      provider: signIn.provider,
      requestSignUp: signIn.requestSignUp,
      scopes: signIn.scopes,
    }),
    headers: {
      "content-type": "application/json",
      "accept": "application/json",
      "origin": origin,
    },
    method: "POST",
  }), address))

  if (!response.ok) return response

  const body = await response.json().catch(() => undefined) as { url?: unknown } | undefined
  if (typeof body?.url !== "string") {
    return Response.json({ error: "Auth sign-in did not return a redirect URL." }, { status: 502 })
  }

  const headers = new Headers(response.headers)
  headers.delete("content-type")
  headers.set("location", body.url)
  return new Response(null, { headers, status: 302 })
}

interface RequestSessionReads {
  cached?: Promise<RequestSessionRead>
  live?: Promise<RequestSessionRead>
}

const sessionReads = new WeakMap<object, WeakMap<AuthDefinition, RequestSessionReads>>()

interface RequestSessionRead {
  refusal?: AuthenticationRefusal
  session: AuthenticationSessionSnapshot | null
}

async function readSession(input: AuthRequestInput, auth: ViteHubAuth, headers: Headers, query?: { disableCookieCache: true }): Promise<RequestSessionRead> {
  const { refusal, session, setCookies } = await getAuthenticationSession(auth, query ? { headers, query } : { headers })
  prepareSessionCookies(input, setCookies)
  return { refusal, session }
}

function setSessionUser(input: AuthRequestInput, { session }: RequestSessionRead, roleCheck = false): void {
  if (session || roleCheck) setAuthRequestIdentity(input, roleCheck ? "roleCheck" : "session", session?.user, session?.session.impersonatedBy)
}

function cachesSessions(options: Record<string, unknown>): boolean {
  const session = options.session
  return options.preset === undefined && isRecord(session) && isRecord(session.cookieCache) && session.cookieCache.enabled === true
}

async function readRequestSession(input: AuthRequestInput, definition: AuthDefinition, routeIndexes?: number[]) {
  const request = unwrapAuthRequest(input)
  const event = authRequestEvent(input)
  const resolved = resolveRequestAuthOptions(definition, request, event)
  let auth: ViteHubAuth | undefined
  const getAuth = () => auth ??= requestProvider(definition, resolved, request)
  let reads = sessionReads.get(request)
  if (!reads) sessionReads.set(request, reads = new WeakMap())
  let entry = reads.get(definition)
  if (!entry) reads.set(definition, entry = {})
  const routes = routeIndexes && accessConfiguration(resolved.options)?.routes
  const hasRoleRoute = routeIndexes?.some((index) => {
    const route = routes?.[index]
    return typeof route === "object" && route !== null && route.role !== undefined
  })
  let read: Promise<RequestSessionRead>
  if (hasRoleRoute && cachesSessions(resolved.options)) {
    read = entry.live ??= readSession(input, getAuth(), request.headers, { disableCookieCache: true })
    entry.cached = read
  }
  else {
    read = entry.cached ??= readSession(input, getAuth(), request.headers)
  }
  const result = await read
  if (routeIndexes === undefined) setSessionUser(input, result)
  return { getAuth, event, hasRoleRoute, options: resolved.options, request, read: result, ...result }
}

type CoreAuthorization = AuthAuthorization<unknown>
type GuardContext<TEvent> = AccessAuthorizationContext<TEvent> & AuthAccessAuthorizationContext<TEvent>
type GuardAuthorize<TEvent> = AccessAuthorizeOption<TEvent> | AccessAuthorizeOption<TEvent, false>
type GuardAnonymousAuthorize<TEvent> = AuthAnonymousAuthorize<TEvent> | AuthAnonymousAuthorize<TEvent, false>

function checkedAuthorization(request: CoreAuthorization["request"], session: Record<string, unknown>, user: Record<string, unknown> & { id: string }): CoreAuthorization {
  // SAFETY: The guard read `getSession()` from the selected Auth instance.
  // An alternate access identity reaches only route `authorize` callbacks, which read the plain access context.
  return Object.freeze({ request, session, user }) as CoreAuthorization
}

type AuthCheck =
  | { authorization: CoreAuthorization, response?: undefined }
  | { authorization?: undefined, response: Response }

function reject(input: AuthRequestInput, response: Response): AuthCheck {
  logRefusal(input, response)
  return { response }
}

function logRefusal(input: AuthRequestInput, response: Response): void {
  const code = refusalCodes.get(response)
  setAuthOutcome(input, { outcome: "refused", status: response.status, ...(code ? { code } : {}) })
}


const nativeResponseClone = Object.getOwnPropertyDescriptor(Response.prototype, "clone")?.value

function sendableRuntimeResponse(value: Response, request: Pick<Request, "headers" | "method">): Response {
  if (!Object.prototype.hasOwnProperty.call(value, "then")) return value
  try {
    return nativeResponseClone ? Reflect.apply(nativeResponseClone, value, []) : createForbiddenResponse(request)
  }
  catch {
    return createForbiddenResponse(request)
  }
}

async function runAccessAuthorize<TContext extends Pick<AuthAccessAuthorizationContext, "request">>(
  authorize: (context: TContext) => unknown,
  context: TContext,
  deny: () => Response = () => createForbiddenResponse(context.request),
): Promise<{ response?: Response }> {
  const result: unknown = authorize(context)
  if (isRuntimeResponse(result)) return { response: sendableRuntimeResponse(result, context.request) }

  const resolved: unknown = await result
  if (resolved === true) return {}
  if (isRuntimeResponse(resolved)) return { response: sendableRuntimeResponse(resolved, context.request) }
  return { response: deny() }
}

async function checkAuthRequest(
  input: AuthRequestInput,
  definition: AuthDefinition,
  routeIndexes?: number[],
  requiredAuthorizeRouteIndexes: number[] = [],
  redirectToSignIn = true,
  resolveIdentity?: AuthAccessIdentityResolver,
  signInURLs?: AuthSignInURLs,
  requiredRoleRouteIndexes: number[] = [],
): Promise<AuthCheck> {
  const { getAuth, event, hasRoleRoute, options, read, refusal: providerRefusal, request, session } = await readRequestSession(input, definition, routeIndexes)
  if (providerRefusal) return reject(input, createProviderRefusalResponse(providerRefusal))
  const identity = await resolveIdentity?.(toRequest(request), input, Boolean(session))
  if (isRuntimeResponse(identity)) {
    setSessionUser(input, read)
    return reject(input, identity)
  }
  if (identity || session) {
    if (routeIndexes === undefined) {
      return { authorization: checkedAuthorization(request, identity ? {} : session!.session, identity ?? session!.user) }
    }

    const requiredAuthorizeRoutes = new Set(requiredAuthorizeRouteIndexes)
    const requiredRoleRoutes = new Set(requiredRoleRouteIndexes)
    const routes = authAccessRoutes(options, routeIndexes)
    const checksSessionRole = !identity && hasRoleRoute
    setSessionUser(input, read, checksSessionRole)
    const authorization = checkedAuthorization(request, identity ? {} : read.session!.session, identity ?? read.session!.user)
    for (const [index, route] of routes.entries()) {
      const authorize = typeof route === "object" && route !== null ? route.authorize : undefined
      const role = typeof route === "object" && route !== null ? route.role : undefined
      const missesBuiltCheck = (!authorize && requiredAuthorizeRoutes.has(routeIndexes[index]!)) || (role === undefined && requiredRoleRoutes.has(routeIndexes[index]!))
      if (missesBuiltCheck) {
        return reject(input, createForbiddenResponse(request))
      }
      if (role !== undefined && !hasRole(authorization.user, role)) return reject(input, createForbiddenResponse(request))
      if (!authorize) continue
      const rejection = await runAccessAuthorize(authorize, { ...authorization, event })
      if (rejection.response) return reject(input, rejection.response)
    }
    return { authorization }
  }

  if (hasRoleRoute) setSessionUser(input, read, true)

  if (!wantsHtml(request)) {
    return reject(input, createRefusalResponse("SIGNED_OUT"))
  }

  if (!redirectToSignIn) {
    return reject(input, createRefusalResponse("SIGNED_OUT"))
  }

  if (new URL(request.url).searchParams.has("auth_error")) {
    return reject(input, createTextRefusalResponse("Unauthorized.", "SIGNED_OUT"))
  }

  const signIn = providerSignIn(options)
  return reject(input, signIn
    ? await createSignInResponse(getAuth(), options, { ...signIn, ...signInURLs }, eventClientAddress(event))
    : createRefusalResponse("SIGNED_OUT"))
}

async function checkAuthorizeRequest<TInput extends AuthRequestInput>(
  input: TInput,
  authorize: GuardAuthorize<TInput & ViteHubContext>,
  definition: AuthDefinition,
): Promise<AuthCheck> {
  const { refusal: providerRefusal, request, session } = await readRequestSession(input, definition)
  if (providerRefusal) return reject(input, createProviderRefusalResponse(providerRefusal))
  if (!session) return reject(input, createRefusalResponse("SIGNED_OUT"))
  const authorization = checkedAuthorization(request, session.session, session.user)
  if (authorize === true) return { authorization }
  const context = { ...authorization, event: authRequestEvent(input) } as GuardContext<TInput & ViteHubContext>
  const rejection = await runAccessAuthorize<typeof context>(authorize, context)
  return rejection.response ? reject(input, rejection.response) : { authorization }
}

/**
 * Like `withAuthorization()`, but a signed-out caller also reaches `authorize`, with `session` and `user` set to `null`.
 * Use it for resources that a signed-out caller can open, such as files shared by public link.
 * `false` returns `401` for a signed-out caller and `403` for a signed-in one. It never redirects to sign-in.
 */
export function withAnonymousAuthorization<TInput extends AuthRequestInput, TResult>(
  authorize: AuthAnonymousAuthorize<TInput & ViteHubContext>,
  handler: AuthAnonymousGuardedHandler<TInput, TResult>,
  definition?: undefined,
): (input: TInput) => Promise<TResult | Response>
export function withAnonymousAuthorization<TInput extends AuthRequestInput, TResult>(
  authorize: AuthAnonymousAuthorize<TInput & ViteHubContext, false>,
  handler: AuthAnonymousGuardedHandler<TInput, TResult, unknown>,
  definition: AuthDefinition | undefined,
): (input: TInput) => Promise<TResult | Response>
export function withAnonymousAuthorization<TInput extends AuthRequestInput, TResult>(
  authorize: GuardAnonymousAuthorize<TInput & ViteHubContext>,
  handler: AuthAnonymousGuardedHandler<TInput, TResult>,
  definition?: AuthDefinition,
): (input: TInput) => Promise<TResult | Response> {
  if (typeof authorize !== "function") {
    throw authErrorDiagnostics.AUTH_R0014({ message: "[vitehub] `authorize` must be a function." })
  }
  if (typeof handler !== "function") {
    throw authErrorDiagnostics.AUTH_R0015({ message: "[vitehub] withAnonymousAuthorization() requires a handler function." })
  }
  return async (input) => {
    const { refusal: providerRefusal, request, session } = await readRequestSession(input, definition ?? resolveDefaultDefinition())
    if (providerRefusal) {
      const response = createProviderRefusalResponse(providerRefusal)
      logRefusal(input, response)
      return sendSessionCookies(input, response)
    }
    const authorization: CoreAuthorization | AuthAnonymousAuthorization = session
      ? checkedAuthorization(request, session.session, session.user)
      : Object.freeze({ request, session: null, user: null })
    const deny = session ? undefined : () => createRefusalResponse("SIGNED_OUT")
    type Event = TInput & ViteHubContext
    const context = { ...authorization, event: authRequestEvent(input) } as GuardContext<Event> | AnonymousAccessAuthorizationContext<Event>
    const rejection = await runAccessAuthorize<typeof context>(authorize, context, deny)
    if (rejection.response) {
      logRefusal(input, rejection.response)
      return sendSessionCookies(input, rejection.response)
    }
    return sendSessionCookies(input, await handler(input, authorization as AuthAuthorization | AuthAnonymousAuthorization))
  }
}

/**
 * Wraps a server handler so it runs only with a signed-in Auth Session.
 * The handler receives the checked `authorization`. Otherwise the wrapper returns `401`, or starts `access.signIn` for HTML requests.
 */
export function withAuth<TInput extends AuthRequestInput, TResult>(
  handler: AuthGuardedHandler<TInput, TResult>,
  definition?: undefined,
): (input: TInput) => Promise<TResult | Response>
export function withAuth<TInput extends AuthRequestInput, TResult>(
  handler: AuthGuardedHandler<TInput, TResult, unknown>,
  definition: AuthDefinition | undefined,
): (input: TInput) => Promise<TResult | Response>
export function withAuth<TInput extends AuthRequestInput, TResult>(
  handler: AuthGuardedHandler<TInput, TResult>,
  definition?: AuthDefinition,
): (input: TInput) => Promise<TResult | Response> {
  if (typeof handler !== "function") {
    throw authErrorDiagnostics.AUTH_R0015({ message: "[vitehub] withAuth() requires a handler function." })
  }
  return async (input) => {
    const { authorization, response } = await checkAuthRequest(input, definition ?? resolveDefaultDefinition())
    if (response) return sendSessionCookies(input, response)
    return sendSessionCookies(input, await handler(input, authorization as AuthAuthorization))
  }
}

/**
 * Wraps a resource handler, such as a Blob serve route or a Collection, so it runs only after `authorize` accepts the request.
 * Returns `401` without a session, `403` when `authorize` returns `false`, and a custom `Response` as-is.
 * It never redirects to sign-in, so image and fetch requests receive a status code.
 */
export function withAuthorization<TInput extends AuthRequestInput, TResult>(
  authorize: AccessAuthorizeOption<TInput & ViteHubContext>,
  handler: AuthGuardedHandler<TInput, TResult>,
  definition?: undefined,
): (input: TInput) => Promise<TResult | Response>
export function withAuthorization<TInput extends AuthRequestInput, TResult>(
  authorize: AccessAuthorizeOption<TInput & ViteHubContext, false>,
  handler: AuthGuardedHandler<TInput, TResult, unknown>,
  definition: AuthDefinition | undefined,
): (input: TInput) => Promise<TResult | Response>
export function withAuthorization<TInput extends AuthRequestInput, TResult>(
  authorize: GuardAuthorize<TInput & ViteHubContext>,
  handler: AuthGuardedHandler<TInput, TResult>,
  definition?: AuthDefinition,
): (input: TInput) => Promise<TResult | Response> {
  if (authorize !== true && typeof authorize !== "function") {
    throw authErrorDiagnostics.AUTH_R0014({ message: "[vitehub] `authorize` must be true or a function." })
  }
  if (typeof handler !== "function") {
    throw authErrorDiagnostics.AUTH_R0015({ message: "[vitehub] withAuthorization() requires a handler function." })
  }
  return async (input) => {
    const { authorization, response } = await checkAuthorizeRequest(input, authorize, definition ?? resolveDefaultDefinition())
    if (response) return sendSessionCookies(input, response)
    return sendSessionCookies(input, await handler(input, authorization as AuthAuthorization))
  }
}

async function rejectionError(response: Response, code = refusalCodes.get(response)): Promise<HTTPError> {
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  const isJson = headers.get("content-type")?.toLowerCase().includes("json") === true
  if (!isJson) headers.delete("content-type")
  const text = await response.text()
  let body: unknown
  if (isJson) {
    try {
      body = JSON.parse(text)
    }
    catch { /* Keep a malformed JSON response as the error message. */ }
  }
  const jsonBody = body !== null && typeof body === "object" && !Array.isArray(body) ? { ...body } : undefined
  let message = typeof body === "string" ? body : body === undefined ? text : undefined
  if (body !== null && typeof body === "object") {
    if ("error" in body && typeof body.error === "string") message = body.error
    else if ("message" in body && typeof body.message === "string") message = body.message
  }
  return new HTTPError({
    body: jsonBody,
    data: code ? { code } : jsonBody === undefined ? body : undefined,
    headers,
    message: message || undefined,
    status: response.status,
    statusText: response.statusText || undefined,
  })
}

async function requireCheck(input: AuthRequestInput, check: Promise<AuthCheck>): Promise<CoreAuthorization> {
  const { authorization, response } = await check
  if (response) throw await rejectionError(sendSessionCookies(input, response), refusalCodes.get(response))
  return authorization
}

/**
 * Return the checked request, Session, and user of a signed-in caller, or throw an `HTTPError`.
 * It rejects like `withAuth()`: `401`, or the `access.signIn` redirect for an HTML request.
 *
 * ```ts [server/api/profile.get.ts]
 * export default defineHandler(async (event) => {
 *   const { user } = await requireAuth(event)
 *   return { id: user.id }
 * })
 * ```
 */
export function requireAuth(event: AuthRequestInput, definition?: undefined): Promise<AuthAuthorization>
export function requireAuth(event: AuthRequestInput, definition: AuthDefinition | undefined): Promise<CoreAuthorization>
export function requireAuth(event: AuthRequestInput, definition?: AuthDefinition): Promise<CoreAuthorization> {
  return requireCheck(event, checkAuthRequest(event, definition ?? resolveDefaultDefinition()))
}

/**
 * Return the checked request, Session, and user after `authorize` accepts the request, or throw an `HTTPError`.
 * It rejects like `withAuthorization()`: `401` without a session, `403` when `authorize` returns `false`, or the
 * status and headers of the callback's `Response`. It never redirects to sign-in.
 */
export function requireAuthorization<TInput extends AuthRequestInput>(
  event: TInput,
  authorize: AccessAuthorizeOption<TInput & ViteHubContext>,
  definition?: undefined,
): Promise<AuthAuthorization>
export function requireAuthorization<TInput extends AuthRequestInput>(
  event: TInput,
  authorize: AccessAuthorizeOption<TInput & ViteHubContext, false>,
  definition: AuthDefinition | undefined,
): Promise<CoreAuthorization>
export function requireAuthorization<TInput extends AuthRequestInput>(
  event: TInput,
  authorize: GuardAuthorize<TInput & ViteHubContext>,
  definition?: AuthDefinition,
): Promise<CoreAuthorization> {
  if (authorize !== true && typeof authorize !== "function") {
    throw authErrorDiagnostics.AUTH_R0014({ message: "[vitehub] `authorize` must be true or a function." })
  }
  return requireCheck(event, checkAuthorizeRequest(event, authorize, definition ?? resolveDefaultDefinition()))
}

/**
 * Route middleware that checks access before H3 applies `validate.query` and `validate.headers`.
 * Put it in `middleware` of `defineHandler()` or `defineValidatedHandler()`.
 * It returns nothing when the check passes, so the route answers with its handler.
 * Without `authorize`, it rejects like `requireAuth()`. With `authorize`, it rejects like `requireAuthorization()`.
 * For path parameters, call H3's `getValidatedRouterParams(event, schema)` in the handler after checking access.
 *
 * ```ts [server/api/inbox.get.ts]
 * export default defineValidatedHandler({
 *   middleware: [authMiddleware()],
 *   validate: { query: v.object({ view: v.picklist(["open", "archived"]) }) },
 *   handler: async (event) => {
 *     const { user } = await requireAuth(event)
 *     return listInbox(user.id, event.url.searchParams.get("view"))
 *   },
 * })
 * ```
 */
export function authMiddleware<TInput extends AuthRequestInput>(
  authorize?: AccessAuthorizeOption<TInput & ViteHubContext>,
): (event: TInput) => Promise<void> {
  if (authorize !== undefined && authorize !== true && typeof authorize !== "function") {
    throw authErrorDiagnostics.AUTH_R0014({ message: "[vitehub] `authorize` must be true or a function." })
  }
  return async (event) => {
    if (authorize === undefined) await requireAuth(event)
    else await requireAuthorization(event, authorize)
  }
}

const callerReads = new WeakMap<object, WeakMap<AuthDefinition, Promise<AuthCallerResult<unknown>>>>()

/**
 * Return who calls: a person with an Auth Session (`kind: "browser"`), or an Agent with an MCP access token of
 * `mcpOAuth()` (`kind: "agent"`), checked like `verifyMcpRequest()`. The longest matching resource path wins. At that
 * path, the query must match exactly unless a resource has no query. On other paths, or when the origin has just one
 * resource, the token must name the first resource of the origin. Like
 * `verifyMcpRequest()`, it accepts `jwt()` and an `oauthProvider()` with `resources` that the app adds without
 * `mcpOAuth()`. A bearer token that is not a JWT, such as a session token of `bearer()`, is read as a session.
 * Returns `[error, caller]`: `AUTH_SIGNED_OUT` without either, and `AUTH_MCP_TOKEN_INVALID` for a JWT bearer token
 * that fails a check. `requireCaller()` throws in place of the error. `requireAuth()` stays session-only.
 *
 * ```ts [server/api/notes.delete.ts]
 * export default defineHandler(async (event) => {
 *   const [error, caller] = await checkCaller(event)
 *   if (error) throw new HTTPError({ status: 401, message: error.why })
 *   if (caller.kind !== "browser") throw new HTTPError({ status: 403, message: "Only the person can delete notes." })
 *   return deleteNotes(caller.user.id)
 * })
 * ```
 */
export function checkCaller(event: AuthRequestInput, definition?: undefined): Promise<AuthCallerResult>
export function checkCaller(event: AuthRequestInput, definition: AuthDefinition | undefined): Promise<AuthCallerResult<unknown>>
export function checkCaller(event: AuthRequestInput, definition: AuthDefinition = resolveDefaultDefinition()): Promise<AuthCallerResult<unknown>> {
  const request = unwrapAuthRequest(event)
  let reads = callerReads.get(request)
  if (!reads) callerReads.set(request, reads = new WeakMap())
  let read = reads.get(definition)
  if (!read) {
    read = readCaller(event, definition)
    read.catch(() => reads.delete(definition))
    reads.set(definition, read)
  }
  return read
}

/**
 * Return who calls, as `checkCaller()` reads it, or throw an `HTTPError` with status `401`. `data.code` is
 * `AUTH_SIGNED_OUT` or `AUTH_MCP_TOKEN_INVALID`. An invalid MCP access token also gets `WWW-Authenticate: Bearer error="invalid_token"`.
 *
 * ```ts [server/api/notes.get.ts]
 * export default defineHandler(async (event) => {
 *   const caller = await requireCaller(event)
 *   return listNotes(caller.user.id)
 * })
 * ```
 */
export function requireCaller(event: AuthRequestInput, definition?: undefined): Promise<AuthCaller>
export function requireCaller(event: AuthRequestInput, definition: AuthDefinition | undefined): Promise<AuthCaller<unknown>>
export async function requireCaller(event: AuthRequestInput, definition?: AuthDefinition): Promise<AuthCaller<unknown>> {
  const [error, caller] = await checkCaller(event, definition)
  if (!error) return caller
  const headers = error.code === "AUTH_MCP_TOKEN_INVALID" ? { "www-authenticate": "Bearer error=\"invalid_token\"" } : undefined
  throw new HTTPError({ cause: error, data: { code: error.code }, headers, message: error.message, status: 401 })
}

async function readCaller(event: AuthRequestInput, definition: AuthDefinition): Promise<AuthCallerResult<unknown>> {
  const request = unwrapAuthRequest(event)
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]
  if (token) {
    const auth = authForRequest(request, authRequestEvent(event), definition)
    const { options } = await auth.$context
    if (isJwsToken(token) && mcpOAuthResources(options.plugins).length) {
      const { verifyAppAccessToken } = await import("../mcp-token.ts")
      const url = new URL(request.url)
      const origin = clientRequestOrigin(request, trustsProxyHeaders(options))
      const [error, caller] = await verifyAppAccessToken(token, origin, url, auth)
      if (error) return [error, undefined]
      // SAFETY: The token check read this record with `findUserById()`, so it is the Auth user row.
      const user = parseUserOutput(options, caller.user as AuthCallerUser)
      setAuthRequestIdentity(event, "agent", user)
      return [undefined, Object.freeze({
        client: { id: caller.clientId, name: caller.clientName },
        kind: "agent",
        scopes: caller.scopes,
        user,
      })]
    }
  }
  const { session } = await readRequestSession(event, definition)
  if (!session) return [signedOutError(), undefined]
  // SAFETY: Better Auth's `getSession()` returns the Session and the Auth user row of the app's Auth instance.
  return [undefined, Object.freeze({ kind: "browser", session: session.session as CoreAuthorization["session"], user: session.user as AuthCallerUser })]
}

const abilitySessions = new WeakMap<object, Promise<AuthAuthorization | AuthAnonymousAuthorization>>()

function readAbilityAuthorization(input: AuthRequestInput): Promise<AuthAuthorization | AuthAnonymousAuthorization> {
  let pending = abilitySessions.get(input)
  if (!pending) {
    pending = readRequestSession(input, resolveDefaultDefinition()).then(({ refusal, request, session }) => {
      if (refusal) throw authenticationRefusalError(refusal)
      return session
        ? checkedAuthorization(request, session.session, session.user) as AuthAuthorization
        : Object.freeze({ request, session: null, user: null })
    })
    pending.catch(() => abilitySessions.delete(input))
    abilitySessions.set(input, pending)
  }
  return pending
}

/**
 * Checks a rule from `shared/abilities.ts` for the caller of a request. Returns the checked request, session, and user.
 * Throws an `AbilityError` when the rule refuses: `401` for a signed-out caller, else `403` or the status of `deny()`.
 *
 * @example
 * const post = await getPost(id)
 * const { user } = await requireAbility(event, "posts.edit", post)
 */
export async function requireAbility<const Name extends AbilityName>(
  event: AuthRequestInput,
  name: Name,
  ...args: AbilityArgs<Name>
): Promise<AbilityAuthorization<Name>> {
  const authorization = await readAbilityAuthorization(event)
  const refusal = checkAbility(abilities, authorization.user, name, args)
  if (refusal) throw new AbilityError(refusal)
  // SAFETY: the rule allowed the caller. Only a `guest()` rule allows a signed-out caller, which the type includes.
  return authorization as AbilityAuthorization<Name>
}

/**
 * Whether a rule from `shared/abilities.ts` allows the caller of a request.
 *
 * @example
 * const editable = await can(event, "posts.edit", post)
 */
export async function can<const Name extends AbilityName>(event: AuthRequestInput, name: Name, ...args: AbilityArgs<Name>): Promise<boolean> {
  const authorization = await readAbilityAuthorization(event)
  return checkAbility(abilities, authorization.user, name, args) === null
}

const reusableAccessChecks = new WeakMap<object, WeakMap<AuthDefinition, Map<string, boolean>>>()

async function checkAuthAccessRequest(
  input: AuthRequestInput,
  definition: AuthDefinition,
  routeIndexes: number[],
  requiredAuthorizeRouteIndexes: number[],
  options: { redirectToSignIn?: boolean, requiredRoleRouteIndexes?: number[], reuse?: boolean, remember?: boolean, signIn?: AuthSignInURLs } = {},
): Promise<Response | undefined> {
  const key = `${routeIndexes.join(",")}|${requiredAuthorizeRouteIndexes.join(",")}|${options.requiredRoleRouteIndexes?.join(",") ?? ""}`
  const request = unwrapAuthRequest(input)
  let definitions = reusableAccessChecks.get(request)
  let accepted = definitions?.get(definition)
  const reusable = accepted?.get(key)
  if (reusable === true || (options.reuse && reusable === false)) return
  const resolvers = getAuthRuntimeState().accessIdentityResolvers
  const resolveIdentity = resolvers?.size ? resolvers.get(new URL(request.url).pathname) : undefined
  const { response } = await checkAuthRequest(input, definition, routeIndexes, requiredAuthorizeRouteIndexes, options.redirectToSignIn !== false, resolveIdentity, options.signIn, options.requiredRoleRouteIndexes)
  if (response) return sendSessionCookies(input, response)
  if (options.reuse || options.remember) {
    if (!definitions) reusableAccessChecks.set(request, definitions = new WeakMap())
    if (!accepted) definitions.set(definition, accepted = new Map())
    accepted.set(key, options.reuse === true)
  }
}

/** Bind discovered access routes to a Web Request or host request handler. */
export function createAuthAccessHandler(
  routes: readonly ResolvedAuthAccessRoute[],
  definition?: AuthDefinition,
  publicRoutes: readonly string[] = [],
): (input: AuthRequestInput) => Promise<Response | undefined> {
  let match: ReturnType<typeof createAuthAccessRouteMatcher> | undefined
  const runMatched = async (input: AuthRequestInput, matched: readonly AuthAccessRouteMatch[]) => {
    if (matched.length === 0) return
    const routeIndexes: number[] = []
    const authorizeIndexes: number[] = []
    const roleIndexes: number[] = []
    for (const rule of matched) {
      routeIndexes.push(rule.index)
      if (rule.authorize) authorizeIndexes.push(rule.index)
      if (rule.role) roleIndexes.push(rule.index)
    }
    return await checkAuthAccessRequest(input, definition ?? resolveDefaultDefinition(), routeIndexes, authorizeIndexes, { remember: true, requiredRoleRouteIndexes: roleIndexes })
  }
  const handler = (input: AuthRequestInput) => runMatched(input, (match ??= createAuthAccessRouteMatcher(routes, publicRoutes))(input))
  Object.defineProperty(handler, runMatchedAccessHandler, { value: runMatched })
  return handler
}

export async function requireAuthAccessRoutes(
  input: AuthRequestInput,
  routeIndexes: number[],
  definition: AuthDefinition = resolveDefaultDefinition(),
  requiredAuthorizeRouteIndexes: number[] = [],
  options: {
    redirectToSignIn?: boolean
    /** The indexes of the matched routes that have `role`. A runtime Definition without that role refuses. */
    requiredRoleRouteIndexes?: number[]
    /** Where Better Auth returns after this sign-in, replacing `access.signIn.callbackURL` and `errorCallbackURL`. */
    signIn?: AuthSignInURLs
    /** Reuse successful checks of these exact rules and Definition on this request, including in app Auth middleware. */
    reuse?: boolean
  } = {},
): Promise<Response | undefined> {
  if (!Array.isArray(routeIndexes) || routeIndexes.length === 0 || routeIndexes.some(routeIndex => !Number.isSafeInteger(routeIndex) || routeIndex < 0)) {
    throw authErrorDiagnostics.AUTH_R0009({ message: "[vitehub] Auth access route indexes must be a non-empty array of non-negative integers." })
  }
  if (!Array.isArray(requiredAuthorizeRouteIndexes) || requiredAuthorizeRouteIndexes.some(routeIndex => !Number.isSafeInteger(routeIndex) || routeIndex < 0)) {
    throw authErrorDiagnostics.AUTH_R0010({ message: "[vitehub] Required Auth authorize route indexes must be an array of non-negative integers." })
  }
  const roleIndexes = options.requiredRoleRouteIndexes
  if (roleIndexes !== undefined && (!Array.isArray(roleIndexes) || roleIndexes.some(routeIndex => !Number.isSafeInteger(routeIndex) || routeIndex < 0))) {
    throw authErrorDiagnostics.AUTH_R0010({ message: "[vitehub] Required Auth role route indexes must be an array of non-negative integers." })
  }
  return await checkAuthAccessRequest(input, definition, routeIndexes, requiredAuthorizeRouteIndexes, options)
}

/**
 * The Auth route that ViteHub mounts at `/api/auth/**`, as a Fetchable. It reads the client address and the
 * Cloudflare bindings from the Standard Context of the Request.
 */
const authRoute = {
  fetch(request: Request): Promise<Response> {
    return handleAuth(request)
  },
}

export default authRoute

/** Read the configured log from server code. Apply access checks before returning it to a caller. */
export function getAuthEvents(definition: AuthDefinition = resolveDefaultDefinition(), request?: Pick<Request, "headers" | "url">): AuthEventStore | undefined {
  const events = resolveAuthOptions(definition, { request, env: envResolverFor(definition) }).options.events
  return events ? events.store : undefined
}

/** Why `listAuthEvents()` or `aggregateAuthEvents()` returned an error. */
export type AuthEventReadErrorCode = "AUTH_EVENT_QUERY_INVALID" | "AUTH_EVENT_READ_FAILED"

async function readAuthEvents<T>(
  definition: AuthDefinition | undefined,
  parse: () => unknown,
  read: (store: AuthEventStore) => Promise<T>,
): Promise<Result<T, AuthEventReadErrorCode>> {
  const store = getAuthEvents(definition)
  if (!store) throw authErrorDiagnostics.AUTH_R0018({ message: "Auth events are disabled. Configure events.store in defineAuth()." })
  try {
    parse()
  }
  catch (error) {
    const invalid = authErrorDiagnostics.AUTH_EVENT_QUERY_INVALID.is(error) ? error : authErrorDiagnostics.AUTH_EVENT_QUERY_INVALID({ problem: "input", cause: error })
    return [Object.assign(toResultError(invalid), { status: 400 }), undefined]
  }
  try {
    return [undefined, await read(store)]
  }
  catch (error) {
    return [toResultError(authErrorDiagnostics.AUTH_EVENT_READ_FAILED({ cause: error })), undefined]
  }
}

/** Read one page of the Auth event log. Invalid filters and store failures return `[error, undefined]`. */
export function listAuthEvents(input: AuthEventListInput = {}, definition?: AuthDefinition): Promise<Result<AuthEventPage, AuthEventReadErrorCode>> {
  return readAuthEvents(definition, () => parseAuthEventList(input), store => store.list(input))
}

/** Count the Auth events of a window. An invalid window and store failures return `[error, undefined]`. */
export function aggregateAuthEvents(window: AuthEventWindow, definition?: AuthDefinition): Promise<Result<AuthEventAggregates, AuthEventReadErrorCode>> {
  return readAuthEvents(definition, () => parseAuthEventWindow(window), store => store.aggregate(window))
}

/**
 * Resolve the primary Definition once, with the same request context for the provider and Console policy.
 * `host.impersonation` lets the Console start impersonation. It is off by default.
 */
export function getAuthConsoleForRequest(request: Request, event?: ViteHubContext, host?: AuthConsoleHostOptions): AuthConsole {
  const definition = resolveDefaultDefinition()
  const resolved = resolveRequestAuthOptions(definition, request, event);
  return createAuthConsole(
    requestProvider(definition, resolved, request),
    resolved.options.console as AuthConsoleOptions | undefined,
    resolved.options.events ? resolved.options.events.store : undefined,
    host,
  );
}
