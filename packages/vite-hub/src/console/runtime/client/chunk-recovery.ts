import { isNavigationFailure, NavigationFailureType, type RouteLocationNormalized, type Router } from "vue-router"
import { useConsoleToast } from "./toast"

const chunkFailure = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/u

/** The error of a page whose code did not load: Chrome, Firefox, and Safari word it differently, and Vite adds CSS. */
export function isConsoleChunkError(error: unknown): boolean {
  return error instanceof Error && chunkFailure.test(error.message)
}

export interface ConsoleChunkRecoveryHost {
  online: () => boolean
  /** Calls `listener` once, the next time the browser is back online. */
  onceOnline: (listener: () => void) => void
  /** Loads `href` from the server, as a link outside the Console does. */
  load: (href: string) => void
  href: (path: string) => string | undefined
  /** Opens `path` in place again. */
  open: (path: string) => void
  notify: (title: string) => void
  storage: Pick<Storage, "getItem" | "removeItem" | "setItem"> | undefined
}

export const consoleChunkReloadKey = "vitehub-console:chunk-reload"
export const consoleChunkOfflineTitle = "This browser is offline, so the page did not open. It opens when the network is back."
export const consoleChunkFailedTitle = "The page did not load. Reload the Console."

interface ConsoleChunkRecovery {
  recover: (path: string, retry?: () => void, fail?: () => void) => void
  cancel: () => void
  loaded: (path: string) => void
}

export function createConsoleChunkRecovery(host: ConsoleChunkRecoveryHost): ConsoleChunkRecovery {
  let waiting: { retry: () => void, fail?: () => void } | undefined
  let listening = false
  function cancel() {
    const previous = waiting
    waiting = undefined
    previous?.fail?.()
  }
  function recover(path: string, retry = () => host.open(path), fail?: () => void) {
    cancel()
    const href = host.href(path)
    if (href === undefined) {
      fail?.()
      return
    }
    if (!host.online()) {
      host.notify(consoleChunkOfflineTitle)
      waiting = { retry, fail }
      if (!listening) {
        listening = true
        host.onceOnline(() => {
          listening = false
          const next = waiting
          waiting = undefined
          next?.retry()
        })
      }
      return
    }
    fail?.()
    if (read(host.storage) === href || !remember(host.storage, href)) {
      host.notify(consoleChunkFailedTitle)
      return
    }
    host.load(href)
  }
  function loaded(path: string) {
    const href = host.href(path)
    if (href !== undefined && read(host.storage) === href) forgetReload(host.storage)
  }
  return { recover, cancel, loaded }
}

export function installConsoleRouterChunkRecovery(router: Router, host: ConsoleChunkRecoveryHost): () => void {
  const recovery = createConsoleChunkRecovery(host)
  let target: RouteLocationNormalized | undefined
  function cancel() {
    target = undefined
    recovery.cancel()
  }
  router.beforeEach((to) => {
    recovery.cancel()
    target = to
  })
  router.onError((error, to) => {
    if (to === target && isConsoleChunkError(error)) recovery.recover(to.fullPath)
  })
  router.afterEach((to, _from, failure) => {
    if (isNavigationFailure(failure, NavigationFailureType.duplicated)) cancel()
    if (!failure) recovery.loaded(to.fullPath)
  })
  return cancel
}

export function consoleProjectChunkHref(home: string, project: { id: string, url: string }, path: string): string {
  const query = new URLSearchParams({ project: project.url, app: project.id, path })
  return `${home.replace(/\/+$/, "")}/open?${query}`
}

/** The browser window that a Console page runs in. */
export interface ConsoleChunkBrowser {
  navigator: { onLine: boolean }
  location: { assign: (url: string) => void }
  readonly sessionStorage: ConsoleChunkRecoveryHost["storage"]
  addEventListener: (type: "online", listener: () => void, options: { once: true }) => void
}

/** The host of a Console page in `browser`. `open` opens a path in place, and `href` gives the URL of a path. */
export function browserConsoleChunkHost(browser: ConsoleChunkBrowser, open: (path: string) => void, href: ConsoleChunkRecoveryHost["href"] = path => path): ConsoleChunkRecoveryHost {
  return {
    online: () => browser.navigator.onLine,
    onceOnline: listener => browser.addEventListener("online", listener, { once: true }),
    href,
    load: href => browser.location.assign(href),
    open,
    notify: title => useConsoleToast().error(title),
    storage: sessionStorageOf(browser),
  }
}

function sessionStorageOf(browser: ConsoleChunkBrowser): ConsoleChunkRecoveryHost["storage"] {
  try {
    return browser.sessionStorage
  }
  catch {
    return undefined
  }
}

function forgetReload(storage: ConsoleChunkRecoveryHost["storage"]): void {
  try {
    storage?.removeItem(consoleChunkReloadKey)
  }
  catch {
    // Storage may be unavailable; clearing the reload marker is best-effort.
  }
}

function read(storage: ConsoleChunkRecoveryHost["storage"]): string | null {
  try {
    return storage?.getItem(consoleChunkReloadKey) ?? null
  }
  catch {
    return null
  }
}

function remember(storage: ConsoleChunkRecoveryHost["storage"], path: string): boolean {
  if (!storage) return false
  try {
    storage.setItem(consoleChunkReloadKey, path)
    return true
  }
  catch {
    return false
  }
}
