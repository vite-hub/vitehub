import abilities from "#vitehub/auth/abilities"
import { computed, defineComponent, effectScope, getCurrentInstance, getCurrentScope, inject, onScopeDispose, onServerPrefetch, provide, shallowRef, watch } from "vue"

import { checkAbility } from "./ability-check.ts"
import { applyAuthClientExtensions } from "./client-extension.ts"
import { AbilityError } from "./ability-error.ts"
import { resolveAuthMountPath } from "./application-path.ts"
import { authNuxtBridge as bridge } from "./nuxt-bridge.ts"

import type { BetterAuthClientOptions, SessionQueryParams } from "better-auth"
import type { inferAdditionalFields } from "better-auth/client/plugins"
import type { createAuthClient as createBetterAuthClient, BetterFetchError, VueAuthClient } from "better-auth/vue"
import type { ComputedRef, DeepReadonly, EffectScope, InjectionKey, Ref, VNode } from "vue"
import type { AbilityArgs, AbilityName, AbilityRefusal } from "./abilities.ts"
import type { AbilityCheckRefusal } from "./ability-check.ts"
import type { AuthDefinition, AuthFor } from "./types.ts"
import type { AuthNuxtApp } from "./nuxt-bridge.ts"

export type { VueAuthClient } from "better-auth/vue"
export { extendAuthClient } from "./client-extension.ts"
export type { AuthClientExtension, AuthClientExtensionOptions, ExtendedAuthClientOptions } from "./client-extension.ts"
export type { RequestFetch } from "./nuxt-bridge.ts"
export { setDefaultAuthBasePath, setNuxtAppResolver, setNuxtErrorFactory, setRequestFetchResolver, setSessionSeedResolver, setSignOutHandler } from "./nuxt-bridge.ts"

const LOAD = Symbol.for("vitehub.auth.client.load")
const ON_LOAD = Symbol.for("vitehub.auth.client.on-load")
const OPTIONS = Symbol.for("vitehub.auth.client.options")

type Callable = (...args: unknown[]) => unknown
type SessionQuery = { query?: SessionQueryParams }
type SessionState = { data: unknown, error: unknown, isPending: boolean, isRefetching: boolean, refetch: (query?: SessionQuery) => Promise<unknown> }

const authClientKey: InjectionKey<AuthClientLike> = Symbol("vitehub.auth.client")

type AuthClientLike = Pick<VueAuthClient<{}>, "$fetch" | "getSession"> & {
  $Infer: { Session: { session: object, user: object } }
  signIn: unknown
  signOut: unknown
  signUp: unknown
  useSession: () => unknown
}

type NuxtApp = AuthNuxtApp

const signOutListeners = new Set<() => unknown>()

const pendingState = <Refetch>(refetch: Refetch) => ({ data: null, error: null, isPending: true, isRefetching: false, refetch })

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
  let loaded: Promise<VueAuthClient<Option>> | undefined
  let betterAuth: VueAuthClient<Option> | undefined
  const onLoad = new Set<(client: VueAuthClient<Option>) => void>()
  const load = () => (loaded ??= Promise.all([import("better-auth/vue"), resolveOptions()]).then(([module, options]) => {
    betterAuth = module.createAuthClient(options)
    for (const run of onLoad) run(betterAuth)
    onLoad.clear()
    return betterAuth
  }).catch((error: unknown) => {
    loaded = undefined
    throw error
  }))
  const whenLoaded = (run: (client: VueAuthClient<Option>) => void) => {
    if (betterAuth) run(betterAuth)
    else onLoad.add(run)
  }
  const requestClients = new WeakMap<object, Promise<VueAuthClient<Option>>>()

  function loadForCall(): Promise<VueAuthClient<Option>> {
    const request = "window" in globalThis ? undefined : bridge.requestFetchResolver?.()
    if (!request) return load()
    let client = requestClients.get(request.request)
    if (!client) {
      client = Promise.all([import("better-auth/vue"), resolveOptions()]).then(([module, options]) => {
        if (options?.baseURL || options?.fetchOptions?.customFetchImpl) return load()
        // SAFETY: the same options with the origin and the fetch of the request, which change no type of the client.
        const requestOptions = { ...options, baseURL: request.origin, fetchOptions: { ...options?.fetchOptions, customFetchImpl: request.fetch } } as Option
        return module.createAuthClient(requestOptions)
      }).catch((error: unknown) => {
        requestClients.delete(request.request)
        throw error
      })
      requestClients.set(request.request, client)
    }
    return client
  }

  function hook(name: string, args: unknown[]) {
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
  }

  function call(path: string[]): unknown {
    return new Proxy(function () {}, {
      get(_, key) {
        if (key === LOAD && !path.length) return loadForCall
        if (key === ON_LOAD && !path.length) return whenLoaded
        if (key === OPTIONS && !path.length) return knownOptions()
        if (typeof key !== "string" || key === "then" || key === "catch" || key === "finally") return undefined
        if (!path.length && /^use[A-Z]/.test(key)) return (...args: unknown[]) => hook(key, args)
        return call([...path, key])
      },
      async apply(_, __, args) {
        const client = await loadForCall()
        // SAFETY: Better Auth's client resolves every path to a callable endpoint, as it does for its own calls.
        const target = path.reduce<unknown>((node, key) => Reflect.get(Object(node), key), client) as Callable
        return target(...args)
      },
    })
  }

  // SAFETY: the proxy answers every member of Better Auth's Vue client: calls through `apply`, hooks through `hook`.
  const client = call([]) as VueAuthClient<Option>
  return client
}

function isPendingWithoutData(value: unknown): boolean {
  return typeof value === "object" && value !== null && Reflect.get(value, "isPending") === true && !Reflect.get(value, "data")
}

function runIn<T>(scope: EffectScope | undefined, run: () => T): T | undefined {
  return scope ? scope.run(run) : run()
}

interface SessionStore {
  state: Readonly<Ref<SessionState>>
  read: (query?: SessionQuery) => Promise<unknown>
  seed: (read: boolean) => void
  serverRead: () => Promise<unknown> | undefined
  clear: (loaded: object) => void
  hold: (scope: EffectScope | undefined) => void
  scope: EffectScope
  userSession?: unknown
}

const browserOwner = {}
const stores = new WeakMap<object, WeakMap<object, SessionStore>>()

function sessionStore(client: object): SessionStore {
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

function createSessionStore(client: object, app: NuxtApp | undefined, initialRead: boolean): SessionStore {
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

  function connect(loaded: object): Readonly<Ref<SessionState>> {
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

  function followSignal(loaded: object): void {
    const signal = storeAtom<SessionSignal>(loaded, "$sessionSignal")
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

  function clear(loaded: object): void {
    generation++
    reading = undefined
    clearAtom(loaded)
    state.value = settled(null)
  }

  seed(initialRead)
  if (browser) {
    const whenLoaded = Reflect.get(client, ON_LOAD) as ((run: (loaded: object) => void) => void) | undefined
    if (whenLoaded) whenLoaded(connect)
    else if (seeded && !state.value.isPending) followSignal(client)
    if (!seeded || state.value.isPending) void follow()
  }
  return { state, read, seed, serverRead, clear, hold, scope }
}

type SessionAtom = { get(): object, set(value: object): void }
type SessionSignal = { listen(listener: () => void): () => void }

function storeAtom<Atom>(loaded: object, name: string): Atom | undefined {
  const value: unknown = Reflect.get(Object(Reflect.get(Object(Reflect.get(loaded, "$store")), "atoms")), name)
  // SAFETY: an object in Better Auth's `$store.atoms` is a nanostores atom.
  return typeof value === "object" && value !== null ? value as Atom : undefined
}

function clearAtom(loaded: object): void {
  const session = storeAtom<SessionAtom>(loaded, "session")
  session?.set({ ...session.get(), data: null, error: null, isPending: false, isRefetching: false })
}

type BrowserGlobals = { window?: EventTarget, document?: EventTarget & { visibilityState?: string }, navigator?: { onLine?: boolean } }

const maxTimerDelay = 2 ** 31 - 1

const sessionChannelKey = "better-auth.message"

function wakeWhenSessionCanChange(options: BetterAuthClientOptions["sessionOptions"], seed: unknown, wake: () => void): () => void {
  const stops: Array<() => void> = []
  const { document: page, navigator, window } = globalThis as BrowserGlobals
  const wakeOnline = () => {
    if (navigator?.onLine === false && options?.refetchWhenOffline !== true) return
    wake()
  }
  const listen = (target: EventTarget | undefined, type: string, when: (event: Event) => boolean = () => true) => {
    if (typeof target?.addEventListener !== "function") return
    const listener = (event: Event) => when(event) && wakeOnline()
    target.addEventListener(type, listener)
    stops.push(() => target.removeEventListener(type, listener))
  }
  if (options?.refetchOnWindowFocus !== false) listen(page, "visibilitychange", () => page?.visibilityState === "visible")
  listen(window, "online")
  listen(window, "storage", event => Reflect.get(event, "key") === sessionChannelKey)
  const session: unknown = typeof seed === "object" && seed !== null ? Reflect.get(seed, "session") : undefined
  const expiresAt: unknown = typeof session === "object" && session !== null ? Reflect.get(session, "expiresAt") : undefined
  const times: number[] = []
  if (expiresAt instanceof Date || typeof expiresAt === "string" || typeof expiresAt === "number") times.push(new Date(expiresAt).getTime())
  if (session && options?.refetchInterval && options.refetchInterval > 0) times.push(Date.now() + options.refetchInterval * 1000)
  const at = Math.min(...times.filter(Number.isFinite))
  if (Number.isFinite(at)) {
    const timer = setTimeout(wakeOnline, Math.min(Math.max(at - Date.now(), 0), maxTimerDelay))
    stops.push(() => clearTimeout(timer))
  }
  return () => {
    for (const stop of stops) stop()
  }
}

/**
 * Better Auth's own Vue client behind one that `createAuthClient()` returned, once it has loaded. During Nuxt server
 * rendering, it is the client of the current request.
 */
export async function loadAuthClient<Client extends AuthClientLike>(client: Client): Promise<Client> {
  const load = Reflect.get(client, LOAD) as (() => Promise<Client>) | undefined
  return load ? await load() : client
}

/**
 * The options of the app's Auth client, such as Better Auth's client plugins. Export them from `app/auth.client.ts` in
 * a Nuxt app, or from `auth.client.ts` in the Vite root, and the default client, `useUserSession()`, and the Nuxt page
 * guard use them.
 */
export function defineAuthClient<Option extends BetterAuthClientOptions>(options: Option): Option {
  return options
}

declare global {
  namespace ViteHub {
    interface AuthRegistry {}
  }
}

type RegisteredClientOptions<TRegistry> = TRegistry extends { client: infer TOptions }
  ? 0 extends 1 & TOptions ? {} : TOptions extends BetterAuthClientOptions ? TOptions : {}
  : {}

type ServerPluginTableFields<TSchema, TTable extends "session" | "user"> = TSchema extends { [Key in TTable]: { fields: infer TFields extends Record<string, unknown> } }
  ? TFields
  : {}

type ServerPluginSessionEndpoints<TEndpoints> = {
  [Key in keyof TEndpoints as TEndpoints[Key] extends { options: { metadata: { CUSTOM_SESSION: boolean } } } ? Key : never]: TEndpoints[Key]
}

type ServerPluginFields<TPlugin> = TPlugin extends { id: infer Id extends string, schema?: infer Schema, endpoints?: infer Endpoints }
  ? {
      id: Id
      $InferServerPlugin: {
        endpoints: ServerPluginSessionEndpoints<Endpoints>
        schema: { session: { fields: ServerPluginTableFields<Schema, "session"> }, user: { fields: ServerPluginTableFields<Schema, "user"> } }
      }
    }
  : never

type ServerFieldsClientOptions<TAuth extends { options: { plugins?: readonly unknown[] } }> = {
  plugins: Array<ReturnType<typeof inferAdditionalFields<TAuth>> | ServerPluginFields<NonNullable<TAuth["options"]["plugins"]>[number]>>
}

type ClientOptionsPlugins<TOptions> = TOptions extends { plugins?: infer TPlugins } ? TPlugins extends readonly (infer TPlugin)[] ? TPlugin : never : never

type RegisteredServerFieldsPlugins<TRegistry> = TRegistry extends { definition: infer TDefinition extends AuthDefinition }
  ? 0 extends 1 & TDefinition ? never : ServerFieldsClientOptions<AuthFor<TDefinition>>["plugins"][number]
  : never

/**
 * The type of the default client: Better Auth's Vue client with the options of the app's `auth.client.ts`. Generated
 * declarations also register the app's Auth Definition, so `user` and `session` have the fields that the Definition
 * and its plugins add. Without them, it has the plain Better Auth fields.
 */
export type RegisteredAuthClient<TRegistry = ViteHub.AuthRegistry> = ServerFieldsClient<
  Omit<RegisteredClientOptions<TRegistry>, "plugins"> & {
    plugins: Array<ClientOptionsPlugins<RegisteredClientOptions<TRegistry>> | RegisteredServerFieldsPlugins<TRegistry>>
  }
>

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
    signOut: (options, ...fetchOptions) => signOut(client, store, options, fetchOptions) as SignOutResult<Client>,
    signUp: client.signUp,
    async stopImpersonating() {
      await client.$fetch("/admin/stop-impersonating", { method: "POST", body: {}, throw: true })
      await refresh()
    },
    user: computed(() => state.value.data?.user ?? null),
  }
}

/**
 * Calls `listener` in the browser after each `signOut()` of `useUserSession()`, once the server ended the session and
 * before the next page opens. `signOut()` waits for it. Use it to forget data of the person, such as `clearSync()`.
 * Returns a function that stops it.
 */
export function onSignOut(listener: () => unknown): () => void {
  signOutListeners.add(listener)
  return () => {
    signOutListeners.delete(listener)
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {}
}

async function signOut(client: AuthClientLike, store: SessionStore, options: { redirectTo?: string, disableRedirect?: boolean } = {}, fetchOptions: unknown[] = []): Promise<unknown> {
  const { redirectTo, fetchOptions: argumentFetchOptions, ...betterAuthOptions } = options as typeof options & { fetchOptions?: unknown }
  const callerFetchOptions: Record<string, unknown> = { ...record(fetchOptions[0]), ...record(argumentFetchOptions) }
  const callerSuccess = callerFetchOptions.onSuccess
  let succeeded: { context: unknown } | undefined
  const merged = {
    ...callerFetchOptions,
    body: { ...record(callerFetchOptions.body), disableRedirect: true },
    onSuccess(context: unknown) {
      succeeded = { context }
    },
  }
  // SAFETY: every Better Auth client has `signOut()`, which answers with a promise.
  const result = await (client.signOut as (...args: unknown[]) => Promise<unknown>)({ ...betterAuthOptions, disableRedirect: true, fetchOptions: merged })
  const answer = typeof result === "object" && result !== null && "data" in result && "error" in result ? result : { data: result, error: null }
  if (answer.error) return result
  if (!("window" in globalThis)) {
    if (typeof callerSuccess === "function" && succeeded) await callerSuccess(succeeded.context)
    return result
  }
  store.clear(await loadAuthClient(client as VueAuthClient<{}>))
  const settled = await Promise.allSettled([...signOutListeners].map(async listener => listener()))
  for (const failure of settled) {
    if (failure.status === "rejected") console.error("[vitehub] An onSignOut() listener failed.", failure.reason)
  }
  if (typeof callerSuccess === "function" && succeeded) await callerSuccess(succeeded.context)
  const location = (globalThis as { location?: { assign(url: string): void } }).location
  const data: unknown = answer.data
  if (!options.disableRedirect && typeof data === "object" && data !== null) {
    const providerPage: unknown = Reflect.get(data, "url")
    if (typeof providerPage === "string" && /^https?:\/\//i.test(providerPage)) {
      location?.assign(providerPage)
      Reflect.set(data, "redirect", true)
      return result
    }
  }
  if (bridge.signOutHandler) await bridge.signOutHandler(redirectTo)
  else if (redirectTo) location?.assign(redirectTo)
  return result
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

function abilityRefusal(state: AbilitySessionState, name: string, args: unknown[]): AbilityCheckRefusal | null | undefined {
  if (state.isPending) return undefined
  return checkAbility(abilities, state.data?.user ?? null, name, args)
}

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
