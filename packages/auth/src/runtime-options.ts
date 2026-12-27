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
import { envRecordKey, isPlainData, optionsKey } from "./options-key.ts"
import { authCloudflareEnv } from "./request.ts"
import { validateAuthAccessPolicy, validateAuthAccessRouteRoles, validateAuthComponents } from "./definition.ts"
import { createAccessPolicyPlugin, guardApiKeySessions } from "./access-policy.ts"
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
    signUpMode,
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
  const signUpModePlugin = storage.database && impersonation && signUpMode !== "open" ? createSignUpModePlugin(admins, declaredPlugins) : undefined
  const accountDeletion = deleteAccount ? createDeleteAccount(deleteAccount, definition === definitionForApp ? getAuthApp() : undefined) : undefined
  const accessPolicyPlugin = policy || membersGate ? createAccessPolicyPlugin({ policy, members: membersGate }) : undefined
  const plugins = guardApiKeySessions([
    ...declaredPlugins,
    ...(accountDeletion ? [accountDeletion.plugin] : []),
    ...(impersonation ? [createImpersonationPlugin()] : []),
    ...(adminsPlugin ? [adminsPlugin] : []),
    ...(adminClaimPlugin ? [adminClaimPlugin] : []),
    ...(firstAdminPlugin ? [firstAdminPlugin] : []),
    ...(lastAdminPlugin ? [lastAdminPlugin] : []),
    ...(signUpModePlugin ? [signUpModePlugin] : []),
    ...(accessPolicyPlugin ? [accessPolicyPlugin] : []),
  ], accessPolicyPlugin)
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

function encodeOptionalString(value: string | undefined): string {
  return value === undefined ? "u" : `s:${value.length}:${value}`
}

function hasForwardedHeaders(request: Pick<Request, "headers">): boolean {
  return Boolean(request.headers.get("x-forwarded-host") || request.headers.get("x-forwarded-proto"))
}

function readRawEnvString(
  name: string,
  bindings: Record<string, unknown> | undefined,
  processEnv: Record<string, unknown> | undefined,
): string | undefined {
  const value = bindings && Object.prototype.propertyIsEnumerable.call(bindings, name)
    ? Reflect.get(bindings, name)
    : (processEnv && Object.prototype.propertyIsEnumerable.call(processEnv, name) ? Reflect.get(processEnv, name) : undefined)
  return typeof value === "string" ? value.trim() || undefined : undefined
}

function readRawEnvSecret(
  name: "BETTER_AUTH_SECRET" | "BETTER_AUTH_SECRETS" | "AUTH_SECRET",
  bindings: Record<string, unknown> | undefined,
  processEnv: Record<string, unknown> | undefined,
): string | undefined {
  const binding = bindings?.[name]
  if (typeof binding === "string" && binding) return binding
  const value = processEnv?.[name]
  return typeof value === "string" && value ? value : undefined
}

function readRawViteHubSecret(
  bindings: Record<string, unknown> | undefined,
  processEnv: Record<string, unknown> | undefined,
): string | undefined {
  const value = bindings && Object.prototype.propertyIsEnumerable.call(bindings, "VITEHUB_SECRET")
    ? bindings.VITEHUB_SECRET
    : (processEnv && Object.prototype.propertyIsEnumerable.call(processEnv, "VITEHUB_SECRET") ? processEnv.VITEHUB_SECRET : undefined)
  return typeof value === "string" && value ? value : undefined
}

interface StaticDeclaredKeyInfo {
  readonly cacheable: boolean
  readonly baseKeyId: number | undefined
  readonly hasExplicitSecret: boolean
  readonly hasExplicitSecrets: boolean
  readonly hasOwnSecretOrSecrets: boolean
  readonly adminClaimDisabled: boolean
}

const staticDeclaredKeyCache = new WeakMap<object, StaticDeclaredKeyInfo>()
const staticBaseKeyIds = new Map<string, number>()
let nextStaticBaseKeyId = 0

function internStaticBaseKey(baseKey: string | undefined): number | undefined {
  if (baseKey === undefined) return undefined
  let id = staticBaseKeyIds.get(baseKey)
  if (id === undefined) staticBaseKeyIds.set(baseKey, id = nextStaticBaseKeyId++)
  return id
}

function getStaticDeclaredKeyInfo(declared: AuthRuntimeOptions & Record<string, unknown>): StaticDeclaredKeyInfo {
  let info = staticDeclaredKeyCache.get(declared)
  if (info) return info

  let cacheable = isPlainData(declared) && Object.getOwnPropertySymbols(declared).length === 0
  if (cacheable) {
    const names = Object.getOwnPropertyNames(declared)
    for (let index = 0; index < names.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(declared, names[index]!)
      if (!descriptor || !("value" in descriptor)) {
        cacheable = false
        break
      }
    }
  }

  if (!cacheable) {
    info = {
      cacheable: false,
      baseKeyId: undefined,
      hasExplicitSecret: false,
      hasExplicitSecrets: false,
      hasOwnSecretOrSecrets: false,
      adminClaimDisabled: false,
    }
  }
  else {
    const database = authDatabaseName(declared.database)
    const keyed = database === undefined ? declared : { ...declared, database: undefined }
    info = {
      cacheable: true,
      baseKeyId: internStaticBaseKey(optionsKey([keyed, database ?? null])),
      hasExplicitSecret: Boolean(declared.secret),
      hasExplicitSecrets: Boolean(declared.secrets),
      hasOwnSecretOrSecrets: Object.hasOwn(declared, "secret") || Object.hasOwn(declared, "secrets"),
      adminClaimDisabled: declared.adminClaim === false,
    }
  }

  staticDeclaredKeyCache.set(declared, info)
  return info
}

function staticProviderKey(
  info: StaticDeclaredKeyInfo,
  requestRuntimeOptions: AuthRuntimeOptions & Record<string, unknown>,
  event: ViteHubContext | undefined,
): string | undefined {
  if (info.baseKeyId === undefined) return undefined
  const bindings = authCloudflareEnv(event)
  const processEnv = globalThis.process?.env
  const dev = isDevelopmentServer()
  const admins = readRawEnvString("VITEHUB_ADMINS", bindings, processEnv)
  const members = readRawEnvString("VITEHUB_MEMBERS", bindings, processEnv)
  const adminClaim = info.adminClaimDisabled ? undefined : readRawEnvString("VITEHUB_ADMIN_CLAIM", bindings, processEnv)
  const envSecrets = info.hasExplicitSecrets ? undefined : readRawEnvSecret("BETTER_AUTH_SECRETS", bindings, processEnv)
  const envLegacySecret = info.hasExplicitSecret
    ? undefined
    : (readRawEnvSecret("BETTER_AUTH_SECRET", bindings, processEnv) || readRawEnvSecret("AUTH_SECRET", bindings, processEnv))
  const rootSecret = (!info.hasExplicitSecret && !info.hasExplicitSecrets && !envSecrets && !envLegacySecret && !(dev && info.hasOwnSecretOrSecrets))
    ? readRawViteHubSecret(bindings, processEnv)
    : undefined
  const trustedOriginsRaw = bindings?.BETTER_AUTH_TRUSTED_ORIGINS ?? processEnv?.BETTER_AUTH_TRUSTED_ORIGINS
  let trustedOriginsKey: string
  if (trustedOriginsRaw === undefined) trustedOriginsKey = "u"
  else if (typeof trustedOriginsRaw === "string") trustedOriginsKey = `s:${trustedOriginsRaw.length}:${trustedOriginsRaw}`
  else {
    const keyed = optionsKey(trustedOriginsRaw)
    if (keyed === undefined) return undefined
    trustedOriginsKey = `o:${keyed}`
  }

  const baseURL = typeof requestRuntimeOptions.baseURL === "string" ? requestRuntimeOptions.baseURL : undefined
  const hasRuntimeTrustedOrigins = requestRuntimeOptions.trustedOrigins ? "1" : "0"
  return `static:${info.baseKeyId}|${encodeOptionalString(baseURL)}|${hasRuntimeTrustedOrigins}|${dev ? "1" : "0"}|${encodeOptionalString(admins)}|${encodeOptionalString(members)}|${encodeOptionalString(adminClaim)}|${encodeOptionalString(envSecrets)}|${encodeOptionalString(envLegacySecret)}|${encodeOptionalString(rootSecret)}|${trustedOriginsKey}`
}

/**
 * Canonical key for all request inputs passed to a `defineAuth(fn)` callback that opts into input caching.
 * Compares primitive/plain values by value and bindings/class instances by identity, while normalizing
 * per-request env wrapper objects (such as Cloudflare Worker env wrappers) by their enumerable entries.
 */
export function authRequestInputKey(input: {
  env: Record<string, unknown>
  event?: ViteHubContext
  request: Pick<Request, "headers" | "url">
  trusted?: boolean
}): string | undefined {
  const client = clientRequest(input.request)
  const publicOrigins = configuredPublicOrigins()
  const publicOrigin = configuredAppOrigin(client)
  const clientUrlOrigin = publicOrigin ?? new URL(client.url).origin
  const proxiedOrigin = publicOrigin ?? (hasForwardedHeaders(client) ? forwardedRequestOrigin(client) : clientUrlOrigin)
  if (input.trusted === undefined && proxiedOrigin !== clientUrlOrigin) return undefined

  const envKey = envRecordKey(input.env)
  if (envKey === undefined) return undefined
  const cfEnv = authCloudflareEnv(input.event)
  const cfEnvKey = cfEnv === input.env ? "=" : envRecordKey(cfEnv)
  if (cfEnvKey === undefined) return undefined

  const effectiveOrigin = input.trusted ? proxiedOrigin : clientUrlOrigin
  const processEnv = globalThis.process?.env
  let publicOriginsKey = `${publicOrigins.length}`
  for (let index = 0; index < publicOrigins.length; index++) {
    const origin = publicOrigins[index]!
    publicOriginsKey += `|${origin.length}:${origin}`
  }
  return `input:${envKey.length}:${envKey}|${cfEnvKey.length}:${cfEnvKey}|${clientUrlOrigin.length}:${clientUrlOrigin}|${effectiveOrigin.length}:${effectiveOrigin}|${encodeOptionalString(publicOrigin)}|${publicOriginsKey}|${isDevelopmentServer() ? "1" : "0"}|${encodeOptionalString(processEnv?.VITEHUB_ADMINS)}|${encodeOptionalString(processEnv?.VITEHUB_MEMBERS)}|${encodeOptionalString(processEnv?.VITEHUB_ADMIN_CLAIM)}|${encodeOptionalString(processEnv?.VITEHUB_SECRET)}|${encodeOptionalString(processEnv?.BETTER_AUTH_SECRET)}|${encodeOptionalString(processEnv?.BETTER_AUTH_SECRETS)}|${encodeOptionalString(processEnv?.AUTH_SECRET)}|${encodeOptionalString(processEnv?.BETTER_AUTH_TRUSTED_ORIGINS)}`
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
  } = {},
) {
  const { request } = input
  const callback = typeof definition.options === "function"
  const usesContext = !request || callback
  const env = usesContext ? input.env?.(input.event) ?? {} : {}
  const client = request && clientRequest(request)
  const publicOrigin = configuredAppOrigin(client)

  let declared: AuthRuntimeOptions & Record<string, unknown>
  let trusted: boolean
  let directTrusted = false
  let proxiedOrigin: string | undefined

  if (callback) {
    const clientUrlOrigin = client ? publicOrigin ?? new URL(client.url).origin : undefined
    proxiedOrigin = client
      ? publicOrigin ?? (hasForwardedHeaders(client) ? forwardedRequestOrigin(client) : clientUrlOrigin)
      : undefined
    const resolveAt = (origin: string | undefined) => {
      const context: AuthRuntimeContext = {
        env,
        ...(request && !definition.cacheByInput ? { request } : {}),
        requestOrigin: usesContext && origin ? origin : "http://localhost",
      }
      // SAFETY: `callback` is true only when definition.options is the AuthDefinitionResolver branch.
      const value = (definition.options as AuthDefinitionResolver)(context) as AuthRuntimeOptions & Record<string, unknown>
      return { declared: value, trusted: trustsProxyHeaders(value) }
    }
    const direct = resolveAt(clientUrlOrigin ?? publicOrigin)
    directTrusted = direct.trusted
    let resolved = direct
    if (request && resolved.trusted && proxiedOrigin !== clientUrlOrigin) {
      const forwarded = resolveAt(proxiedOrigin)
      resolved = forwarded.trusted ? forwarded : {
        trusted: false,
        declared: { ...resolved.declared, advanced: { ...resolved.declared.advanced, trustedProxyHeaders: false } },
      }
    }
    declared = resolved.declared
    trusted = resolved.trusted
  }
  else {
    // SAFETY: The static branch is typed as AuthRuntimeOptions by AuthDefinition.
    declared = definition.options as AuthRuntimeOptions & Record<string, unknown>
    trusted = trustsProxyHeaders(declared)
    if (client && trusted) {
      proxiedOrigin = publicOrigin ?? (hasForwardedHeaders(client) ? forwardedRequestOrigin(client) : undefined)
    }
  }

  let requestRuntimeOptions = (callback ? declared : {}) as AuthRuntimeOptions & Record<string, unknown>
  if (client) {
    const requestOrigin = trusted && proxiedOrigin ? proxiedOrigin : client.url
    const baseURL = requestRuntimeOptions.baseURL || publicOrigin || resolvePublicUrl({ request: { url: requestOrigin } })
    if (!baseURL) {
      throw authErrorDiagnostics.AUTH_R0022({ message: `[vitehub] The request host ${new URL(requestOrigin).host} is not an origin of vitehub({ publicUrl }), so Auth has no base URL.` })
    }
    if (callback) {
      // SAFETY: Origin defaults preserve the runtime options shape and add only supported Better Auth fields.
      requestRuntimeOptions = {
        ...(!Object.hasOwn(declared, "trustedOrigins") ? { trustedOrigins: [baseURL] } : {}),
        ...requestRuntimeOptions,
        baseURL,
      } as AuthRuntimeOptions & Record<string, unknown>
    }
    else {
      // SAFETY: Static request runtime options add only supported Better Auth origin fields.
      requestRuntimeOptions = (Object.hasOwn(declared, "trustedOrigins")
        ? { baseURL }
        : { trustedOrigins: [baseURL], baseURL }) as AuthRuntimeOptions & Record<string, unknown>
    }
  }
  else if (publicOrigin && !declared.baseURL) requestRuntimeOptions = { ...requestRuntimeOptions, baseURL: publicOrigin }
  let snapshot: AuthRuntimeOptions & Record<string, unknown> | undefined
  const resolveSnapshot = () => snapshot ??= callback ? requestRuntimeOptions : { ...declared, ...requestRuntimeOptions }
  let environment: ProviderEnvironment | undefined
  const resolveEnvironment = () => environment ??= readProviderEnvironment(resolveSnapshot(), input.event)
  return {
    get options() { return resolveSnapshot() },
    get providerOptions() {
      return providerOptionsFromSnapshot(definition, resolveSnapshot(), input.event, resolveEnvironment())
    },
    get providerKey() {
      if (callback && definition.cacheByInput && request) {
        if (directTrusted && !trusted) return undefined
        return authRequestInputKey({ env, event: input.event, request, trusted })
      }
      if (!callback) {
        const info = getStaticDeclaredKeyInfo(declared)
        if (info.cacheable) return staticProviderKey(info, requestRuntimeOptions, input.event)
      }
      const snapshot = resolveSnapshot()
      const database = authDatabaseName(snapshot.database)
      const keyed = database === undefined ? snapshot : { ...snapshot, database: undefined }
      return optionsKey([keyed, database ?? null, resolveEnvironment()])
    },
    requestRuntimeOptions,
  }
}

export function providerOptionsFromSnapshot(
  definition: AuthDefinition,
  options: AuthRuntimeOptions & Record<string, unknown>,
  event?: ViteHubContext,
  environment = readProviderEnvironment(options, event),
) {
  ensureWebContainerRequestState()
  return withResolvedSecrets(withWebContainerCookies(withPasswordHasher(stripViteHubOptions(definition, options, environment))), environment)
}
