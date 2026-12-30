/*
 * What every framework entry needs around Better Auth's session atom: the state before it loads, the events after
 * which a session that the server read can be old, and how a sign-out empties the atom.
 */
import type { BetterAuthClientOptions, SessionQueryParams } from "better-auth"

export type SessionQuery = { query?: SessionQueryParams }
export type SessionState = { data: unknown, error: unknown, isPending: boolean, isRefetching: boolean, refetch: (query?: SessionQuery) => Promise<unknown> }

export function pendingState<Refetch>(refetch: Refetch): { data: null, error: null, isPending: true, isRefetching: false, refetch: Refetch } {
  return { data: null, error: null, isPending: true, isRefetching: false, refetch }
}

export function isPendingWithoutData(value: unknown): boolean {
  return typeof value === "object" && value !== null && Reflect.get(value, "isPending") === true && !Reflect.get(value, "data")
}

/** A Better Auth client, or the lazy client in front of one: both have the store that holds the session atom. */
export type StoreClient = { $store: unknown }
export type StoreAtom<Value> = { get(): Value, listen(listener: (value: Value) => void): () => void, subscribe(listener: (value: Value, old?: Value) => void): () => void }
export type SessionSignal = { listen(listener: () => void): () => void }

function atomOf(loaded: StoreClient, name: string): unknown {
  const value: unknown = Reflect.get(Object(Reflect.get(Object(loaded.$store), "atoms")), name)
  return typeof value === "object" && value !== null ? value : undefined
}

export function sessionAtomOf(loaded: StoreClient): StoreAtom<SessionState> & { set(value: SessionState): void } | undefined {
  // SAFETY: `session` in Better Auth's `$store.atoms` is the writable nanostores atom of the session query.
  return atomOf(loaded, "session") as StoreAtom<SessionState> & { set(value: SessionState): void } | undefined
}

export function sessionSignalOf(loaded: StoreClient): SessionSignal | undefined {
  // SAFETY: `$sessionSignal` in Better Auth's `$store.atoms` is a nanostores atom, which has `listen()`.
  return atomOf(loaded, "$sessionSignal") as SessionSignal | undefined
}

export function pluginAtomOf(loaded: StoreClient, name: string): StoreAtom<unknown> | undefined {
  // SAFETY: a client plugin puts nanostores atoms in `$store.atoms` under the name of its hook.
  return atomOf(loaded, name) as StoreAtom<unknown> | undefined
}

export function clearAtom(loaded: StoreClient): void {
  const session = sessionAtomOf(loaded)
  session?.set({ ...session.get(), data: null, error: null, isPending: false, isRefetching: false })
}

type BrowserGlobals = { window?: EventTarget, document?: EventTarget & { visibilityState?: string }, navigator?: { onLine?: boolean } }

const maxTimerDelay = 2 ** 31 - 1

const sessionChannelKey = "better-auth.message"

export function wakeWhenSessionCanChange(options: BetterAuthClientOptions["sessionOptions"], seed: unknown, wake: () => void): () => void {
  const stops: Array<() => void> = []
  // SAFETY: only the members that a browser has are read, and each is checked before use.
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
