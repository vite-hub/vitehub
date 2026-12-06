import { AsyncLocalStorage } from "node:async_hooks"

import { getStandardContext } from "@vite-hub/runtime/internal/h3"

import type { ViteHubContext, ViteHubStandardProps } from "@vite-hub/runtime"

/** A D1 session from the Sessions API. Drizzle queries it like a D1 database. */
export interface D1SessionLike {
  getBookmark: () => string | null
}

interface DatabaseRequest {
  standard: ViteHubStandardProps
  sessions: Map<string, D1SessionLike>
  bindingsThatRanNonSelect: Set<string>
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const storageKey = Symbol.for("vitehub.database.request")
const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
const requestStorage = (runtimeGlobal[storageKey] ||= new AsyncLocalStorage<DatabaseRequest>()) as AsyncLocalStorage<DatabaseRequest>

/** The cookie that holds the latest D1 bookmark that a client saw for one binding. */
export function d1BookmarkCookieName(binding: string) {
  return `vitehub-d1-bookmark-${binding.toLowerCase()}`
}

function readCookie(headers: Headers, name: string) {
  for (const part of headers.get("cookie")?.split(";") ?? []) {
    const separator = part.indexOf("=")
    if (separator === -1 || part.slice(0, separator).trim() !== name) continue
    try {
      const value = decodeURIComponent(part.slice(separator + 1).trim())
      if (value) return value
    }
    catch {
      // A browser can send the cookie twice, for example from two paths. A malformed copy must not hide a valid one.
    }
  }
}

const writes = (standard: ViteHubStandardProps) => !SAFE_METHODS.has(standard.req.method.toUpperCase())
const isSelect = (query: unknown) => typeof query === "string" && /^\s*select\b/i.test(query)

/**
 * Runs one request with its own D1 sessions. After the request, a request that can write (a method other than GET,
 * HEAD, or OPTIONS) gets a bookmark cookie for each D1 session that it used. A GET, HEAD, or OPTIONS request, such as
 * an OAuth callback, gets one for each D1 session that ran a statement other than a `SELECT`.
 */
export async function runWithDatabaseRequest<T>(event: ViteHubContext, next: () => T): Promise<Awaited<T>> {
  const standard = getStandardContext(event)
  const request: DatabaseRequest = { standard, sessions: new Map(), bindingsThatRanNonSelect: new Set() }
  const result = await requestStorage.run(request, next)
  if (request.sessions.size) {
    const secure = standard.req.url.startsWith("https:")
    for (const [binding, session] of request.sessions) {
      if (!writes(standard) && !request.bindingsThatRanNonSelect.has(binding)) continue
      const bookmark = session.getBookmark()
      if (!bookmark) continue
      standard.res.headers?.append("set-cookie", `${d1BookmarkCookieName(binding)}=${encodeURIComponent(bookmark)}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`)
    }
  }
  return result
}

function onNonSelect<TSession extends D1SessionLike>(session: TSession, ranNonSelect: () => void): TSession {
  return new Proxy(session, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target)
      if (typeof value !== "function") return value
      if (property !== "prepare" && property !== "exec") return value.bind(target)
      return (query: unknown, ...rest: unknown[]) => {
        if (!isSelect(query)) ranNonSelect()
        return Reflect.apply(value, target, [query, ...rest])
      }
    },
  })
}

/**
 * The D1 session of the active request for `binding`, opened on first use. A request that can write starts on the
 * primary database, so it reads the latest data before it writes. Other requests start after the client's bookmark,
 * or on any replica without one. Undefined outside a request, or when the binding has no Sessions API.
 */
export function useD1Session<TSession extends D1SessionLike>(
  bindingName: string,
  binding: { withSession?: (constraint: string) => TSession },
): TSession | undefined {
  const request = requestStorage.getStore()
  if (!request || typeof binding.withSession !== "function") return
  // SAFETY: A binding name always names the same binding in one request, so its session has this binding's type.
  let session = request.sessions.get(bindingName) as TSession | undefined
  if (!session) {
    const constraint = writes(request.standard)
      ? "first-primary"
      : readCookie(request.standard.req.headers, d1BookmarkCookieName(bindingName)) ?? "first-unconstrained"
    session = onNonSelect(binding.withSession(constraint), () => request.bindingsThatRanNonSelect.add(bindingName))
    request.sessions.set(bindingName, session)
  }
  return session
}
