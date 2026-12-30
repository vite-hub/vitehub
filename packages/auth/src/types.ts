import type { AccessAuthorizationContext, AccessAuthorize, AccessAuthorizeResult, AnonymousAccessAuthorizationContext, AnonymousAccessAuthorize, Duration } from "@vite-hub/runtime"
import type { ViteHubContext } from "@vite-hub/runtime/internal/h3"
import type { Auth, BetterAuthOptions, DBAdapter, Session, User } from "better-auth"
import type { AuthEventsConfiguration } from "./events.ts"
import type { AuthPages } from "./nuxt-types.ts"
import type { AuthRole } from "./roles.ts"
import type { AuthConsoleOptions } from "./console-types.ts";
import type { AuthPreset } from "./presets.ts"
import type { AuthSchemaOptions } from "./table-specs.ts"
declare global {
  namespace ViteHub {
    interface AuthRuntimeEnv extends Record<string, unknown> {}
    interface AuthRegistry {}
  }
}

export type AuthRuntimeOption = "baseURL" | "secret" | "secrets"
export type AuthReservedOption =
  | AuthRuntimeOption
  | "events"
  | "console"
  | "access"
  | "adminClaim"
  | "basePath"
  | "components"
  | "database"
  | "deleteAccount"
  | "firstUserAdmin"
  | "signUpMode"
  | "preset"
  | "route"
  | "runtime"
  | "secondaryStorage";
export type AuthBetterAuthOptions = Omit<BetterAuthOptions, AuthReservedOption | "session"> & {
  session?: AuthSessionOptions
}

/**
 * Better Auth `user.deleteUser` options without `enabled`. `beforeDelete` runs first: delete the app's own rows of the
 * user there, or throw an `APIError` to keep the account.
 */
export type AuthDeleteAccountOptions = Omit<NonNullable<NonNullable<BetterAuthOptions["user"]>["deleteUser"]>, "enabled"> & {
  /** Database-backed `apiKey()` configuration IDs that reference users, never organizations. Use `"default"` for the unnamed configuration. */
  userApiKeyConfigIds?: readonly string[]
}

/** Session fields to write when a refresh extends the session. */
export type AuthSessionRefreshFields = Partial<Session> & Record<string, unknown>

export interface AuthSessionRefreshContext {
  /** The stored session before the refresh. */
  session: Session & Record<string, unknown>
  /** The user of the session, as stored before the refresh. */
  user: User & Record<string, unknown>
  /** Extend the session. Pass fields to also write them to the session. */
  refresh: (fields?: AuthSessionRefreshFields) => void
  /** End the session. It wins over `refresh()`. */
  clear: () => void
}

/** Runs when Better Auth refreshes a stored session. Call neither `refresh()` nor `clear()` to keep the current expiry. */
export type AuthSessionRefresh = (context: AuthSessionRefreshContext) => void | Promise<void>

export type AuthSessionOptions = NonNullable<BetterAuthOptions["session"]> & {
  /** Runs when a stored session passes `updateAge`. Needs a Better Auth `database` or `secondaryStorage` adapter. */
  onRefresh?: AuthSessionRefresh
}

export interface AuthRuntimeEnv extends ViteHub.AuthRuntimeEnv {}

export interface AuthRuntimeContext<TEnv extends Record<string, unknown> = AuthRuntimeEnv> {
  env: TEnv
  /**
   * The request that Auth serves. A request that the server sends to itself during server rendering has the URL
   * `http://localhost/...`, so read the origin from `requestOrigin`.
   */
  request?: Pick<Request, "headers" | "url">
  /** The origin of the request that the client sent, or `http://localhost` outside a request. */
  requestOrigin: string
}

export type AuthRuntimeOptions = Partial<Omit<BetterAuthOptions, "basePath" | "database">> & {
  /** A Better Auth adapter, or `"memory"` to keep users and sessions in the memory of one server process. */
  database?: BetterAuthOptions["database"] | "memory"
  deleteAccount?: true | AuthDeleteAccountOptions
  events?: AuthEventsConfiguration | false
}

/** A provider sign-in that the Auth route starts at `GET <basePath>/sign-in`. */
export interface AuthSignInConfiguration {
  /** Where Better Auth sends the visitor when the provider sign-in fails. */
  errorCallbackURL?: string
  provider: string
  requestSignUp?: boolean
  scopes?: string[]
}

export interface AuthAccessRouteConfiguration {
  authorize?: AuthAccessAuthorize
  method?: string
  /** The role, or one of the roles, that `user.role` must have. A signed-in user without it gets `403`. `authorize` runs after it. */
  role?: AuthRole
  route: string
}

export type AuthAccessRoute = string | AuthAccessRouteConfiguration

export type AuthAccessAuthorizationContext<TEvent = ViteHubContext> = AccessAuthorizationContext<TEvent, false>
export type AuthAccessAuthorizeResult = AccessAuthorizeResult
export type AuthAccessAuthorize<TEvent = ViteHubContext> = AccessAuthorize<TEvent, false>

type RegisteredSession<TRegistry> = RegisteredAuth<TRegistry>["$Infer"]["Session"]
type GuardSession<TSession> = TSession extends object
  ? Pick<TSession, Extract<keyof TSession, keyof Session>> & Partial<Omit<TSession, keyof Session>>
  : never

/**
 * The checked request, Session, and user that a guarded handler receives. Only Auth guards create it.
 * Guards using the default Definition read plugin and custom fields from the generated Auth registry.
 */
export type AuthAuthorization<TRegistry = ViteHub.AuthRegistry> = Readonly<{
  request: AuthAccessAuthorizationContext["request"]
  /** API-key sessions can omit plugin and custom fields. The admin plugin sets `impersonatedBy` for impersonation. */
  session: GuardSession<RegisteredSession<TRegistry>["session"]> & { impersonatedBy?: string | null }
  user: RegisteredSession<TRegistry>["user"]
}>

/** A server handler that runs only after an Auth guard accepts the request. */
export type AuthGuardedHandler<TInput, TResult, TRegistry = ViteHub.AuthRegistry> = (input: TInput, authorization: AuthAuthorization<TRegistry>) => TResult | Promise<TResult>

/** The checked request of a signed-out caller that `withAnonymousAuthorization()` accepted. */
export type AuthAnonymousAuthorization = Readonly<Omit<AnonymousAccessAuthorizationContext, "event">>
export type AuthAnonymousAuthorize<TEvent = ViteHubContext, TRegistered extends boolean = true> = AnonymousAccessAuthorize<TEvent, TRegistered>

/** A server handler that runs after `authorize` accepts a signed-in or signed-out caller. */
export type AuthAnonymousGuardedHandler<TInput, TResult, TRegistry = ViteHub.AuthRegistry> = (
  input: TInput,
  authorization: AuthAuthorization<TRegistry> | AuthAnonymousAuthorization,
) => TResult | Promise<TResult>

/** What `access.policy.allow` gets: the user, and the provider access tokens of the user's accounts. */
export interface AuthAccessPolicyContext {
  user: User & Record<string, unknown>
  /** The access token of the user's account with this provider, such as `github`, or `null` when the user has none. */
  accessToken: (providerId: string) => Promise<string | null>
}

/** Who may use the app. Auth asks it at sign-in and again after `recheck`, for sessions and MCP access tokens. */
export interface AuthAccessPolicy {
  /**
   * Return `true` to let the user in. Any other value refuses the sign-in, or ends the session. When it throws, the
   * request fails and the session stays.
   */
  allow: (context: AuthAccessPolicyContext) => boolean | Promise<boolean>
  /** How long an allowed answer holds for one session or one MCP user, such as `"5m"`. `"0s"` asks on each request. Default: `"5m"`. */
  recheck?: Duration
}

export interface AuthAccessConfiguration {
  routes?: AuthAccessRoute[]
  /** Paths that no access route guards, in the same form as `routes`. With `routes: ['/**']`, these are the only paths a signed-out visitor reaches. */
  public?: string[]
  policy?: AuthAccessPolicy
  /**
   * Where a signed-out visitor signs in: the path of a sign-in page, such as `"/login"`, or a provider, such as
   * `{ provider: "github" }`, that the Auth route starts. The Nuxt page guard sends visitors there, with
   * `?redirect=<the page>`. Default: `"/login"`.
   */
  signIn?: string | AuthSignInConfiguration
  /**
   * Where a visitor goes after a provider sign-in without `?redirect=`, and where the Nuxt page guard sends a signed-in
   * user from an `auth: 'guest'` page. Default: `"/"`.
   */
  afterSignIn?: string
  /**
   * Nuxt pages that the page guard protects, by route pattern: `'user'`, `'guest'`, or `false`, such as
   * `{ '/dashboard/**': 'user', '/login': 'guest' }`. The most specific pattern wins, and `definePageMeta({ auth })` of
   * a page wins over all patterns. Vite apps without Nuxt ignore it.
   */
  pages?: AuthPages
}

/** The Better Auth adapter of `authDatabase()`. `vitehubDatabase` names the app Database that holds the Auth tables. */
export type AuthAppDatabase = ((options: BetterAuthOptions) => DBAdapter<BetterAuthOptions>) & { readonly vitehubDatabase: string }

/** `components` of `defineAuth()`: how the Nuxt module names the Auth components. */
export interface AuthComponentsOptions {
  /** Prepended to each component name, such as `"Custom"` for `<CustomAuthPermission>`. */
  prefix?: string
}

export interface AuthViteHubOptions {
  /** Ignore `VITEHUB_ADMIN_CLAIM` for this Auth Definition. Independent Console Auth sets this to `false`. */
  adminClaim?: false
  /**
   * Let users delete their account with Better Auth `deleteUser()`. Auth also deletes the rows of the user in ViteHub
   * Server Primitives, such as their comments and form submissions. Pass options to run `beforeDelete` for the app's
   * own rows.
   */
  deleteAccount?: true | AuthDeleteAccountOptions
  /**
   * Give the admin role of `admin()` to the first user of an empty Auth database. It stays off when `VITEHUB_ADMINS`,
   * `VITEHUB_ADMIN_CLAIM`, or `admin({ adminUserIds })` names the admins. Without `admin()`, Auth fails with `AUTH_C0051`.
   */
  firstUserAdmin?: true
  /** Keep sign-ups open in code, or let admins choose in the Console (the default). Both respect VITEHUB_MEMBERS. */
  signUpMode?: "open" | "console"
  /** Opt in to durable auth events with an explicit store. */
  events?: AuthEventsConfiguration | false
  console?: AuthConsoleOptions;
  access?: AuthAccessConfiguration
  basePath?: string
  /**
   * The names that the Nuxt module gives `<AuthPermission>`. A prefix keeps it apart from an app component of the same name.
   * The prefix follows Nuxt's component prefix rules, as the prefix of `components: [{ path, prefix }]` does: words that the
   * name starts with are dropped, so `MyAuth` gives `<MyAuthPermission>` and `Auth` changes nothing. The Vite
   * plugin reads it at build time, so write it as an inline string literal. The module registers `<AuthPermission>` only
   * when the app has `shared/abilities.ts`. Vite apps without Nuxt ignore it.
   *
   * @example { prefix: "Custom" } // <CustomAuthPermission>
   */
  components?: AuthComponentsOptions
  /**
   * `authDatabase()` from `vite-hub/auth/database` keeps users and sessions in the app Database. Return another Better
   * Auth adapter from the Definition callback. `"memory"` keeps them in the memory of one server process,
   * and a restart removes them. Without `database` or `preset`, Auth uses memory only on a development server.
   */
  database?: AuthAppDatabase | "memory"
  /** A ViteHub Auth preset, such as `stateless()` from `vite-hub/auth/presets`. ViteHub checks it against the other options. */
  preset?: AuthPreset
  route?: false
  /** Removed. Pass a callback that returns all options: `defineAuth(({ env }) => ({ ... }))`. */
  runtime?: never
  /** Return a Better Auth `secondaryStorage` adapter from the Definition callback. */
  secondaryStorage?: never
}

export type AuthRuntimeOnlyOptions = {
  [Key in AuthRuntimeOption]?: never
}

export type AuthDefinitionOptions<TOptions extends AuthBetterAuthOptions = AuthBetterAuthOptions> =
  TOptions & Omit<AuthViteHubOptions, Extract<keyof TOptions, "database">> & AuthRuntimeOnlyOptions

export type AuthResolvedDefinitionOptions<TOptions extends AuthBetterAuthOptions = AuthBetterAuthOptions> =
  TOptions
  & Omit<AuthViteHubOptions, "database" | "secondaryStorage">
  & AuthRuntimeOptions

export type AuthDefinitionResolver<TOptions extends AuthResolvedDefinitionOptions = AuthResolvedDefinitionOptions> =
  (context: AuthRuntimeContext) => TOptions

export type AuthDefinitionInput = AuthDefinitionOptions | AuthDefinitionResolver

export interface AuthDefinition<TOptions extends AuthDefinitionInput = AuthDefinitionInput> {
  options: TOptions
  /** The callback depends only on environment and origin and receives no request. */
  cacheByInput?: true
}

/** One file of the resolved source list, with what it adds. `vitehub inspect definitions` lists them. */
export interface AuthSourceSummary {
  /** The absolute path of the file. */
  file: string
  /** The path from the project root, which diagnostics and `vitehub inspect definitions` show. */
  name: string
  /** The entries of `plugins` as the file writes them, without arguments, such as `admin()`. */
  plugins: string[]
  /** The fields that the file declares, as `model.field`. */
  fields: string[]
}

export interface DiscoveredAuthDefinition {
  handler: string
  name: "default"
  source: "server-auth" | "server-auth-suffix"
}

export interface ResolvedAuthAccessRoute {
  /** `authorize` is set, so a request needs the Definition's callback at runtime. */
  authorize?: true
  method?: string
  /** `role` is set, so a request needs the Definition's role at runtime. */
  role?: true
  route: string
}

export interface ResolvedAuthViteConfig {
  /** The absolute path of `shared/abilities.ts`, when the app has rules. */
  abilities?: string
  access: {
    routes: ResolvedAuthAccessRoute[]
    /** Paths that the access middleware leaves to the handler. Set only when the Definition lists some. */
    public?: string[]
    /** `access.signIn`: a sign-in page, or a provider that the Auth route starts. Set only when the Definition has it. */
    signIn?: { page: string } | { provider: true }
    /** `access.afterSignIn`. Set only when the Definition has it. */
    afterSignIn?: string
    /** `access.pages`. Set only when the Definition has it. */
    pages?: AuthPages
  }
  basePath: string
  /** `components` of the Definition, which the Nuxt module reads at build time. Set only when the Definition has a prefix. */
  components?: { prefix: string }
  /**
   * The app Database that `authDatabase()` names, which gets the Better Auth tables, and the plugins and additional fields
   * of the Definition that add tables and columns. `false` without the call.
   */
  tables: false | {
    database: string
    schema?: AuthSchemaOptions
    manualModels?: Array<{ plugin: string, file: string, model: string, fields: string[] }>
  }
  /** `true` when the static Definition sets no `database` or `preset`, so only a development server can run it. */
  implicitMemory?: true
  definition: DiscoveredAuthDefinition
  /** The project root for generated Auth files, independent of the Definition discovery root. */
  projectRoot: string
  /**
   * The resolved source list: the Auth Definition first, then each `server/auth.extend.ts` in merge order, with the
   * plugins and fields that the file adds.
   */
  sources: AuthSourceSummary[]
  rootDir: string
  route: false | string
}

export type AuthBetterAuthRuntimeOptions<
  TOptions extends AuthDefinitionInput = AuthDefinitionInput,
> = (TOptions extends AuthDefinitionResolver<infer TResolved>
  ? Omit<
      TResolved,
      | AuthRuntimeOption
      | "events"
      | "console"
      | "access"
      | "adminClaim"
      | "components"
      | "database"
      | "deleteAccount"
      | "firstUserAdmin"
      | "signUpMode"
      | "preset"
      | "route"
      | "runtime"
      | "secondaryStorage"
    >
  : Omit<
      TOptions,
      | AuthRuntimeOption
      | "events"
      | "console"
      | "access"
      | "adminClaim"
      | "components"
      | "database"
      | "deleteAccount"
      | "firstUserAdmin"
      | "signUpMode"
      | "preset"
      | "route"
      | "runtime"
      | "secondaryStorage"
    >) &
  AuthRuntimeOptions &
  BetterAuthOptions;
export type AuthRequest = Pick<Request, "body" | "headers" | "method" | "signal" | "url">
/**
 * A Web Request, or a request event with Standard Context properties, such as an H3 2 event in a ViteHub app.
 * Auth reads the request and the Cloudflare bindings of an event from `event["~standard"]`.
 */
export type AuthRequestInput = AuthRequest | ViteHubContext
export type ViteHubAuth<Options extends BetterAuthOptions = BetterAuthOptions> = Auth<Options>
/** The Better Auth instance of an Auth Definition, with the endpoints and fields of its plugins. */
export type AuthFor<TDefinition extends AuthDefinition> = ViteHubAuth<Extract<Omit<
  TDefinition["options"] extends AuthDefinitionResolver<infer TResolved> ? TResolved : TDefinition["options"],
  AuthReservedOption
>, BetterAuthOptions>>
/** The Better Auth instance of the app's discovered Auth Definition. Without generated types, the plain instance. */
export type RegisteredAuth<TRegistry = ViteHub.AuthRegistry> = TRegistry extends { definition: infer TDefinition extends AuthDefinition }
  ? AuthFor<TDefinition>
  : ViteHubAuth
/** `false` turns Auth off. `server/auth.ts` turns it on, and `defineAuth()` holds every Auth option. */
export type AuthOptions = false
