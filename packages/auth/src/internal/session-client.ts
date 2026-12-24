/*
 * The session of a page for the React and Svelte entries, without a framework. One store holds the state of Better
 * Auth's session atom for one client. In the browser a client has one store. On the server a store belongs to the
 * provider of one render, so two requests never share a session, and without a provider nothing is kept.
 */
import { authClientErrorDiagnostics } from "../client-error-diagnostics.ts"
import { loadLazyAuthClient, ON_LOAD, OPTIONS } from "./lazy-client.ts"
import { clearAtom, isPendingWithoutData, pendingState, pluginAtomOf, sessionAtomOf, sessionSignalOf, wakeWhenSessionCanChange } from "./session-wake.ts"
import { signOutOf } from "./sign-out.ts"

import type { BetterAuthClientOptions } from "better-auth"
import type { AuthClient, BetterFetchError } from "better-auth/client"
import type { SessionQuery, SessionState, StoreAtom, StoreClient } from "./session-wake.ts"


/** What the session composables need from an Auth client, which every Better Auth client has. */
export type AuthClientLike = Pick<AuthClient<{}>, "$fetch" | "$store" | "getSession"> & {
  $Infer: { Session: { session: object, user: object } }
  signIn: unknown
  signOut: unknown
  signUp: unknown
}

/** A store with the contract of a Svelte store, and `listen()` for React's `useSyncExternalStore()`. */
type Listener<State> = (value: State, previous: State | undefined) => void

export interface ReadableState<State> {
  readonly value: State
  get: () => State
  listen: (listener: Listener<State>) => () => void
  subscribe: (listener: Listener<State>) => () => void
}

export interface SessionStore extends ReadableState<SessionState> {
  read: (query?: SessionQuery) => Promise<unknown>
  seed: (session: unknown) => void
  clear: (loaded: StoreClient) => void
}

function createSessionStore(client: StoreClient): SessionStore {
  const browser = "window" in globalThis
  const listeners = new Set<Listener<SessionState>>()
  const settled = (data: unknown): SessionState => ({ data, error: null, isPending: false, isRefetching: false, refetch })
  let state: SessionState = pendingState(refetch)
  let seeded = false
  let connected: StoreClient | undefined
  let hydrated = false
  let stopAtom: (() => void) | undefined
  let reads = 0
  let reading: Promise<unknown> | undefined
  let generation = 0
  let atomGeneration = 0
  let atom: StoreAtom<SessionState> | undefined
  let stopSignal: (() => void) | undefined
  let stopWaking: (() => void) | undefined

  function set(next: SessionState): void {
    const previous = state
    state = next
    for (const listener of [...listeners]) listener(next, previous)
  }

  async function refetch(query?: SessionQuery): Promise<void> {
    await read(query)
  }

  function seed(session: unknown): void {
    if (seeded || session === undefined) return
    seeded = true
    if (state.isPending) set(settled(session))
    if (browser && listeners.size && !atom && !Reflect.get(client, ON_LOAD)) followSignal(client)
    wait()
  }

  function connect(loaded: StoreClient): StoreAtom<SessionState> {
    if (atom) return atom
    stopWaking?.()
    stopWaking = undefined
    stopSignal?.()
    stopSignal = undefined
    const source = sessionAtomOf(loaded)
    if (!source) throw authClientErrorDiagnostics.AUTH_CLIENT_SESSION_MISSING()
    connected = loaded
    if (!listeners.size && !reads) return source
    const hydrateSession: unknown = Reflect.get(loaded, "hydrateSession")
    if (!hydrated && seeded && state.data && typeof hydrateSession === "function") hydrateSession.call(loaded, state.data)
    hydrated = true
    atom = source
    stopAtom = source.subscribe((value, old) => {
      if (value.isRefetching && !old?.isRefetching) atomGeneration = generation
      if (atomGeneration !== generation) {
        if (!value.isRefetching && value.data) clearAtom(loaded)
        return
      }
      if (!state.isPending && isPendingWithoutData(value)) return
      set(value)
    })
    return source
  }

  function followSignal(loaded: StoreClient): void {
    const signal = sessionSignalOf(loaded)
    if (!signal) {
      connect(loaded)
      return
    }
    stopSignal = signal.listen(() => void connect(loaded))
  }

  async function follow(): Promise<StoreAtom<SessionState>> {
    return atom ?? connect(await loadLazyAuthClient(client))
  }

  function wait(): void {
    if (!browser || atom || stopWaking || !listeners.size || !seeded || state.isPending) return
    // SAFETY: a lazy client answers `OPTIONS` with the options that `createAuthClient()` got.
    const options = Reflect.get(client, OPTIONS) as BetterAuthClientOptions | undefined
    stopWaking = wakeWhenSessionCanChange(options?.sessionOptions, state.data, () => {
      void follow().catch(() => undefined)
    })
  }

  function listen(listener: Listener<SessionState>): () => void {
    const own: Listener<SessionState> = (value, previous) => listener(value, previous)
    listeners.add(own)
    if (browser && listeners.size === 1 && !atom) {
      if (connected) connect(connected)
      else if (!seeded || state.isPending) void follow().catch(() => undefined)
      else if (!Reflect.get(client, ON_LOAD)) followSignal(client)
    }
    wait()
    return () => {
      listeners.delete(own)
      disconnect()
    }
  }

  function disconnect(): void {
    if (listeners.size || reads) return
    stopWaking?.()
    stopWaking = undefined
    stopSignal?.()
    stopSignal = undefined
    stopAtom?.()
    stopAtom = undefined
    atom = undefined
  }

  async function fetchSession(query?: SessionQuery): Promise<unknown> {
    reads++
    try {
      return await readSession(query)
    }
    finally {
      reads--
      disconnect()
    }
  }

  async function readSession(query?: SessionQuery): Promise<unknown> {
    if (!browser) return state.data
    const followed = await follow()
    await followed.get().refetch(query)
    if (followed.get().isRefetching) {
      await new Promise<void>((resolve) => {
        const stop = followed.listen((value) => {
          if (value.isRefetching) return
          stop()
          resolve()
        })
      })
    }
    return state.data ?? null
  }

  function share(read: Promise<unknown>): Promise<unknown> {
    const shared: Promise<unknown> = read.finally(() => {
      if (reading === shared) reading = undefined
    })
    return shared
  }

  function read(query?: SessionQuery): Promise<unknown> {
    if (query) return fetchSession(query)
    return reading ??= share(fetchSession())
  }

  function clear(loaded: StoreClient): void {
    generation++
    reading = undefined
    clearAtom(loaded)
    set(settled(null))
  }

  if (browser) {
    // SAFETY: a lazy client answers `ON_LOAD` with a function that calls back with Better Auth's client.
    const whenLoaded = Reflect.get(client, ON_LOAD) as ((run: (loaded: StoreClient) => void) => void) | undefined
    whenLoaded?.(connect)
  }
  return {
    get value() { return state },
    get: () => state,
    listen,
    subscribe(listener) {
      listener(state, undefined)
      return listen(listener)
    },
    read,
    seed,
    clear,
  }
}

/** What a provider gives its descendants: the client, the session that the server read, and the stores of its render. */
export interface ProvidedAuth {
  client: StoreClient
  session: unknown
  stores: WeakMap<object, SessionStore>
}

export function provideAuth(client: StoreClient, session: unknown): ProvidedAuth {
  return { client, session, stores: new WeakMap() }
}

const browserStores = new WeakMap<object, SessionStore>()

export function sessionStoreOf(client: StoreClient, provided: ProvidedAuth | undefined): SessionStore {
  const stores = "window" in globalThis ? browserStores : provided?.stores
  let store = stores?.get(client)
  if (!store) {
    store = createSessionStore(client)
    stores?.set(client, store)
  }
  if (provided?.client === client) store.seed(provided.session)
  return store
}

type ClientSession<Client extends AuthClientLike> = Client["$Infer"]["Session"]
type ClientSignOut<Client extends AuthClientLike> = Extract<Client["signOut"], (...args: never) => unknown>
type SignOutParameters<Client extends AuthClientLike> = Parameters<ClientSignOut<Client>>

/** The options of `signOut()` from `useUserSession()`: the options of Better Auth's `signOut()`, and `redirectTo`. */
export type SignOutOptions<Client extends AuthClientLike> = NonNullable<SignOutParameters<Client>[0]> & {
  /** The page to open after the sign-out. */
  redirectTo?: string
}

/** The session of a client at one moment, with its actions. The actions are the same functions in every snapshot. */
export interface UserSessionSnapshot<Client extends AuthClientLike> {
  /** The Auth client of this session, with the endpoints of its client plugins, such as `client.admin.listUsers()`. */
  client: Client
  data: ClientSession<Client> | null
  error: BetterFetchError | null
  /** The id of the administrator who opened this session as `user`, or `null`. Better Auth's admin plugin sets it. */
  impersonatedBy: string | null
  loggedIn: boolean
  pending: boolean
  /** `true` once the session was read. It stays `true` while a later read runs, and after a read that failed. */
  ready: boolean
  /**
   * Reads the session again, updates every component, and returns the session, or `null` without one. Callers at the
   * same time share one read. On the server, it returns the session that the page passed to the provider.
   */
  refresh: () => Promise<ClientSession<Client> | null>
  session: ClientSession<Client>["session"] | null
  signIn: Client["signIn"]
  /**
   * Signs out with Better Auth, sets the session to `null` at once, waits for the `onSignOut()` listeners, then opens
   * the provider's sign-out page, such as for OpenID Connect logout, or else `redirectTo`. Returns Better Auth's
   * result. When the sign-out fails, the session and the page stay.
   */
  signOut: (options?: SignOutOptions<Client>, fetchOptions?: SignOutParameters<Client>[1]) => ReturnType<ClientSignOut<Client>>
  signUp: Client["signUp"]
  /** End the impersonation session and restore the administrator's own session. */
  stopImpersonating: () => Promise<void>
  user: ClientSession<Client>["user"] | null
}

const snapshots = new WeakMap<SessionStore, UserSessionSnapshot<AuthClientLike>>()

/** The snapshot of the store's current state. It is the same object until the state changes. */
export function userSessionSnapshot<Client extends AuthClientLike>(client: Client, store: SessionStore): UserSessionSnapshot<Client> {
  const state = store.get()
  const last = snapshots.get(store)
  // SAFETY: a store belongs to one client, so its snapshot has the types of that client.
  if (last && last.data === state.data && last.error === state.error && last.pending === (state.isPending || state.isRefetching) && last.ready === !state.isPending) return last as UserSessionSnapshot<Client>
  // SAFETY: the store holds the state of Better Auth's session atom for this client.
  const { data, error } = state as { data: ClientSession<Client> | null, error: BetterFetchError | null }
  const impersonatedBy: unknown = data?.session ? Reflect.get(data.session, "impersonatedBy") : undefined
  // SAFETY: `read()` returns the session of this client, or `null`.
  const refresh = last?.refresh as UserSessionSnapshot<Client>["refresh"] | undefined ?? (() => store.read() as Promise<ClientSession<Client> | null>)
  const next: UserSessionSnapshot<Client> = {
    client,
    data,
    error,
    impersonatedBy: typeof impersonatedBy === "string" && impersonatedBy ? impersonatedBy : null,
    loggedIn: Boolean(data?.session && data.user),
    pending: state.isPending || state.isRefetching,
    ready: !state.isPending,
    refresh,
    session: data?.session ?? null,
    signIn: client.signIn,
    // SAFETY: `signOutOf()` returns the result of this client's own `signOut()`.
    signOut: last?.signOut as UserSessionSnapshot<Client>["signOut"] | undefined ?? ((options, ...fetchOptions) => signOutOf(client, store.clear, options, fetchOptions) as ReturnType<ClientSignOut<Client>>),
    signUp: client.signUp,
    stopImpersonating: last?.stopImpersonating ?? (async () => {
      await client.$fetch("/admin/stop-impersonating", { method: "POST", body: {}, throw: true })
      await refresh()
    }),
    user: data?.user ?? null,
  }
  snapshots.set(store, next)
  return next
}

const pluginAtoms = new WeakMap<object, Map<string, ReadableState<unknown>>>()

/**
 * The state of a hook of a client plugin, such as `useActiveOrganization()`: pending until Better Auth has loaded,
 * which starts in the browser when something first listens.
 */
export function pluginHookState(client: StoreClient, load: () => Promise<StoreClient>, name: string): ReadableState<unknown> {
  let byName = pluginAtoms.get(client)
  if (!byName) pluginAtoms.set(client, byName = new Map())
  let atom = byName.get(name)
  if (atom) return atom
  const listeners = new Set<Listener<unknown>>()
  let source: StoreAtom<unknown> | undefined
  let started = false
  let stop: (() => void) | undefined
  const refetch = async (...query: unknown[]) => {
    await load()
    const refetchSource: unknown = Reflect.get(Object(source?.get()), "refetch")
    return typeof refetchSource === "function" ? refetchSource(...query) : undefined
  }
  let state: unknown = pendingState(refetch)
  const listen = (listener: Listener<unknown>) => {
    const own: Listener<unknown> = (value, previous) => listener(value, previous)
    listeners.add(own)
    if ("window" in globalThis && !started) {
      started = true
      void load().then((loaded) => {
        source = pluginAtomOf(loaded, name[3]!.toLowerCase() + name.slice(4))
        if (!listeners.size) {
          started = false
          return
        }
        stop = source?.subscribe((value) => {
          const previous = state
          state = value
          for (const each of [...listeners]) each(value, previous)
        })
      }).catch(() => {
        started = false
      })
    }
    return () => {
      listeners.delete(own)
      if (listeners.size || !stop) return
      stop()
      stop = undefined
      started = false
    }
  }
  atom = {
    get value() { return state },
    get: () => state,
    listen,
    subscribe(listener) {
      listener(state, undefined)
      return listen(listener)
    },
  }
  byName.set(name, atom)
  return atom
}
