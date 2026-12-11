/**
 * Contract: Vue composable for compressed URL query and hash state. Discovers Vue Router via
 * the active instance without importing `vue-router`, falls back to browser `location`/`history`,
 * and stays read-only on the server.
 */
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { getCurrentInstance, onScopeDispose, ref, toRaw, watch } from "vue"

import type { Ref } from "vue"

import { compressErrors } from "./errors.ts"
import { decodeUrlState, encodeUrlState } from "./url.ts"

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

function readHashParam(hash: string | undefined, key: string): string | undefined {
  if (!hash) return undefined
  const raw = hash.startsWith("#") ? hash.slice(1) : hash
  if (!raw) return undefined
  return new URLSearchParams(raw).get(key) ?? undefined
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
  const raw = currentHash ? (currentHash.startsWith("#") ? currentHash.slice(1) : currentHash) : ""
  const params = new URLSearchParams(raw)
  if (encoded === undefined) params.delete(key)
  else params.set(key, encoded)
  const serialized = params.toString()
  return serialized ? `#${serialized}` : ""
}

function validateDecoded<T>(key: string, raw: string | undefined, cloneInitial: () => T, schema: StandardSchemaV1<unknown, T> | undefined): T {
  const decoded = decodeUrlState(raw)
  if (decoded === undefined) return cloneInitial()
  if (schema) {
    const result = schema["~standard"].validate(decoded)
    if (isThenable(result)) {
      throw compressErrors.COMPRESS_URL_SCHEMA_ASYNC({ key })
    }
    if (result.issues !== undefined) return cloneInitial()
    return result.value
  }
  // SAFETY: without a schema, the decoded JSON value is assumed to match the caller's T.
  return decoded as T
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

  const initialSnapshot = structuredClone(toRaw(initial))
  const initialJson = JSON.stringify(initialSnapshot)
  const cloneInitial = (): T => structuredClone(initialSnapshot)

  const router = getRouter()
  const initialRaw = router
    ? readRawFromRoute(router.currentRoute.value, key, useHash)
    : readRawFromLocation(key, useHash)

  // SAFETY: Ref<T> preserves the caller's T without Vue UnwrapRef narrowing on generic T.
  const state = ref(validateDecoded(key, initialRaw, cloneInitial, schema)) as Ref<T>

  if (!isBrowser()) return state

  let syncedJson = JSON.stringify(state.value)
  let disposed = false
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
    const raw = router
      ? readRawFromRoute(router.currentRoute.value, key, useHash)
      : readRawFromLocation(key, useHash)
    const incoming = validateDecoded(key, raw, cloneInitial, schema)
    const incomingJson = JSON.stringify(incoming)
    syncedJson = incomingJson
    if (incomingJson !== JSON.stringify(state.value)) {
      state.value = incoming
    }
  }

  async function writeToUrl(): Promise<void> {
    if (disposed) return
    const value = state.value
    const currentJson = JSON.stringify(value)
    const encoded = currentJson === initialJson ? undefined : encodeUrlState(value)

    if (router) {
      if (router.isReady) {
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
        if (typeof to === "string" && historyMode === "replace" && nextHash.includes("%")) {
          await replaceEncodedRoute(router, to)
        }
        else await router[historyMode](to)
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
    if (historyMode === "push") {
      history.pushState(history.state, "", nextUrl)
    }
    else {
      history.replaceState(history.state, "", nextUrl)
    }
  }

  watch(
    state,
    () => {
      if (disposed) return
      clearPendingWrite()
      const currentJson = JSON.stringify(state.value)
      if (currentJson === syncedJson) return
      const version = writeVersion
      timer = setTimeout(() => {
        timer = undefined
        if (!router) {
          void writeToUrl()
          return
        }
        const next = (routerWrites.get(router) ?? Promise.resolve()).then(async () => {
          if (version === writeVersion) await writeToUrl()
        })
        routerWrites.set(router, next)
        void next.catch((error: unknown) => console.error(error)).finally(() => {
          if (routerWrites.get(router) === next) routerWrites.delete(router)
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
        const path = routePath(router.currentRoute.value)
        if (boundPath === undefined) boundPath = path
        else if (path !== boundPath) return
        if (timer !== undefined || JSON.stringify(state.value) !== syncedJson) return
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

  return state
}
