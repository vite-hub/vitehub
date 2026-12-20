import { memoryAdapter } from "better-auth/adapters/memory"
import definitionForApp, { getAuthApp } from "#vitehub/auth/definition"
import { createAuthMiddleware } from "better-auth/api"
import { getAuthTables } from "better-auth/db"
import { clientRequest } from "@vite-hub/internal/runtime/client-request"
import { forwardedRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { isRecord as isPlainObject } from "@vite-hub/internal/object"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { configuredAppOrigin, configuredPublicOrigins } from "@vite-hub/runtime/internal/public-url"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { resolveAuthMountPath } from "./application-path.ts"
import { createAdminClaimPlugin, readAdminClaim } from "./admin-claim.ts"
import { createAdminsPlugin, hasAdminUserIds, readAdmins } from "./admins.ts"
import { createFirstAdminPlugin } from "./first-admin.ts"
import { createSignUpModePlugin } from "./sign-up-mode.ts"
import { createLastAdminPlugin } from "./last-admin.ts"
import { assertAuthDatabaseIdStrategy, authDatabaseName, authMemoryDatabaseError } from "./database-options.ts"
import { assertAuthDatabaseNames } from "./database-schema-options.ts"
import { withPasswordHasher } from "./password.ts"
import { ensureWebContainerRequestState } from "./web-container-request-state.ts"
import { withWebContainerCookies } from "./web-container-cookies.ts"
import { applyAuthPreset } from "./preset-options.ts"
import { resolveAuthSecrets } from "./secret.ts"
import { validateAuthEvents } from "./events-config.ts"
import { createAuthEventsPlugin } from "./event-plugin.ts"
import { createRequestLogPlugin, withRequestLogger } from "./request-log.ts"
import { createImpersonationPlugin, withImpersonationExpiry } from "./impersonation-plugin.ts"
import { getAuthRuntimeState, resetAuth } from "./runtime-state.ts"
import { clientAddressHeader } from "./client-address.ts"
import { endpointRateLimitRules } from "./rate-limit-endpoints.ts"
import { createSessionRefreshPlugin } from "./session-refresh.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { normalizeAuthBasePath } from "./shared.ts"
import { optionsKey } from "./options-key.ts"
import { authCloudflareEnv } from "./request.ts"
import { validateAuthAccessPolicy, validateAuthAccessRouteRoles, validateAuthComponents } from "./definition.ts"
import { createAccessPolicyPlugin } from "./access-policy.ts"
import { createDeleteAccount, validateDeleteAccount } from "./delete-account.ts"
import { assertMembersSessionStore, createMembersGate, readMembers, withMemberScopes } from "./members.ts"

import type { BetterAuthOptions } from "better-auth"
import type { ViteHubContext } from "@vite-hub/runtime"
import type {
  AuthBetterAuthRuntimeOptions,
  AuthDefinition,
  AuthDefinitionResolver,
  AuthRuntimeContext,
  AuthRuntimeOptions,
  AuthSessionOptions,
} from "./types.ts"

function isAuthDatabasePlacement(value: unknown): boolean {
  return typeof value === "boolean"
    || (isPlainObject(value) && Object.keys(value).length > 0 && Object.keys(value).every(key => key === "dedicated" || key === "name"))
}

function isAuthSecondaryStoragePlacement(value: unknown): boolean {
  return typeof value === "boolean" || (isPlainObject(value) && Object.hasOwn(value, "store") && Object.keys(value).every(key => key === "store"))
}

function sharedMemoryDatabase(definition: AuthDefinition): NonNullable<BetterAuthOptions["database"]> {
  const state = getAuthRuntimeState()
  const databases = getViteHubTestMode()?.backend("auth", () => new WeakMap<object, Record<string, unknown[]>>(), resetAuth)
    ?? (state.memoryDatabases ??= new WeakMap())
  const tables = databases.get(definition) ?? {}
  databases.set(definition, tables)
  return (options: BetterAuthOptions) => {
    for (const { modelName } of Object.values(getAuthTables(options))) tables[modelName] ??= []
    return memoryAdapter(tables)(options)
  }
}

declare const __VITEHUB_AUTH_DEV__: boolean | undefined

/**
 * True on a development server. The Auth Vite plugin sets `__VITEHUB_AUTH_DEV__` in the server bundle: `true` for
 * `vite dev` and a Nitro dev server, `false` for a build. A Cloudflare Worker has no `NODE_ENV`, so the flag decides there.
 */
export function isDevelopmentServer(): boolean {
  if (typeof __VITEHUB_AUTH_DEV__ === "boolean") return __VITEHUB_AUTH_DEV__
  if (getViteHubTestMode()) return true
  const mode = globalThis.process?.env?.NODE_ENV
  return mode === "development" || mode === "test"
}

function withRateLimitDefaults(
  options: Pick<BetterAuthOptions, "rateLimit" | "secondaryStorage">,
  ownsDatabase: boolean,
): NonNullable<BetterAuthOptions["rateLimit"]> {
  const rateLimit = options.rateLimit
  const database = ownsDatabase && !rateLimit?.storage && !rateLimit?.customStorage && !options.secondaryStorage
  return {
    ...rateLimit,
    enabled: rateLimit?.enabled ?? !isDevelopmentServer(),
    customRules: endpointRateLimitRules(rateLimit?.customRules),
    ...(database ? { storage: "database" } : {}),
  }
}

function withAdvancedDefaults(advanced: BetterAuthOptions["advanced"]): NonNullable<BetterAuthOptions["advanced"]> {
  const disableOriginCheck = advanced?.disableOriginCheck ?? false
  if (advanced?.ipAddress?.ipAddressHeaders) return { ...advanced, disableOriginCheck }
  return { ...advanced, disableOriginCheck, ipAddress: { ...advanced?.ipAddress, ipAddressHeaders: [clientAddressHeader] } }
}

function readProviderEnvironment(options: AuthRuntimeOptions & Record<string, unknown>, event?: ViteHubContext) {
  const bindings = authCloudflareEnv(event)
  return {
    admins: readAdmins(event),
    members: readMembers(event),
    adminClaim: options.adminClaim === false ? undefined : readAdminClaim(event),
    ...resolveAuthSecrets(options, bindings, isDevelopmentServer()),
    trustedOrigins: bindings?.BETTER_AUTH_TRUSTED_ORIGINS ?? globalThis.process?.env?.BETTER_AUTH_TRUSTED_ORIGINS,
  }
}

type ProviderEnvironment = ReturnType<typeof readProviderEnvironment>

function stripViteHubOptions(
  definition: AuthDefinition,
  options: AuthRuntimeOptions & Record<string, unknown>,
  environment: ProviderEnvironment,
): AuthBetterAuthRuntimeOptions {
  validateDeleteAccount(options)
  const {
    access,
    adminClaim: _adminClaim,
    components,
    console: _console,
    database,
    deleteAccount,
    events,
    firstUserAdmin,
    route: _route,
    secondaryStorage,
    ...rest
  } = applyAuthPreset(options)

  if (isAuthDatabasePlacement(database)) {
    throw authErrorDiagnostics.AUTH_C0061({ message: "Auth `database` must be a Better Auth adapter, such as `authDatabase()`. `true` and `{ name }` do not create storage, so users and sessions would stay in memory." })
  }
  if (isAuthSecondaryStoragePlacement(secondaryStorage)) {
    throw authErrorDiagnostics.AUTH_C0062({ message: "Auth `secondaryStorage` must be a Better Auth adapter. `true` and `{ store }` do not create storage." })
  }
  const memory = database === "memory"
  const storage = {
    ...(database && !memory ? { database } : {}),
    ...(secondaryStorage ? { secondaryStorage } : {}),
  }
  if (authDatabaseName(database) !== undefined) {
    assertAuthDatabaseIdStrategy(rest.advanced?.database?.generateId)
    assertAuthDatabaseNames(rest)
  }
  validateAuthEvents(events)
  validateAuthComponents(components)
  const sessionRefresh = withSessionRefresh(rest, Boolean(storage.database || storage.secondaryStorage))
  if (!storage.database && options.preset === undefined) {
    if (!memory && !isDevelopmentServer()) throw authMemoryDatabaseError()
    storage.database = sharedMemoryDatabase(definition)
  }
  const policy = isPlainObject(access) ? access.policy : undefined
  validateAuthAccessPolicy(policy)
  validateAuthAccessRouteRoles(access)
  if (policy && !storage.database && !storage.secondaryStorage) {
    throw authErrorDiagnostics.AUTH_C0066({ message: "`defineAuth()` access.policy needs a Better Auth `database` or `secondaryStorage` adapter. A session that lives only in a cookie cannot be ended." })
  }
  const declaredPlugins = sessionRefresh.plugins ?? rest.plugins ?? []
  const impersonation = declaredPlugins.some(plugin => plugin.id === "admin")
  const { admins, adminClaim, members } = environment
  assertMembersSessionStore(members, Boolean(storage.database || storage.secondaryStorage))
  const membersGate = members.length ? createMembersGate(members, admins, declaredPlugins) : undefined
  const adminsPlugin = admins.length ? createAdminsPlugin(admins, declaredPlugins) : undefined
  const adminClaimPlugin = adminClaim ? createAdminClaimPlugin(adminClaim, declaredPlugins) : undefined
  const firstAdminPlugin = firstUserAdmin && !admins.length && !adminClaim && !hasAdminUserIds(declaredPlugins) ? createFirstAdminPlugin(declaredPlugins) : undefined
  const lastAdminPlugin = createLastAdminPlugin(declaredPlugins)
  const signUpModePlugin = storage.database && impersonation ? createSignUpModePlugin(admins, declaredPlugins) : undefined
  const accountDeletion = deleteAccount ? createDeleteAccount(deleteAccount, definition === definitionForApp ? getAuthApp() : undefined) : undefined
  const plugins = [
    ...declaredPlugins,
    ...(accountDeletion ? [accountDeletion.plugin] : []),
    ...(impersonation ? [createImpersonationPlugin()] : []),
    ...(adminsPlugin ? [adminsPlugin] : []),
    ...(adminClaimPlugin ? [adminClaimPlugin] : []),
    ...(firstAdminPlugin ? [firstAdminPlugin] : []),
    ...(lastAdminPlugin ? [lastAdminPlugin] : []),
    ...(signUpModePlugin ? [signUpModePlugin] : []),
    ...(policy || membersGate ? [createAccessPolicyPlugin({ policy, members: membersGate })] : []),
  ]
  const databaseHooks = impersonation ? withImpersonationExpiry(rest.databaseHooks) : rest.databaseHooks
  const eventPlugin = events ? createAuthEventsPlugin(events) : undefined
  const rateLimit = withRateLimitDefaults({ rateLimit: rest.rateLimit, secondaryStorage: storage.secondaryStorage }, authDatabaseName(database) !== undefined)
  if (eventPlugin && storage.secondaryStorage && !rest.session?.storeSessionInDatabase) storage.secondaryStorage = eventPlugin.wrapStorage(storage.secondaryStorage)
  const after = rest.hooks?.after ?? createAuthMiddleware(async () => {})
  // SAFETY: `rest` and the retained storage fields are the Better Auth runtime option shape after ViteHub-only fields are removed.
  return {
    ...rest,
    ...storage,
    ...sessionRefresh,
    ...(accountDeletion ? { user: { ...rest.user, deleteUser: accountDeletion.deleteUser } } : {}),
    ...(membersGate ? { socialProviders: withMemberScopes(members, rest.socialProviders) } : {}),
    ...(adminClaimPlugin || firstAdminPlugin || signUpModePlugin ? { verification: { ...rest.verification, storeInDatabase: true } } : {}),
    ...(databaseHooks ? { databaseHooks } : {}),
    plugins: [...plugins, ...(eventPlugin ? [eventPlugin] : []), createRequestLogPlugin()],
    logger: withRequestLogger(rest.logger),
    advanced: withAdvancedDefaults(rest.advanced),
    rateLimit,
    ...(eventPlugin ? {
      hooks: { ...rest.hooks, after: Object.assign(async (...args: Parameters<typeof after>) => {
        eventPlugin.captureOutcome(args[0])
        return after(...args)
      }, after) },
    } : {}),
    basePath: resolveAuthMountPath(normalizeAuthBasePath(typeof options.basePath === "string" ? options.basePath : undefined)),
  } as AuthBetterAuthRuntimeOptions
}

function withSessionRefresh(options: Pick<AuthRuntimeOptions, "plugins" | "session">, hasSessionStore: boolean) {
  const session: AuthSessionOptions | undefined = options.session
  if (!session?.onRefresh) return {}
  if (typeof session.onRefresh !== "function") {
    throw authErrorDiagnostics.AUTH_C0041({ message: "`defineAuth()` session.onRefresh must be a function." })
  }
  if (!hasSessionStore) {
    throw authErrorDiagnostics.AUTH_C0042({ message: "`defineAuth()` session.onRefresh needs a Better Auth `database` or `secondaryStorage` adapter. Better Auth refreshes a stateless cookie cache without a hook." })
  }
  const { onRefresh, ...betterAuthSession } = session
  return {
    plugins: [...options.plugins ?? [], createSessionRefreshPlugin(onRefresh)],
    session: betterAuthSession,
  }
}

function withResolvedSecrets(options: AuthBetterAuthRuntimeOptions, { secret, secrets, secretMissing }: ProviderEnvironment): AuthBetterAuthRuntimeOptions {
  if (secretMissing) throw authErrorDiagnostics.AUTH_SECRET_MISSING()
  return { ...options, ...(secret ? { secret } : {}), ...(secrets ? { secrets } : {}) }
}

export function trustsProxyHeaders(options: unknown): boolean {
  return isPlainObject(options) && isPlainObject(options.advanced) && options.advanced.trustedProxyHeaders === true
}

function readRawProcessEnvironment() {
  const env = globalThis.process?.env
  return [
    env?.VITEHUB_ADMINS,
    env?.VITEHUB_MEMBERS,
    env?.VITEHUB_ADMIN_CLAIM,
    env?.VITEHUB_SECRET,
    env?.BETTER_AUTH_SECRET,
    env?.BETTER_AUTH_SECRETS,
    env?.AUTH_SECRET,
    env?.BETTER_AUTH_TRUSTED_ORIGINS,
  ]
}

/**
 * Canonical key for all request inputs passed to a `defineAuth(fn)` callback that does not read `context.request`.
 * Uses `optionsKey` so primitive/plain values compare by value and bindings/class instances compare by identity.
 */
export function authRequestInputKey(input: {
  env: Record<string, unknown>
  event?: ViteHubContext
  request?: Pick<Request, "headers" | "url">
}): string | undefined {
  const client = input.request && clientRequest(input.request)
  const publicOrigins = configuredPublicOrigins()
  const publicOrigin = client ? configuredAppOrigin(client) : undefined
  const clientUrlOrigin = client ? publicOrigin ?? new URL(client.url).origin : undefined
  const proxiedOrigin = client ? publicOrigin ?? forwardedRequestOrigin(client) : undefined
  return optionsKey([
    input.env,
    authCloudflareEnv(input.event) ?? null,
    clientUrlOrigin ?? null,
    proxiedOrigin ?? null,
    publicOrigin ?? null,
    publicOrigins,
    isDevelopmentServer(),
    readRawProcessEnvironment(),
  ])
}

function hasNonPlainObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !isPlainObject(value)
}

function callbackSnapshotKey(
  snapshot: AuthRuntimeOptions & Record<string, unknown>,
  databaseName: string | undefined,
): string | undefined {
  const {
    access,
    components: _components,
    console: _console,
    database,
    plugins,
    route: _route,
    ...rest
  } = snapshot
  const databaseKey = databaseName !== undefined
    ? databaseName
    : typeof database === "function" ? "fn" : database ?? null
  const policyKey = isPlainObject(access) && isPlainObject(access.policy)
    ? { recheck: access.policy.recheck ?? null }
    : null
  const pluginsKey = Array.isArray(plugins)
    ? plugins.map(plugin => isPlainObject(plugin) && typeof plugin.id === "string"
        ? [plugin.id, typeof plugin.version === "string" ? plugin.version : null]
        : plugin)
    : plugins ?? null
  return optionsKey([rest, databaseKey, policyKey, pluginsKey], { ignoreFunctions: true })
}

/**
 * Resolves one coherent option snapshot before projecting it for Better Auth or host callers. The options come from one
 * place: the static Definition object, or the object that the Definition callback returns.
 */
export function resolveAuthOptions(
  definition: AuthDefinition,
  input: {
    env?: (event?: ViteHubContext) => Record<string, unknown>
    event?: ViteHubContext
    request?: Pick<Request, "headers" | "url">
    resolvedEnv?: Record<string, unknown>
  } = {},
) {
  const { request } = input
  const callback = typeof definition.options === "function"
  const usesContext = !request || callback
  const env = usesContext ? input.resolvedEnv ?? input.env?.(input.event) ?? {} : {}
  const client = request && clientRequest(request)
  const publicOrigins = configuredPublicOrigins()
  const publicOrigin = client ? configuredAppOrigin(client) : undefined
  const clientUrlOrigin = client ? publicOrigin ?? new URL(client.url).origin : undefined
  const proxiedOrigin = client ? publicOrigin ?? forwardedRequestOrigin(client) : undefined
  let accessedRequest = false
  const resolveAt = (origin: string | undefined) => {
    let readRequest = false
    const context: AuthRuntimeContext = {
      env,
      requestOrigin: usesContext && origin ? origin : "http://localhost",
    }
    if (request) {
      Object.defineProperty(context, "request", {
        configurable: true,
        enumerable: true,
        get() {
          readRequest = true
          return request
        },
      })
    }
    // SAFETY: The callback returns AuthRuntimeOptions and the static branch is typed as AuthRuntimeOptions by AuthDefinition.
    const declared = (callback
      // SAFETY: `callback` is true only when definition.options is the AuthDefinitionResolver branch.
      ? (definition.options as AuthDefinitionResolver)(context)
      : definition.options) as AuthRuntimeOptions & Record<string, unknown>
    if (readRequest) accessedRequest = true
    return { declared, trusted: trustsProxyHeaders(declared) }
  }
  let resolved = resolveAt(clientUrlOrigin)
  if (request && callback && resolved.trusted && proxiedOrigin !== clientUrlOrigin) {
    const forwarded = resolveAt(proxiedOrigin)
    resolved = forwarded.trusted ? forwarded : {
      trusted: false,
      declared: { ...resolved.declared, advanced: { ...resolved.declared.advanced, trustedProxyHeaders: false } },
    }
  }
  const { declared, trusted } = resolved
  const effectiveOrigin = trusted && proxiedOrigin ? proxiedOrigin : clientUrlOrigin
  let requestRuntimeOptions = (callback ? declared : {}) as AuthRuntimeOptions & Record<string, unknown>
  if (client) {
    const requestOrigin = trusted && proxiedOrigin ? proxiedOrigin : client.url
    const baseURL = requestRuntimeOptions.baseURL || publicOrigin || resolvePublicUrl({ request: { url: requestOrigin } })
    if (!baseURL) {
      throw authErrorDiagnostics.AUTH_R0022({ message: `[vitehub] The request host ${new URL(requestOrigin).host} is not an origin of vitehub({ publicUrl }), so Auth has no base URL.` })
    }
    // SAFETY: Origin defaults preserve the runtime options shape and add only supported Better Auth fields.
    requestRuntimeOptions = {
      ...(!Object.hasOwn(declared, "trustedOrigins") ? { trustedOrigins: [baseURL] } : {}),
      ...requestRuntimeOptions,
      baseURL,
    } as AuthRuntimeOptions & Record<string, unknown>
  }
  let snapshot: AuthRuntimeOptions & Record<string, unknown> | undefined
  const resolveSnapshot = () => snapshot ??= callback ? requestRuntimeOptions : { ...declared, ...requestRuntimeOptions }
  let environment: ProviderEnvironment | undefined
  const resolveEnvironment = () => environment ??= readProviderEnvironment(resolveSnapshot(), input.event)
  return {
    accessedRequest,
    get canCacheByInput() {
      if (!callback || accessedRequest) return false
      const current = resolveSnapshot()
      return !hasNonPlainObject(current.database) && !hasNonPlainObject(current.secondaryStorage)
    },
    get options() { return resolveSnapshot() },
    get providerOptions() {
      const options = resolveSnapshot()
      const environment = resolveEnvironment()
      ensureWebContainerRequestState()
      return withResolvedSecrets(withWebContainerCookies(withPasswordHasher(stripViteHubOptions(definition, options, environment))), environment)
    },
    get providerKey() {
      const snapshot = resolveSnapshot()
      const database = authDatabaseName(snapshot.database)
      if (callback && !accessedRequest) {
        const inputs = optionsKey([
          env,
          authCloudflareEnv(input.event) ?? null,
          effectiveOrigin ?? null,
          publicOrigin ?? null,
          publicOrigins,
          isDevelopmentServer(),
          resolveEnvironment(),
        ])
        if (inputs === undefined) return undefined
        const output = callbackSnapshotKey(snapshot, database)
        return output === undefined ? undefined : `cb:${inputs}|${output}`
      }
      const keyed = database === undefined ? snapshot : { ...snapshot, database: undefined }
      return optionsKey([keyed, database ?? null, resolveEnvironment()])
    },
    requestRuntimeOptions,
  }
}
