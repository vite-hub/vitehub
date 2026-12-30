import abilities from "#vitehub/auth/abilities"
import { computed, defineComponent, effectScope, getCurrentInstance, getCurrentScope, inject, onScopeDispose, onServerPrefetch, provide, shallowRef, watch } from "vue"

import { checkAbility } from "./ability-check.ts"
import { abilityRefusal } from "./internal/ability-client.ts"
import { applyAuthClientExtensions } from "./client-extension.ts"
import { AbilityError } from "./ability-error.ts"
import { resolveAuthMountPath } from "./application-path.ts"
import { createLazyAuthClient as createLazyClient, loadLazyAuthClient, ON_LOAD, OPTIONS } from "./internal/lazy-client.ts"
import { clearAtom, isPendingWithoutData, pendingState, sessionSignalOf, wakeWhenSessionCanChange } from "./internal/session-wake.ts"
import { signOutOf } from "./internal/sign-out.ts"
import { authNuxtBridge as bridge } from "./nuxt-bridge.ts"

import type { BetterAuthClientOptions, SessionQueryParams } from "better-auth"
import type { createAuthClient as createBetterAuthClient, BetterFetchError, VueAuthClient } from "better-auth/vue"
import type { ComputedRef, DeepReadonly, EffectScope, InjectionKey, Ref, VNode } from "vue"
import type { AbilityArgs, AbilityName, AbilityRefusal } from "./abilities.ts"
import type { RegisteredAuthClientOptions } from "./internal/registered-client.ts"
import type { SessionQuery, SessionState, StoreClient } from "./internal/session-wake.ts"
import type { AuthNuxtApp } from "./nuxt-bridge.ts"

export type { VueAuthClient } from "better-auth/vue"
export { defineAuthClient, extendAuthClient } from "./client-extension.ts"
export { onSignOut } from "./internal/sign-out.ts"
export type { AuthClientExtension, AuthClientExtensionOptions, ExtendedAuthClientOptions } from "./client-extension.ts"
export type { RequestFetch } from "./nuxt-bridge.ts"
export { setDefaultAuthBasePath, setNuxtAppResolver, setNuxtErrorFactory, setRequestFetchResolver, setSessionSeedResolver, setSignOutHandler } from "./nuxt-bridge.ts"

type Callable = (...args: unknown[]) => unknown

const authClientKey: InjectionKey<AuthClientLike> = Symbol("vitehub.auth.client")

type AuthClientLike = Pick<VueAuthClient<{}>, "$fetch" | "$store" | "getSession"> & {
  $Infer: { Session: { session: object, user: object } }
  signIn: unknown
  signOut: unknown
  signUp: unknown
  useSession: () => unknown
}

type NuxtApp = AuthNuxtApp

/**
 * Better Auth's Vue client with the same options, types, and calls, which loads `better-auth/vue` the first time it is
 * used. Creating one costs nothing, so an app can create it up front and only pages that sign in pay for Better Auth.
 * Calls such as `signIn.social()` wait for the load. Hooks such as `useSession()` return a ref at once that is
 * pending until then. Every `useSession()` call of one client in one app returns the same ref. In Nuxt, a call in a
 * component starts with the session that the server read for the request, so it is settled during server rendering and
 * hydration. The browser then loads Better Auth and reads the session again only when the session can change: a call,
 * `refetch()`, the tab shows again, the network comes back, another tab signs out or updates the user, or the session
 * expires. Use `loadAuthClient()` for anything else, such as `$store`. Without `basePath`, it uses the same default
 * as `authClient`: in Nuxt, the Auth Definition's `basePath` below `app.baseURL`.
 * During Nuxt server rendering, a call such as `listSessions()` reaches the app in-process with the visitor's cookie.
 */
export const createAuthClient: typeof createBetterAuthClient = <Option extends BetterAuthClientOptions>(options?: Option) => createLazyAuthClient(() => withDefaultBasePath(options), () => options)

function withDefaultBasePath<Option extends BetterAuthClientOptions>(options: Option | undefined): Option {
  // SAFETY: `basePath` is a Better Auth client option, so adding it changes no type of the client.
  return { basePath: bridge.defaultBasePath ?? resolveAuthMountPath("/api/auth"), ...options } as Option
}

function createLazyAuthClient<Option extends BetterAuthClientOptions>(resolveOptions: () => Option | undefined | Promise<Option | undefined>, knownOptions: () => Option | undefined = () => undefined): VueAuthClient<Option> {
  return createLazyClient<VueAuthClient<Option>, Option>({
    importClient: () => import("better-auth/vue"),
    resolveOptions,
    knownOptions,
    request: () => bridge.requestFetchResolver?.(),
    hook: ({ client, load }, name, args) => {
      if (name === "useSession" && typeof args[0] !== "function") return sessionStore(client).state
      const scope = getCurrentScope()
      const nuxtApp = bridge.nuxtAppResolver?.() || getCurrentInstance()?.appContext.config.globalProperties.$nuxt as NuxtApp | undefined
      // SAFETY: `name` is one of the client's `use*` hooks.
      const real = (client: VueAuthClient<Option>) => (Reflect.get(client, name) as Callable)(...args)
      if (typeof args[0] === "function") return load().then(client => runIn(scope, () => nuxtApp ? nuxtApp.runWithContext(() => real(client)) : real(client)))
      const refetch = async (...query: unknown[]) => {
        await load()
        const current = state.value as { refetch?: Callable }
        return current === initial ? undefined : current.refetch?.(...query)
      }
      const initial = pendingState(refetch)
      const state = shallowRef<unknown>(initial)
      if (!("window" in globalThis)) return state
      void load().then((loaded) => {
        if (scope && !scope.active) return
        runIn(scope, () => watch(real(loaded) as Ref<unknown>, (value) => {
          state.value = value
        }, { immediate: true }))
      })
      return state
    },
  })
}

function runIn<T>(scope: EffectScope | undefined, run: () => T): T | undefined {
  return scope ? scope.run(run) : run()
}

interface SessionStore {
  state: Readonly<Ref<SessionState>>
  read: (query?: SessionQuery) => Promise<unknown>
  seed: (read: boolean) => void
  serverRead: () => Promise<unknown> | undefined
  clear: (loaded: StoreClient) => void
  hold: (scope: EffectScope | undefined) => void
  scope: EffectScope
  userSession?: unknown
}

const browserOwner = {}
const stores = new WeakMap<object, WeakMap<object, SessionStore>>()

function sessionStore(client: StoreClient): SessionStore {
  const browser = "window" in globalThis
  const app = browser ? undefined : bridge.nuxtAppResolver?.()
  const instance = getCurrentInstance()
  const read = !browser && Boolean(instance)
  const owner = browser ? browserOwner : app ?? instance?.appContext.app
  if (!owner) return createSessionStore(client, undefined, read)
  let byOwner = stores.get(client)
  if (!byOwner) stores.set(client, byOwner = new WeakMap())
  let store = byOwner.get(owner)
  if (!store) byOwner.set(owner, store = createSessionStore(client, app, read))
  else store.seed(read)
  store.hold(getCurrentScope())
  const serverRead = read ? store.serverRead() : undefined
  if (serverRead) onServerPrefetch(() => serverRead)
  return store
}

function createSessionStore(client: StoreClient, app: NuxtApp | undefined, initialRead: boolean): SessionStore {
  const browser = "window" in globalThis
  const scope = effectScope(true)
  const settled = (data: unknown): SessionState => ({ data, error: null, isPending: false, isRefetching: false, refetch })
  const state = shallowRef<SessionState>(pendingState(refetch))
  let seeded = false
  let reading: Promise<unknown> | undefined
  let serverReading: Promise<unknown> | undefined
  let generation = 0
  let atomGeneration = 0
  let atom: Readonly<Ref<SessionState>> | undefined
  let stopSignal: (() => void) | undefined
  let stopWaking: (() => void) | undefined
  let holders = 0

  async function refetch(query?: SessionQuery): Promise<void> {
    await read(query)
  }

  function seed(read: boolean): void {
    if (seeded) return
    const value = bridge.sessionSeedResolver?.(read)
    if (value === undefined) return
    seeded = true
    if (!(value instanceof Promise)) {
      if (state.value.isPending) state.value = settled(value)
      return
    }
    serverReading = reading ??= share(value.then((session: unknown) => {
      if (session !== undefined && state.value.isPending) state.value = settled(session)
      return session ?? null
    }))
  }

  function serverRead(): Promise<unknown> | undefined {
    return !browser && state.value.isPending ? serverReading : undefined
  }

  function share(read: Promise<unknown>): Promise<unknown> {
    const shared: Promise<unknown> = read.finally(() => {
      if (reading === shared) reading = undefined
    })
    return shared
  }

  function connect(loaded: StoreClient): Readonly<Ref<SessionState>> {
    if (atom) return atom
    stopWaking?.()
    stopWaking = undefined
    stopSignal?.()
    stopSignal = undefined
    const hydrateSession: unknown = Reflect.get(loaded, "hydrateSession")
    if (seeded && state.value.data && typeof hydrateSession === "function") hydrateSession.call(loaded, state.value.data)
    atom = scope.run(() => {
      // SAFETY: Better Auth's `useSession()` without an argument returns the ref of its session atom.
      const ref = (Reflect.get(loaded, "useSession") as () => Readonly<Ref<SessionState>>)()
      watch(ref, (value, old) => {
        if (value.isRefetching && !old?.isRefetching) atomGeneration = generation
        if (atomGeneration !== generation) {
          if (!value.isRefetching && value.data) clearAtom(loaded)
          return
        }
        if (!state.value.isPending && isPendingWithoutData(value)) return
        state.value = value
      }, { immediate: true, flush: "sync" })
      return ref
    })!
    return atom
  }

  function followSignal(loaded: StoreClient): void {
    const signal = sessionSignalOf(loaded)
    if (!signal) {
      connect(loaded)
      return
    }
    stopSignal = signal.listen(() => void connect(loaded))
  }

  async function follow(): Promise<Readonly<Ref<SessionState>>> {
    return atom ?? connect(await loadAuthClient(client as VueAuthClient<{}>))
  }

  function hold(caller: EffectScope | undefined): void {
    if (!browser || atom || !seeded || state.value.isPending) return
    holders++
    stopWaking ??= wakeWhenSessionCanChange((Reflect.get(client, OPTIONS) as BetterAuthClientOptions | undefined)?.sessionOptions, state.value.data, () => {
      void follow().catch(() => undefined)
    })
    if (caller) {
      runIn(caller, () => onScopeDispose(() => {
        if (--holders || !stopWaking) return
        stopWaking()
        stopWaking = undefined
      }))
    }
  }

  async function fetchSession(query?: SessionQuery): Promise<unknown> {
    if (!browser) {
      if (!state.value.isPending) return state.value.data
      const started = generation
      const session: unknown = await (app ? app.runWithContext(() => bridge.sessionSeedResolver?.(true)) : bridge.sessionSeedResolver?.(true))
      if (started !== generation) return state.value.data
      if (session === undefined) return null
      state.value = settled(session)
      return session
    }
    const followed = await follow()
    await followed.value.refetch(query)
    if (followed.value.isRefetching) await settledAtom(followed)
    return state.value.data ?? null
  }

  function settledAtom(followed: Readonly<Ref<SessionState>>): Promise<void> {
    return new Promise((resolve) => {
      const stop = scope.run(() => watch(followed, (value) => {
        if (value.isRefetching) return
        stop?.()
        resolve()
      }, { flush: "sync" }))
    })
  }

  function read(query?: SessionQuery): Promise<unknown> {
    if (query) return fetchSession(query)
    return reading ??= share(fetchSession())
  }

  function clear(loaded: StoreClient): void {
    generation++
    reading = undefined
    clearAtom(loaded)
    state.value = settled(null)
  }

  seed(initialRead)
  if (browser) {
    const whenLoaded = Reflect.get(client, ON_LOAD) as ((run: (loaded: StoreClient) => void) => void) | undefined
    if (whenLoaded) whenLoaded(connect)
    else if (seeded && !state.value.isPending) followSignal(client)
    if (!seeded || state.value.isPending) void follow()
  }
  return { state, read, seed, serverRead, clear, hold, scope }
}

/**
 * Better Auth's own Vue client behind one that `createAuthClient()` returned, once it has loaded. During Nuxt server
 * rendering, it is the client of the current request.
 */
export async function loadAuthClient<Client extends AuthClientLike>(client: Client): Promise<Client> {
  return loadLazyAuthClient(client)
}

/**
 * The type of the default client: Better Auth's Vue client with the options of the app's `auth.client.ts`. Generated
 * declarations also register the app's Auth Definition, so `user` and `session` have the fields that the Definition
 * and its plugins add. Without them, it has the plain Better Auth fields.
 */
export type RegisteredAuthClient<TRegistry = ViteHub.AuthRegistry> = ServerFieldsClient<RegisteredAuthClientOptions<TRegistry>>

type ServerFieldsClient<TOptions> = TOptions extends BetterAuthClientOptions ? VueAuthClient<TOptions> : VueAuthClient<{}>

// SAFETY: `RegisteredAuthClient` has the options of the same `auth.client.ts`, from the generated registry. Its other
// plugins change only types. Better Auth sends the same requests without them.
export const authClient = createLazyAuthClient(async () => {
  const { default: options, extensions } = await import("#vitehub/auth/client")
  return withDefaultBasePath(applyAuthClientExtensions(options, extensions))
}) as RegisteredAuthClient

/** Provide the app's configured client to Auth composables and `<AuthPermission>` in descendant components. */
export function provideAuthClient(client: AuthClientLike): void {
  provide(authClientKey, client)
}

export function useAuthClient(): typeof authClient {
  const instance = getCurrentInstance()
  const client = instance ? inject(authClientKey, undefined) : undefined
  const nuxtApp = bridge.nuxtAppResolver?.() || instance?.appContext.config.globalProperties.$nuxt as NuxtApp | undefined
  // SAFETY: the configured client uses the app's Auth Definition, which supplies `RegisteredAuthClient`'s types.
  return (client ?? nuxtApp?.$vitehubAuthClient ?? authClient) as typeof authClient
}

interface AuthSessionState<Client extends AuthClientLike = typeof authClient> {
  data: Client["$Infer"]["Session"] | null
  error: BetterFetchError | null
  isPending: boolean
  isRefetching: boolean
  refetch: (queryParams?: { query?: SessionQueryParams }) => Promise<void>
}

type AuthSessionRef<Client extends AuthClientLike = typeof authClient> = DeepReadonly<Ref<AuthSessionState<Client>>>

function sessionState<Client extends AuthClientLike = typeof authClient>(client: Client = useAuthClient() as Client): AuthSessionRef<Client> {
  // SAFETY: the store holds the state of Better Auth's `useSession()` for this client.
  return sessionStore(client).state as unknown as AuthSessionRef<Client>
}

type ClientSession<Client extends AuthClientLike> = Client["$Infer"]["Session"]

type ClientSignOut<Client extends AuthClientLike> = Extract<Client["signOut"], (...args: never) => unknown>

type SignOutParameters<Client extends AuthClientLike> = Parameters<ClientSignOut<Client>>

type SignOutResult<Client extends AuthClientLike> = ReturnType<ClientSignOut<Client>>

/** The options of `signOut()` from `useUserSession()`: the options of Better Auth's `signOut()`, and `redirectTo`. */
export type SignOutOptions<Client extends AuthClientLike = typeof authClient> = NonNullable<SignOutParameters<Client>[0]> & {
  /**
   * The page to open after the sign-out. Without it, in Nuxt, a page that only signed-in visitors may open sends the
   * visitor to the login page, as its page guard does.
   */
  redirectTo?: string
}

export interface UserSession<Client extends AuthClientLike = typeof authClient> {
  /** The Auth client of this session, with the endpoints of its client plugins, such as `client.admin.listUsers()`. */
  client: Client
  data: ComputedRef<ClientSession<Client> | null>
  error: ComputedRef<BetterFetchError | null>
  /** The id of the administrator who opened this session as `user`, or `null`. Better Auth's admin plugin sets it. */
  impersonatedBy: ComputedRef<string | null>
  loggedIn: ComputedRef<boolean>
  pending: ComputedRef<boolean>
  /** `true` once the session was read. It stays `true` while a later read runs, and after a read that failed. */
  ready: ComputedRef<boolean>
  /**
   * Reads the session again, updates every ref, and returns the session, or `null` without one. Callers at the same
   * time share one read. On the server, it returns the session that the server read for the request.
   */
  refresh: () => Promise<ClientSession<Client> | null>
  session: ComputedRef<ClientSession<Client>["session"] | null>
  signIn: Client["signIn"]
  /**
   * Signs out with Better Auth, sets the session to `null` at once, waits for the `onSignOut()` listeners, then opens
   * the provider's sign-out page, such as for OpenID Connect logout, or else `redirectTo`. Returns Better Auth's
   * result. When the sign-out fails, the session and the page stay. Better Auth gets `fetchOptions`, as its own
   * `signOut()` does.
   */
  signOut: (options?: SignOutOptions<Client>, fetchOptions?: SignOutParameters<Client>[1]) => SignOutResult<Client>
  signUp: Client["signUp"]
  /** End the impersonation session and restore the administrator's own session. */
  stopImpersonating: () => Promise<void>
  user: ComputedRef<ClientSession<Client>["user"] | null>
}

/**
 * The current user and session of `client`, with sign-in and sign-out actions. Every call for the same client in the
 * same app returns the same object, so a list of components that call it costs nothing more.
 */
export function useUserSession<Client extends AuthClientLike = typeof authClient>(client: Client = useAuthClient() as Client): UserSession<Client> {
  const store = sessionStore(client)
  // SAFETY: the store makes this object once, for this client.
  return (store.userSession ??= store.scope.run(() => createUserSession(client, store))) as UserSession<Client>
}

function createUserSession<Client extends AuthClientLike>(client: Client, store: SessionStore): UserSession<Client> {
  // SAFETY: createUserSession wraps Better Auth's `useSession()` ref state for this client.
  const state = store.state as unknown as AuthSessionRef<Client>
  // SAFETY: `read()` returns the session of this client, or `null`.
  const refresh = store.read as () => Promise<ClientSession<Client> | null>
  return {
    client,
    data: computed(() => state.value.data),
    error: computed(() => state.value.error),
    impersonatedBy: computed(() => {
      const value: unknown = state.value.data?.session ? Reflect.get(state.value.data.session, "impersonatedBy") : undefined
      return typeof value === "string" && value ? value : null
    }),
    loggedIn: computed(() => Boolean(state.value.data?.session && state.value.data?.user)),
    pending: computed(() => state.value.isPending || state.value.isRefetching),
    ready: computed(() => !state.value.isPending),
    refresh,
    session: computed(() => state.value.data?.session ?? null),
    signIn: client.signIn,
    signOut: (options, ...fetchOptions) => signOutOf(client, store.clear, options, fetchOptions) as SignOutResult<Client>,
    signUp: client.signUp,
    async stopImpersonating() {
      await client.$fetch("/admin/stop-impersonating", { method: "POST", body: {}, throw: true })
      await refresh()
    },
    user: computed(() => state.value.data?.user ?? null),
  }
}

/** What `useAbility()` returns. */
export interface Ability {
  /**
   * Whether a rule from `shared/abilities.ts` allows the visitor: `undefined` until the session is known. The arguments
   * are passed as they are, so load the data before you ask.
   */
  can: <const Name extends AbilityName>(name: Name, ...args: AbilityArgs<Name>) => boolean | undefined
  /** Whether a rule refuses the visitor: the opposite of `can()`, and `undefined` until the session is known. */
  cannot: <const Name extends AbilityName>(name: Name, ...args: AbilityArgs<Name>) => boolean | undefined
  /**
   * Checks a rule and throws when it refuses, with the status and the `{ code, details }` data that `requireAbility()`
   * sends. In Nuxt, the error is fatal, so the page shows the error page. In the browser, except while Nuxt hydrates,
   * it asks Better Auth's `/get-session` for the current session. On the server, a session that the server could not
   * read counts as signed out.
   */
  authorize: <const Name extends AbilityName>(name: Name, ...args: AbilityArgs<Name>) => Promise<void>
  /** `true` once the session is known. */
  ready: ComputedRef<boolean>
}

type AbilitySessionState = { isPending: boolean, data: { user: object } | null }

async function authorizedUser(client: Pick<typeof authClient, "getSession">, state: Readonly<Ref<AbilitySessionState>>): Promise<object | null> {
  const known = !state.value.isPending
  if (!("window" in globalThis) || (known && bridge.nuxtAppResolver?.()?.isHydrating)) return state.value.data?.user ?? null
  const { data } = await client.getSession()
  return data?.user ?? null
}

/**
 * Checks the rules of `shared/abilities.ts` in the app, with the same rules the server runs. Read `can()` and
 * `cannot()` in a template or a `computed()`, so they follow the session. Call `authorize()` in a page that the visitor
 * must not see when the rule refuses.
 *
 * @example
 * const { can, authorize } = useAbility()
 * const editable = computed(() => post.value && can("posts.edit", post.value))
 * // In a page, after the post loads:
 * await authorize("posts.edit", loadedPost)
 */
export function useAbility(client: AuthClientLike = useAuthClient()): Ability {
  const state = sessionState(client)
  const allows = (name: string, args: unknown[]) => {
    const refusal = abilityRefusal(state.value, name, args)
    return refusal === undefined ? undefined : refusal === null
  }
  return {
    can: (name, ...args) => allows(name, args),
    cannot: (name, ...args) => {
      const allowed = allows(name, args)
      return allowed === undefined ? undefined : !allowed
    },
    authorize: async (name, ...args) => {
      const refusal = checkAbility(abilities, await authorizedUser(client, state), name, args)
      if (!refusal) return
      const error = new AbilityError(refusal)
      throw bridge.nuxtErrorFactory ? bridge.nuxtErrorFactory({ ...error.toJSON(), fatal: true }) : error
    },
    ready: computed(() => !state.value.isPending),
  }
}

type PermissionArguments<Args extends unknown[]> = [] extends Args ? { args?: Args } : { args: Args }

export type AuthPermissionProps<Name extends AbilityName> = { check: Name, pending?: boolean } & PermissionArguments<AbilityArgs<Name>>

export interface AuthPermissionSlots<Name extends AbilityName> {
  default?: () => VNode[]
  allowed?: () => VNode[]
  denied?: (refusal: AbilityRefusal<Name>) => VNode[]
}

export type AuthPermissionComponent = <const Name extends AbilityName>(props: AuthPermissionProps<Name>) => VNode & {
  __ctx?: { props: AuthPermissionProps<Name>, slots: AuthPermissionSlots<Name> }
}

/** Render the allowed or denied slot. The default slot is shorthand for allowed. */
// SAFETY: Vue returns a component constructor; vue-tsc reads a generic call signature for rule-specific props and slots.
// doctor-disable-next-line typescript/evidence/no-chained-type-assertions -- Vue constructor and template call signatures do not overlap; abilities.test-d.ts checks the generic contract and abilities-vue.test.ts checks these runtime props and slots.
export const AuthPermission: AuthPermissionComponent = defineComponent({
  name: "AuthPermission",
  props: {
    check: { type: String, required: true },
    args: { type: Array, default: () => [] },
    pending: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    const state = sessionState()
    const refusal = computed(() => props.pending ? undefined : abilityRefusal(state.value, props.check, props.args))
    return () => {
      const value = refusal.value
      if (value === undefined) return null
      if (value === null) return (slots.allowed ?? slots.default)?.()
      return slots.denied?.({ code: value.code, details: value.details })
    }
  },
}) as unknown as AuthPermissionComponent
