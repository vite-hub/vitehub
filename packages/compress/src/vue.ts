/**
 * Contract: Vue composable for compressed URL query and hash state. Discovers Vue Router via
 * the active instance without importing `vue-router`, falls back to browser `location`/`history`,
 * and stays read-only on the server.
 */
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { getCurrentInstance, onScopeDispose, ref, toRaw, watch } from "vue"

import type { Ref } from "vue"

import { compressErrors } from "./errors.ts"
import { decodeUrlState } from "./url.ts"
import { encodeUrlStateJson } from "./url-encode.ts"

export { decodeUrlState, encodeUrlState } from "./url.ts"

const DEFAULT_DEBOUNCE_MS = 300

interface UrlStateRoute {
  fullPath?: string
  hash?: string
  matched?: readonly unknown[]
  path?: string
  query?: Record<string, unknown>
}

interface UrlStateRouter {
  currentRoute: { value: UrlStateRoute }
  isReady?: () => Promise<void>
  options?: { history?: UrlStateRouterHistory }
  resolve?: (to: { hash: string, query: Record<string, unknown> }) => { fullPath: string }
  push: (to: string | { hash: string, query: Record<string, unknown> }) => unknown
  replace: (to: string | { hash: string, query: Record<string, unknown> }) => unknown
}

interface UrlStateRouterHistory {
  push: (to: string, data?: unknown) => void
  replace: (to: string, data?: unknown) => void
}

const routerWrites = new WeakMap<UrlStateRouter, Promise<void>>()

export interface UseUrlStateOptions<T> {
  /** Milliseconds to wait after the last change before writing to the URL. Defaults to `300`. */
  debounce?: number
  /** Store state in the URL hash (`#key=...`) instead of the query string (`?key=...`). Defaults to `false`. */
  hash?: boolean
  /** Update the URL by replacing the current history entry or pushing a new one. Defaults to `"replace"`. */
  history?: "push" | "replace"
  /**
   * Reads a parameter that `decodeUrlState` cannot, such as one an older version of the app wrote.
   * Return the value, or `undefined` to fall back to `initial`; a throw counts as `undefined`.
   * On load, a migrated value that passes `schema` is written back in the compressed format.
   */
  migrate?: (raw: string) => unknown
  /** Synchronous Standard Schema used to validate and narrow the decoded value. */
  schema?: StandardSchemaV1<unknown, T>
}

interface BrowserLocation {
  hash: string
  href: string
  pathname: string
  search: string
}

interface BrowserHistory {
  pushState: (data: unknown, unused: string, url?: string | URL | null) => void
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void
  state: unknown
}

interface BrowserWindow {
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
}

interface BrowserGlobalThis {
  history?: BrowserHistory
  location?: BrowserLocation
  window?: BrowserWindow
}

function browserGlobals(): BrowserGlobalThis {
  // SAFETY: browser runtimes expose window, location, and history on globalThis; they are undefined on the server.
  return globalThis as BrowserGlobalThis
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === "object" || typeof value === "function") && "then" in value && typeof value.then === "function"
}

function isBrowser(): boolean {
  return browserGlobals().window !== undefined
}

function getRouter(): UrlStateRouter | undefined {
  // SAFETY: Vue Router attaches `$router` on app globalProperties with `currentRoute`, `replace`, and `push`.
  const candidate = getCurrentInstance()?.appContext.config.globalProperties.$router as UrlStateRouter | undefined
  if (!candidate || typeof candidate !== "object" || !candidate.currentRoute || typeof candidate.replace !== "function" || typeof candidate.push !== "function") {
    return undefined
  }
  return candidate
}

function routePath(route: UrlStateRoute): string {
  if (typeof route.path === "string" && route.path.length > 0) return route.path
  if (typeof route.fullPath === "string" && route.fullPath.length > 0) {
    const end = route.fullPath.search(/[?#]/)
    return end === -1 ? route.fullPath : route.fullPath.slice(0, end)
  }
  return ""
}

function stripHash(hash: string | undefined): string {
  return hash?.startsWith("#") ? hash.slice(1) : hash ?? ""
}

function readHashParam(hash: string | undefined, key: string): string | undefined {
  const raw = stripHash(hash)
  return raw ? new URLSearchParams(raw).get(key) ?? undefined : undefined
}

function readQueryParam(query: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = query?.[key]
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === "string") return entry
    }
  }
  return undefined
}

function readRawFromRoute(route: UrlStateRoute, key: string, useHash: boolean): string | undefined {
  return useHash ? readHashParam(routeHash(route), key) : readQueryParam(route.query, key)
}

function routeHash(route: UrlStateRoute): string {
  const index = route.fullPath?.indexOf("#") ?? -1
  return index < 0 ? route.hash ?? "" : route.fullPath?.slice(index) ?? ""
}

async function replaceEncodedRoute(router: UrlStateRouter, to: string) {
  const history = router.options?.history
  if (!history) return router.replace(to)
  const push = history.push
  const preserveEncoding: UrlStateRouterHistory["push"] = (target, data) => {
    if (target === to) history.replace(target, data)
    else push.call(history, target, data)
  }
  history.push = preserveEncoding
  try {
    return await router.push(to)
  }
  finally {
    if (history.push === preserveEncoding) history.push = push
  }
}

function readRawFromLocation(key: string, useHash: boolean): string | undefined {
  const { location } = browserGlobals()
  if (!location) return undefined
  if (useHash) return readHashParam(location.hash, key)
  return new URLSearchParams(location.search).get(key) ?? undefined
}

function updateHashString(currentHash: string | undefined, key: string, encoded: string | undefined): string {
  const params = new URLSearchParams(stripHash(currentHash))
  if (encoded === undefined) params.delete(key)
  else params.set(key, encoded)
  const serialized = params.toString()
  return serialized ? `#${serialized}` : ""
}

function migrateRaw(raw: string | undefined, migrate: ((raw: string) => unknown) | undefined): unknown {
  if (raw === undefined || !migrate) return undefined
  try {
    return migrate(raw)
  }
  catch {
    return undefined
  }
}

/** Binds a reactive ref to a compressed URL query or hash parameter. */
export function useUrlState<T>(
  key: string,
  initial: NoInfer<T>,
  options: UseUrlStateOptions<T> & { schema: StandardSchemaV1<unknown, T> },
): Ref<T>
export function useUrlState<T>(key: string, initial: T, options?: UseUrlStateOptions<T>): Ref<T>
export function useUrlState<T>(key: string, initial: T, options?: UseUrlStateOptions<T>): Ref<T> {
  const useHash = options?.hash ?? false
  const historyMode = options?.history ?? "replace"
  const debounceMs = options?.debounce ?? DEFAULT_DEBOUNCE_MS
  const schema = options?.schema
  const migrate = options?.migrate

  const initialSnapshot = structuredClone(toRaw(initial))
  const initialJson = JSON.stringify(initialSnapshot)
  const cloneInitial = (): T => structuredClone(initialSnapshot)

  const router = getRouter()
  const initialRaw = router
    ? readRawFromRoute(router.currentRoute.value, key, useHash)
    : readRawFromLocation(key, useHash)

  function readState(raw: string | undefined): { value: T, migrated: boolean } {
    const decoded = decodeUrlState(raw)
    const candidate = decoded === undefined ? migrateRaw(raw, migrate) : decoded
    if (candidate === undefined) return { value: cloneInitial(), migrated: false }
    const migrated = decoded === undefined
    if (schema) {
      const result = schema["~standard"].validate(candidate)
      if (isThenable(result)) throw compressErrors.COMPRESS_URL_SCHEMA_ASYNC({ key })
      if (result.issues !== undefined) return { value: cloneInitial(), migrated: false }
      return { value: result.value, migrated }
    }
    // SAFETY: without a schema, the decoded JSON value is assumed to match the caller's T.
    return { value: candidate as T, migrated }
  }

  const initialRead = readState(initialRaw)
  // SAFETY: Ref<T> preserves the caller's T without Vue UnwrapRef narrowing on generic T.
  const state = ref(initialRead.value) as Ref<T>

  if (!isBrowser()) return state

  let syncedJson = JSON.stringify(state.value)
  let disposed = false
  let canRewriteMigration = !router?.isReady
  let timer: ReturnType<typeof setTimeout> | undefined
  let writeVersion = 0
  let writing: { raw: string | undefined } | undefined

  let boundPath: string | undefined = router
    ? (Array.isArray(router.currentRoute.value.matched)
        ? (router.currentRoute.value.matched.length === 0 ? undefined : routePath(router.currentRoute.value))
        : (routePath(router.currentRoute.value) || undefined))
    : browserGlobals().location?.pathname

  function clearPendingWrite(): void {
    writeVersion++
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  function currentPath(): string | undefined {
    if (router) return routePath(router.currentRoute.value)
    return browserGlobals().location?.pathname
  }

  function currentRaw(): string | undefined {
    return router
      ? readRawFromRoute(router.currentRoute.value, key, useHash)
      : readRawFromLocation(key, useHash)
  }

  function queueWrite(write: () => Promise<void>): void {
    if (!router) {
      void write()
      return
    }
    const next = (routerWrites.get(router) ?? Promise.resolve()).then(write)
    routerWrites.set(router, next)
    void next.catch((error: unknown) => console.error(error)).finally(() => {
      if (routerWrites.get(router) === next) routerWrites.delete(router)
    })
  }

  function rewriteMigrated(raw: string | undefined, json: string | undefined): void {
    const path = currentPath()
    queueWrite(async () => {
      if (disposed || currentPath() !== path || currentRaw() !== raw || JSON.stringify(state.value) !== json) return
      await writeToUrl(true)
    })
  }

  function syncFromUrl(): void {
    if (disposed) return
    const path = currentPath()
    if (boundPath === undefined && router && Array.isArray(router.currentRoute.value.matched) && router.currentRoute.value.matched.length > 0) {
      boundPath = path
    }
    if (boundPath !== undefined && path !== boundPath) {
      clearPendingWrite()
      return
    }
    clearPendingWrite()
    const raw = currentRaw()
    const incoming = readState(raw)
    const incomingJson = JSON.stringify(incoming.value)
    syncedJson = incomingJson
    if (incomingJson !== JSON.stringify(state.value)) {
      state.value = incoming.value
    }
    if (incoming.migrated && canRewriteMigration) rewriteMigrated(raw, incomingJson)
  }

  async function writeToUrl(rewriteMigration = false): Promise<void> {
    if (disposed) return
    const value = state.value
    let currentJson: string | undefined
    try {
      currentJson = JSON.stringify(value)
    }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw compressErrors.COMPRESS_URL_STATE_UNSERIALIZABLE({ reason })
    }
    if (!rewriteMigration && currentJson === syncedJson) return
    if (rewriteMigration && currentJson === undefined) return
    const encoded = !rewriteMigration && currentJson === initialJson
      ? undefined
      : currentJson === undefined
        ? (() => { throw compressErrors.COMPRESS_URL_STATE_UNSERIALIZABLE({ reason: "value is not JSON-serializable" }) })()
        : encodeUrlStateJson(currentJson)
    const mode = rewriteMigration ? "replace" : historyMode

    if (router) {
      if (!rewriteMigration && router.isReady) {
        try {
          await router.isReady()
        }
        catch {
          return
        }
      }
      if (disposed) return
      const route = router.currentRoute.value
      const path = routePath(route)
      if (boundPath === undefined) boundPath = path
      else if (path !== boundPath) return

      const currentHash = routeHash(route)
      const currentQuery = route.query ?? {}
      let nextQuery = currentQuery
      let nextHash = currentHash
      syncedJson = currentJson
      if (useHash) {
        nextHash = updateHashString(currentHash, key, encoded)
        if (nextHash === currentHash) return
      }
      else {
        const currentParam = readQueryParam(currentQuery, key)
        if (encoded === undefined ? !(key in currentQuery) : currentParam === encoded) return
        nextQuery = { ...currentQuery }
        if (encoded === undefined) delete nextQuery[key]
        else nextQuery[key] = encoded
      }
      writing = { raw: encoded }
      try {
        const to = router.resolve
          ? `${useHash && route.fullPath ? route.fullPath.split("#", 1)[0] : router.resolve({ query: nextQuery, hash: "" }).fullPath}${nextHash}`
          : { query: nextQuery, hash: nextHash }
        if (typeof to === "string" && mode === "replace" && nextHash.includes("%")) {
          await replaceEncodedRoute(router, to)
        }
        else await router[mode](to)
      }
      catch {
        return
      }
      finally {
        writing = undefined
      }
      return
    }

    const { history, location } = browserGlobals()
    if (!location || !history) return
    const path = location.pathname
    if (boundPath !== undefined && path !== boundPath) return
    const url = new URL(location.href)
    if (useHash) {
      url.hash = updateHashString(url.hash, key, encoded)
    }
    else if (encoded === undefined) {
      url.searchParams.delete(key)
    }
    else {
      url.searchParams.set(key, encoded)
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`
    const currentUrl = `${location.pathname}${location.search}${location.hash}`
    syncedJson = currentJson
    if (nextUrl === currentUrl) return
    history[mode === "push" ? "pushState" : "replaceState"](history.state, "", nextUrl)
  }

  watch(
    state,
    () => {
      if (disposed) return
      clearPendingWrite()
      const version = writeVersion
      timer = setTimeout(() => {
        timer = undefined
        queueWrite(async () => {
          if (version === writeVersion) await writeToUrl()
        })
      }, debounceMs)
    },
    { deep: true },
  )

  if (router) {
    watch(
      [() => routePath(router.currentRoute.value), () => readRawFromRoute(router.currentRoute.value, key, useHash)],
      ([path, raw], [previousPath]) => {
        if (path === previousPath && writing && raw === writing.raw) return
        syncFromUrl()
      },
      { flush: "sync" },
    )

    if (router.isReady) {
      void router.isReady().then(() => {
        if (disposed) return
        canRewriteMigration = true
        const path = routePath(router.currentRoute.value)
        if (boundPath === undefined) boundPath = path
        else if (path !== boundPath) return
        if (JSON.stringify(state.value) !== syncedJson) return
        syncFromUrl()
      }).catch(() => {})
    }
  }
  else {
    const win = browserGlobals().window
    if (win) {
      const onUrlChange = () => {
        syncFromUrl()
      }
      win.addEventListener("popstate", onUrlChange)
      if (useHash) win.addEventListener("hashchange", onUrlChange)
      onScopeDispose(() => {
        win.removeEventListener("popstate", onUrlChange)
        if (useHash) win.removeEventListener("hashchange", onUrlChange)
      })
    }
  }

  onScopeDispose(() => {
    disposed = true
    clearPendingWrite()
  })

  if (initialRead.migrated && canRewriteMigration) rewriteMigrated(initialRaw, syncedJson)

  return state
}
