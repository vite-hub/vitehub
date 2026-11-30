import { parseDuration } from "@vite-hub/runtime"
import { assertAuthPages } from "./access-pages.ts"
import { isAuthRole } from "./roles.ts"
import { accessRouteSyntaxError } from "./application-path.ts"
import { validateAuthEvents } from "./events-config.ts"
import { normalizeAuthBasePath } from "./shared.ts"

import type { Duration } from "@vite-hub/runtime"
import type {
  AuthAccessConfiguration,
  AuthAccessPolicy,
  AuthBetterAuthOptions,
  AuthDefinition,
  AuthDefinitionResolver,
  AuthDefinitionOptions,
  AuthResolvedDefinitionOptions,
  AuthSignInConfiguration,
  AuthViteHubOptions,
} from "./types.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { applyAuthPreset } from "./preset-options.ts"
import { authDatabaseName } from "./database-options.ts"
import { validateDeleteAccount } from "./delete-account.ts"
import { isRecord as isPlainObject } from "@vite-hub/internal/object"

const authRuntimeOptionNames = new Set(["baseURL", "secret", "secrets"])
const accessRouteKeys = new Set(["authorize", "method", "role", "route"])

function validateAuthDatabase(value: unknown): void {
  // `authDatabase()` resolves the Database of each request, so a static Definition can hold it.
  if (typeof value === "undefined" || value === "memory" || authDatabaseName(value) !== undefined) return
  throw authErrorDiagnostics.AUTH_C0021({ message: "`defineAuth()` database must be `authDatabase()` from `vite-hub/auth/database` or `\"memory\"`. `true` and `{ name }` do not create storage. Return another Better Auth adapter from the Definition callback." })
}

/** `runtime` was a second way to resolve options. Its shallow merge replaced whole objects such as `advanced`. */
export function assertNoRuntimeOption(options: object): void {
  if (!Object.hasOwn(options, "runtime")) return
  throw authErrorDiagnostics.AUTH_C0039({ message: "`defineAuth()` no longer takes `runtime`. Pass one callback that returns all options, so no option replaces another." })
}

function validateAuthSecondaryStorage(value: unknown): void {
  if (typeof value === "undefined") return
  throw authErrorDiagnostics.AUTH_C0024({ message: "`defineAuth()` secondaryStorage takes only a Better Auth adapter, from the Definition callback. `true` and `{ store }` do not create storage." })
}

function validateStringValue(value: unknown, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw authErrorDiagnostics.AUTH_C0026({ message: `\`defineAuth()\` ${label} must be a non-empty string.` })
  }
}

function validateRouteValue(value: unknown, label: string): void {
  validateStringValue(value, label)
  if (typeof value !== "string") return
  if (!value.startsWith("/")) {
    throw authErrorDiagnostics.AUTH_C0027({ message: `\`defineAuth()\` ${label} must start with \`/\`.` })
  }
  const syntaxError = accessRouteSyntaxError(value, label)
  if (syntaxError) throw authErrorDiagnostics.AUTH_C0068({ message: syntaxError })
}

function validateAuthSignIn(value: string | AuthSignInConfiguration | undefined): void {
  if (typeof value === "string") {
    if (!isAppPath(value)) throw authErrorDiagnostics.AUTH_C0028({ message: "`defineAuth()` access.signIn must be a path that starts with one `/`, or an object." })
    return
  }
  if (typeof value === "undefined") return
  if (!isPlainObject(value)) {
    throw authErrorDiagnostics.AUTH_C0028({ message: "`defineAuth()` access.signIn must be a path or an object." })
  }

  validateStringValue(value.provider, "access.signIn.provider")
  if ("callbackURL" in value) throw authErrorDiagnostics.AUTH_SIGN_IN_CALLBACK_URL_MOVED()
  if (typeof value.errorCallbackURL !== "undefined") validateStringValue(value.errorCallbackURL, "access.signIn.errorCallbackURL")
  if (typeof value.requestSignUp !== "undefined" && typeof value.requestSignUp !== "boolean") {
    throw authErrorDiagnostics.AUTH_C0029({ message: "`defineAuth()` access.signIn.requestSignUp must be a boolean." })
  }
  if (typeof value.scopes !== "undefined" && (!Array.isArray(value.scopes) || value.scopes.some(scope => typeof scope !== "string"))) {
    throw authErrorDiagnostics.AUTH_C0030({ message: "`defineAuth()` access.signIn.scopes must be an array of strings." })
  }
}

function validateAuthAccessRoute(value: unknown, label: string): void {
  if (typeof value === "string") {
    validateRouteValue(value, label)
    return
  }

  if (!isPlainObject(value)) {
    throw authErrorDiagnostics.AUTH_C0031({ message: `\`defineAuth()\` ${label} must be a route string or route object.` })
  }

  const unknownKey = Object.keys(value).find(key => !accessRouteKeys.has(key))
  if (unknownKey) {
    throw authErrorDiagnostics.AUTH_C0032({ message: `\`defineAuth()\` ${label} does not support the "${unknownKey}" option.` })
  }

  validateRouteValue(value.route, `${label}.route`)
  if (typeof value.authorize !== "undefined" && typeof value.authorize !== "function") {
    throw authErrorDiagnostics.AUTH_C0033({ message: `\`defineAuth()\` ${label}.authorize must be a function.` })
  }
  if (typeof value.method !== "undefined") validateStringValue(value.method, `${label}.method`)
  validateAuthAccessRole(value.role, label)
}

function validateAuthAccessRole(value: unknown, label: string): void {
  if (typeof value !== "undefined" && !isAuthRole(value)) {
    throw authErrorDiagnostics.AUTH_ACCESS_ROLE_INVALID({ message: `\`defineAuth()\` ${label}.role must be a role name or a non-empty list of role names, such as \`role: ["team", "admin"]\`.` })
  }
}

/** Also checked when a Definition callback returns the options, so a route never runs with a role it cannot match. */
export function validateAuthAccessRouteRoles(access: unknown): void {
  const routes = isPlainObject(access) ? access.routes : undefined
  if (!Array.isArray(routes)) return
  routes.forEach((route, index) => {
    if (isPlainObject(route)) validateAuthAccessRole(route.role, `access.routes[${index}]`)
  })
}

function validateAuthAccess(value: AuthAccessConfiguration | undefined): void {
  if (typeof value === "undefined") return
  if (!isPlainObject(value)) {
    throw authErrorDiagnostics.AUTH_C0034({ message: "`defineAuth()` access must be an object." })
  }

  const access = value as AuthAccessConfiguration
  if (typeof access.routes !== "undefined") {
    if (!Array.isArray(access.routes)) {
      throw authErrorDiagnostics.AUTH_C0035({ message: "`defineAuth()` access.routes must be an array." })
    }
    access.routes.forEach((route, index) => validateAuthAccessRoute(route, `access.routes[${index}]`))
  }
  validateAuthAccessPublic(access.public)
  validateAuthAccessPolicy(access.policy)
  validateAuthSignIn(access.signIn)
  if (typeof access.afterSignIn !== "undefined" && !isAppPath(access.afterSignIn)) throw authErrorDiagnostics.AUTH_AFTER_SIGN_IN_INVALID()
  if (typeof access.pages !== "undefined") assertAuthPages(access.pages)
}

export function validateAuthComponents(value: unknown): void {
  if (typeof value === "undefined") return
  if (!isPlainObject(value) || Object.keys(value).some(key => key !== "prefix")) throw authErrorDiagnostics.AUTH_COMPONENTS_INVALID()
  const prefix = value.prefix
  if (typeof prefix !== "undefined" && (typeof prefix !== "string" || !prefix.trim() || prefix !== prefix.trim())) throw authErrorDiagnostics.AUTH_COMPONENTS_INVALID()
}

/** A path of the app: one `/`, then no `/` or `\`, so it cannot name another site. */
function isAppPath(value: unknown): value is string {
  return typeof value === "string" && /^\/(?![/\\])/.test(value)
}

function validateAuthAccessPublic(value: unknown): void {
  if (typeof value === "undefined") return
  // `Array.from` reads empty slots as `undefined`, which fails like any other value that is not a route.
  if (!Array.isArray(value) || Array.from(value).some(route => typeof route !== "string" || !route.startsWith("/"))) {
    throw authErrorDiagnostics.AUTH_C0064({ message: "`defineAuth()` access.public must be an array of routes that start with `/`." })
  }
}

/** Also checked when a Definition callback returns the options. */
export function validateAuthAccessPolicy(value: unknown): asserts value is AuthAccessPolicy | undefined {
  if (typeof value === "undefined") return
  if (!isPlainObject(value) || typeof value.allow !== "function") {
    throw authErrorDiagnostics.AUTH_C0065({ message: "`defineAuth()` access.policy must be an object with an `allow` function and an optional `recheck` duration such as \"5m\"." })
  }
  // SAFETY: parseDuration() checks the value at runtime and names `recheck` in its error.
  if (value.recheck !== undefined) parseDuration(value.recheck as Duration, "recheck")
}

export function defineAuth<const TOptions extends AuthResolvedDefinitionOptions>(
  options: AuthDefinitionResolver<TOptions>,
): AuthDefinition<AuthDefinitionResolver<TOptions>>

// `runtime` in the constraint makes a Definition that still sets it report `runtime` itself. Without it, TypeScript
// reports that the object is not a resolver function.
export function defineAuth<const TOptions extends AuthBetterAuthOptions & Pick<AuthViteHubOptions, "database" | "runtime">>(
  options: AuthDefinitionOptions<TOptions>,
): AuthDefinition<AuthDefinitionOptions<TOptions>>

export function defineAuth(
  options: AuthDefinitionOptions | AuthDefinitionResolver,
): AuthDefinition {
  return defineAuthOptions(options)
}

function defineAuthOptions(
  options: AuthDefinitionOptions | AuthDefinitionResolver,
): AuthDefinition {
  if (typeof options === "function") {
    return { options }
  }

  if (!isPlainObject(options)) {
    throw authErrorDiagnostics.AUTH_C0036({ message: "`defineAuth()` expects an object or a callback." })
  }

  const viteHubOptions = options as {
    access?: unknown
    basePath?: unknown
    components?: unknown
    database?: unknown
    route?: unknown
    secondaryStorage?: unknown
  }
  const runtimeOption = Object.keys(options).find(key => authRuntimeOptionNames.has(key))
  if (runtimeOption) {
    throw authErrorDiagnostics.AUTH_C0037({ message: `\`defineAuth()\` ${runtimeOption} is resolved at runtime and cannot be defined in the Auth Definition.` })
  }

  if (typeof viteHubOptions.route !== "undefined" && viteHubOptions.route !== false) {
    throw authErrorDiagnostics.AUTH_C0038({ message: "`defineAuth()` route can only be `false` when provided." })
  }

  assertNoRuntimeOption(options)

  if (typeof viteHubOptions.basePath !== "undefined") {
    if (typeof viteHubOptions.basePath !== "string") {
      throw authErrorDiagnostics.AUTH_C0040({ message: "`defineAuth()` basePath must be a string." })
    }
    normalizeAuthBasePath(viteHubOptions.basePath)
  }

  const session = (options as { session?: unknown }).session
  if (isPlainObject(session) && typeof session.onRefresh !== "undefined" && typeof session.onRefresh !== "function") {
    throw authErrorDiagnostics.AUTH_C0041({ message: "`defineAuth()` session.onRefresh must be a function." })
  }

  validateAuthEvents(options.events)
  validateDeleteAccount(options)
  validateAuthDatabase(viteHubOptions.database)
  validateAuthSecondaryStorage(viteHubOptions.secondaryStorage)
  validateAuthAccess(viteHubOptions.access as AuthAccessConfiguration | undefined)
  validateAuthComponents(viteHubOptions.components)
  // A callback resolves its options later, so ViteHub checks the preset again for each resolution.
  applyAuthPreset(options)

  return { options }
}
