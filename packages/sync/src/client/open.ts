import { syncErrors } from "../errors.ts"
import { syncLiveRoute, syncRoute } from "../protocol.ts"
import { knownAccount, setKnownUser, syncIdentity } from "./account.ts"
import { createBrowserEnvironment, postClear } from "./environment.ts"
import { createIndexedDBStorage } from "./indexeddb.ts"
import { createSyncLive } from "./live.ts"
import { createMemoryStorage } from "./storage.ts"
import { actionCalls, createSyncStore } from "./store.ts"
import { whereKey } from "./view.ts"

import type { SyncRow, SyncValues } from "../protocol.ts"
import type { SyncLive } from "./live.ts"
import type { SyncStorage } from "./storage.ts"
import type { SyncOptimisticAction, SyncPage, SyncStoreWithReset } from "./store.ts"
import type { InspectSyncOutboxOptions, SyncOptions, SyncOutboxEntry, SyncOutboxInspection, SyncState, SyncStore } from "./types.ts"
import type { SyncActionsOf, SyncName, SyncRowOf, SyncSubsetOf } from "../types.ts"

declare const __VITEHUB_APP_BASE_URL__: string | undefined

const storedRoutePrefix = "/api/_vitehub/sync"

interface SharedStore {
  store: SyncStoreWithReset<SyncRow>
  storage: SyncStorage
  users: number
}

const shared = new Map<string, SharedStore>()
const draining = new Map<SyncStoreWithReset<SyncRow>, string>()
let memoryStorage: SyncStorage | undefined
let indexedDBStorage: SyncStorage | undefined
const senders = new Map<SyncStorage, Map<string, typeof fetch>>()
const streams = new Map<typeof fetch, Map<string, SyncLive>>()
const defaultFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)
const page: SyncPage = { stores: new Set(), version: 0 }

const idleState: SyncState<never> = Object.freeze({ rows: Object.freeze([]), status: "idle", complete: false, error: null, queued: 0, failures: Object.freeze([]), persisted: false, live: false })

function isBrowser(): boolean {
  return typeof window !== "undefined"
}

function memory(): SyncStorage {
  return memoryStorage ??= createMemoryStorage()
}

function storageFor(persist: boolean): SyncStorage {
  if (!persist || typeof indexedDB === "undefined") return memory()
  return indexedDBStorage ??= createIndexedDBStorage(memory)
}

function baseOf(baseURL: string | undefined): string {
  const base = baseURL ?? (typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_APP_BASE_URL__)
  return base.replace(/\/+$/, "")
}

function liveOf(baseURL: string | undefined, fetch: typeof globalThis.fetch): SyncLive {
  const url = `${baseOf(baseURL)}${syncLiveRoute}`
  let byRoute = streams.get(fetch)
  if (!byRoute) streams.set(fetch, byRoute = new Map())
  let live = byRoute.get(url)
  if (!live) byRoute.set(url, live = createSyncLive({ url, fetch, environment: createBrowserEnvironment() }))
  return live
}

function parseStoredId(id: string): { base: string, name: string, route: string, url: string, where: SyncValues } {
  const split = id.indexOf("?")
  const storedRoute = split < 0 ? id : id.slice(0, split)
  const nameStart = storedRoute.lastIndexOf("/")
  const name = storedRoute.slice(nameStart + 1)
  const prefix = storedRoute.slice(0, nameStart)
  const base = prefix.endsWith(storedRoutePrefix)
    ? prefix.slice(0, -storedRoutePrefix.length)
    : prefix.endsWith(syncLiveRoute)
      ? prefix.slice(0, -syncLiveRoute.length)
      : ""
  const route = `${base}${syncLiveRoute}/${name}`
  const url = prefix.endsWith(storedRoutePrefix) ? route : storedRoute
  const where: unknown = split < 0 ? {} : JSON.parse(id.slice(split + 1))
  // SAFETY: `whereKey()` wrote the subset as a JSON object of column values.
  return { base, name, route, url, where: where as SyncValues }
}

async function sendStored(storage: SyncStorage, onlyBase?: string): Promise<void> {
  const byBase = senders.get(storage)
  if (!byBase) return
  const ids = await storage.queuedIds().catch(() => [])
  for (const id of ids) {
    if (shared.has(id) || [...draining.values()].includes(id)) continue
    const { base, name, url, where } = parseStoredId(id)
    if (onlyBase !== undefined && base !== onlyBase) continue
    const sender = byBase.get(base)
    if (!sender) continue
    const store = createSyncStore<SyncRow>(name, {
      url,
      id,
      where,
      fetch: sender,
      storage,
      environment: createBrowserEnvironment(),
      interval: false,
      onStop: () => draining.delete(store),
    })
    draining.set(store, id)
    store.destroy()
  }
}

function startSending(storage: SyncStorage, base: string, fetch: typeof globalThis.fetch): void {
  if (!senders.size) {
    window.addEventListener("online", () => {
      for (const known of senders.keys()) void sendStored(known)
    })
  }
  let byBase = senders.get(storage)
  if (!byBase) senders.set(storage, byBase = new Map())
  const first = !byBase.has(base)
  byBase.set(base, fetch)
  if (first) void sendStored(storage, base)
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The owning openSync call supplies registry types; this SSR store returns no rows or action results.
function createIdleStore<TRow, TArgs>(): SyncStore<TRow, TArgs> {
  const browserOnly = () => {
    throw syncErrors.SYNC_BROWSER_ONLY()
  }
  return {
    getState: () => idleState,
    subscribe: () => () => undefined,
    get: () => undefined,
    pending: () => false,
    insert: browserOnly,
    update: browserOnly,
    delete: browserOnly,
    actions: actionCalls(browserOnly),
    refresh: async () => undefined,
    retry: browserOnly,
    dismiss: () => undefined,
    destroy: () => undefined,
  }
}

/** `createSync()` without the check of the `where` columns, for callers that checked them, such as `useSync()`. */
function openSync<TName extends SyncName>(name: TName, options: SyncOptions<SyncRowOf<TName>, SyncActionsOf<TName>, SyncSubsetOf<TName>>): SyncStore<SyncRowOf<TName>, SyncActionsOf<TName>> {
  if (!isBrowser()) return createIdleStore()
  const base = baseOf(options.baseURL)
  const route = syncRoute(name)
  const url = `${base}${route}`
  const storedRoute = `${base}${storedRoutePrefix}${route.slice(syncLiveRoute.length)}`
  const where: Record<string, unknown> = { ...options.where }
  const subset = whereKey(where)
  const sharedKey = subset ? `${storedRoute}?${subset}` : storedRoute
  // SAFETY: each optimistic function takes the arguments of its action, which arrive as the same JSON value.
  const actions = options.actions as Record<string, SyncOptimisticAction | undefined> | undefined
  let entry = shared.get(sharedKey)
  if (!entry) {
    const fetch = options.fetch ?? defaultFetch
    const storage = storageFor(options.persist !== false)
    entry = {
      storage,
      store: createSyncStore<SyncRow>(name, {
        url,
        id: sharedKey,
        where,
        ...(actions ? { actions } : {}),
        fetch,
        storage,
        environment: createBrowserEnvironment(),
        live: liveOf(options.baseURL, fetch),
        interval: options.interval ?? 30_000,
        page,
        onStop: () => {
          if (entry) draining.delete(entry.store)
        },
      }),
      users: 0,
    }
    shared.set(sharedKey, entry)
    startSending(storage, base, fetch)
  }
  else if (actions) {
    entry.store.addActions(actions)
  }
  entry.users++
  const { store } = entry
  const owned = new Set<() => void>()
  let open = true
  const check = () => {
    if (!open) throw syncErrors.SYNC_STORE_DESTROYED({ name })
  }
  // SAFETY: the rows of the route are the JSON rows of its table, which `SyncRowOf` names, and its actions take the
  // arguments that `SyncActionsOf` names.
  return {
    getState: store.getState,
    subscribe(listener) {
      const stop = store.subscribe(listener)
      owned.add(stop)
      return () => {
        stop()
        owned.delete(stop)
      }
    },
    get: store.get,
    pending: store.pending,
    insert: value => (check(), store.insert(value)),
    update: (key, patch) => (check(), store.update(key, patch)),
    delete: key => (check(), store.delete(key)),
    actions: actionCalls((action, args) => (check(), store.actions[action]!(args))),
    refresh: store.refresh,
    retry: failure => (check(), store.retry(failure)),
    dismiss: failure => (check(), store.dismiss(failure)),
    destroy() {
      if (!open) return
      open = false
      for (const stop of owned) stop()
      owned.clear()
      if (--entry.users > 0) return
      shared.delete(sharedKey)
      draining.set(store, sharedKey)
      store.destroy()
    },
  } as SyncStore<SyncRowOf<TName>, SyncActionsOf<TName>>
}

/** Options of `clearSync()`. */
interface ClearSyncOptions {
  /**
   * Keeps the queued writes of each account, so writes that a person made offline go out when that person signs in
   * again. They stay hidden from other accounts, as writes of another account always are. A write made before the first
   * pull belongs to the user that `setSyncUser()` named, and goes when no user was named. Default `false`.
   */
  keepWrites?: boolean
}

/**
 * Forgets every Sync row and queued write in this browser, in every tab, also the writes that wait for another
 * account. Call it on sign-out, so the next person on the device does not see them. Writes that wait reject with
 * `SYNC_CLEARED`. With `keepWrites: true`, the writes of each account stay queued, and their promises stay pending.
 * Active stores stay paused until an explicit `refresh()` after the identity transition.
 * @experimental
 */
async function clearSync(options: ClearSyncOptions = {}): Promise<void> {
  if (!isBrowser()) return
  setKnownUser(null)
  const keepWrites = options.keepWrites === true
  for (const { store } of shared.values()) store.forget(keepWrites)
  for (const store of draining.keys()) store.forget(keepWrites)
  await Promise.all([memoryStorage?.clear({ keepWrites }), indexedDBStorage?.clear({ keepWrites })])
  postClear(keepWrites)
}

/**
 * Names the signed-in user (`user.id`), or `null` after a sign-out. A write queued before the first pull waits for
 * a pull from that user to establish its Sync account. With ViteHub Auth, use the Auth user ID; Nuxt names it for you.
 * @experimental
 */
function setSyncUser(userId: string | null): void {
  if (!isBrowser()) return
  if (setKnownUser(userId) && userId !== null) {
    for (const storage of senders.keys()) void sendStored(storage)
  }
}

interface OutboxCursor {
  seq: number
  writeId: string
}

function encodeOutboxCursor(item: OutboxCursor): string {
  return JSON.stringify([item.seq, item.writeId])
}

function decodeOutboxCursor(cursor: string | undefined): OutboxCursor | undefined {
  if (!cursor) return undefined
  try {
    const parsed: unknown = JSON.parse(cursor)
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "number" && Number.isSafeInteger(parsed[0]) && typeof parsed[1] === "string") {
      return { seq: parsed[0], writeId: parsed[1] }
    }
    return undefined
  }
  catch {
    return undefined
  }
}

function compareOutboxKey(left: OutboxCursor, right: OutboxCursor): number {
  if (left.seq !== right.seq) return left.seq - right.seq
  return left.writeId === right.writeId ? 0 : left.writeId < right.writeId ? -1 : 1
}

async function* outboxBackends(persist: boolean | undefined) {
  if (persist !== false && typeof indexedDB !== "undefined") {
    const storage = storageFor(true)
    const ids = await storage.queuedIds().catch(() => [])
    if (storage.persisted) yield { storage, ids }
    else {
      if (persist !== true && memoryStorage) yield { storage: memoryStorage, ids }
      return
    }
  }
  if (persist !== true && memoryStorage) {
    yield { storage: memoryStorage, ids: await memoryStorage.queuedIds() }
  }
}

/**
 * Lists queued and failed Sync writes without exposing row payloads, subset values, or action arguments. A write
 * needs a pull from an open store that confirms the current account, or an owner set by `setSyncUser()` before its
 * first pull. Filter by `baseURL` and paginate with `cursor` and `limit`. On the server it returns an empty page.
 * @experimental
 */
async function inspectSyncOutbox(options: InspectSyncOutboxOptions = {}): Promise<SyncOutboxInspection> {
  const identity = syncIdentity()
  if (!isBrowser() || identity.account === null) return { entries: [], cursor: null }
  const now = options.now ?? Date.now()
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 100), 1), 500)
  const targetBase = options.baseURL === undefined ? undefined : baseOf(options.baseURL)
  const after = decodeOutboxCursor(options.cursor)
  const known = knownAccount()
  const items: { key: OutboxCursor, entry: SyncOutboxEntry }[] = []

  for await (const { storage, ids } of outboxBackends(options.persist)) {
    for (const id of ids) {
      const { base, route } = parseStoredId(id)
      if (targetBase !== undefined && base !== targetBase) continue
      const { writes } = await storage.readQueue(id)
      const active = shared.get(id)
      const store = active && (active.storage === storage || (!active.storage.persisted && storage === memoryStorage)) ? active.store : undefined
      const state = store?.outboxState()
      const start = items.length
      for (const write of writes) {
        if (write.account === null || (write.account !== state?.verifiedAccount && write.account !== known)) continue
        const key: OutboxCursor = { seq: write.seq, writeId: write.id }
        if (after && compareOutboxKey(key, after) <= 0) continue
        const lastError = write.error
          ? { code: write.error.code, message: "Sync write failed." }
          : state?.errorCode
            ? { code: state.errorCode, message: "Sync could not continue." }
            : null
        items.push({
          key,
          entry: {
            route,
            writeId: write.id,
            ageMs: write.createdAt === undefined ? 0 : Math.max(0, now - write.createdAt),
            status: write.error ? "failed" : "queued",
            lastError,
          },
        })
        if (items.length - start > limit) break
      }
    }
  }

  if (identity !== syncIdentity()) return { entries: [], cursor: null }
  items.sort((left, right) => compareOutboxKey(left.key, right.key))
  const pageItems = items.slice(0, limit)
  const hasMore = items.length > limit
  const last = pageItems.at(-1)
  return {
    entries: pageItems.map(item => item.entry),
    cursor: hasMore && last ? encodeOutboxCursor(last.key) : null,
  }
}

export { clearSync, inspectSyncOutbox, openSync, setSyncUser }
export type { ClearSyncOptions }
