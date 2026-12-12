import { isWebContainer } from "@vite-hub/web-container/env"

type RequestState = WeakMap<object, unknown>

interface BetterAuthGlobal {
  version?: string
  epoch?: number
  context: Record<string, unknown>
}

const betterAuthGlobal = Symbol.for("better-auth:global")
const shim = Symbol.for("vitehub:auth-web-container-request-state")

function createRequestStateStore() {
  const active: RequestState[] = []
  const leave = (store: RequestState) => {
    const index = active.lastIndexOf(store)
    if (index !== -1) active.splice(index, 1)
  }
  return {
    [shim]: true,
    getStore(): RequestState | undefined {
      if (active.length === 0) return undefined
      return active.length === 1 ? active[0] : new WeakMap()
    },
    run<T>(store: RequestState, fn: () => T): T {
      active.push(store)
      let result: T
      try {
        result = fn()
      }
      catch (error) {
        leave(store)
        throw error
      }
      if (result instanceof Promise) {
        // SAFETY: `finally` keeps the value and rejection of `result`, so the promise still has type `T`.
        return result.finally(() => leave(store)) as T
      }
      leave(store)
      return result
    },
  }
}

let reported = false

/**
 * A WebContainer `AsyncLocalStorage` loses its store across `await`, so Better Auth throws "No request state found" on
 * every session read. There, Auth gives Better Auth a request-state store that keeps its value across `await`. While two
 * requests overlap, the store cannot know which one reads, so each read gets an empty state: a request can lose a
 * per-request flag, but never sees the state of another request. Other hosts keep `AsyncLocalStorage`.
 */
export function ensureWebContainerRequestState(): void {
  if (!isWebContainer()) return
  // SAFETY: Better Auth owns this symbol and initializes its value with a context record; it may not have loaded yet.
  const globals = globalThis as typeof globalThis & { [betterAuthGlobal]?: BetterAuthGlobal }
  const state = globals[betterAuthGlobal] ??= { epoch: 1, context: {} }
  state.context ??= {}
  const existing = state.context.requestStateAsyncStorage
  if (typeof existing === "object" && existing !== null && shim in existing) return
  state.context.requestStateAsyncStorage = createRequestStateStore()
  if (!reported) {
    reported = true
    console.info("[vitehub] Auth uses a WebContainer request-state store, because AsyncLocalStorage loses its store across awaits in a WebContainer.")
  }
}
