import { AsyncLocalStorage } from "node:async_hooks"

import { getStandardContext } from "@vite-hub/runtime/internal/h3"

import { splitSqlStatements } from "../internal/sql-split.ts"

import type { ViteHubContext, ViteHubStandardProps } from "@vite-hub/runtime"

/** A D1 session from the Sessions API. Drizzle queries it like a D1 database. */
export interface D1SessionLike {
  getBookmark: () => string | null
}

interface DatabaseRequest {
  standard: ViteHubStandardProps
  sessions: Map<string, D1SessionLike>
  bindingsThatMayHaveWritten: Set<string>
}

interface D1BatchResult {
  meta?: { changed_db?: boolean, rows_written?: number }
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
const isSelect = (query: string) => /^\s*select\b/i.test(query)

function hasOnlyTrailingWhitespace(text: string, from: number): boolean {
  for (let index = from; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) return false
  }
  return true
}

export function mayWrite(query: string): boolean {
  const semicolon = query.indexOf(";")
  if (semicolon === -1) return !isSelect(query)
  if (isSelect(query) && hasOnlyTrailingWhitespace(query, semicolon + 1)) return false
  return splitSqlStatements(query).some(statement => !isSelect(statement))
}

/**
 * Runs one request with its own D1 sessions. After the request, a request that can write (a method other than GET,
 * HEAD, or OPTIONS) gets a bookmark cookie for each D1 session that it used. A GET, HEAD, or OPTIONS request, such as
 * an OAuth callback, gets one for each D1 session that may have written.
 */
export async function runWithDatabaseRequest<T>(event: ViteHubContext, next: () => T): Promise<Awaited<T>> {
  const standard = getStandardContext(event)
  const request: DatabaseRequest = { standard, sessions: new Map(), bindingsThatMayHaveWritten: new Set() }
  const result = await requestStorage.run(request, async () => await next())
  if (request.sessions.size) {
    const secure = standard.req.url.startsWith("https:")
    for (const [binding, session] of request.sessions) {
      if (!writes(standard) && !request.bindingsThatMayHaveWritten.has(binding)) continue
      const bookmark = session.getBookmark()
      if (!bookmark) continue
      standard.res.headers?.append("set-cookie", `${d1BookmarkCookieName(binding)}=${encodeURIComponent(bookmark)}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`)
    }
  }
  return result
}

function trackStatement<TStatement extends object>(statement: TStatement, markWrite: () => void): TStatement {
  for (const method of ["all", "first", "raw", "run"]) {
    const execute: unknown = Reflect.get(statement, method)
    if (typeof execute !== "function") continue
    Reflect.set(statement, method, (...args: unknown[]) => {
      markWrite()
      return Reflect.apply(execute, statement, args)
    })
  }
  const bind: unknown = Reflect.get(statement, "bind")
  if (typeof bind === "function") {
    Reflect.set(statement, "bind", (...args: unknown[]) => {
      const bound: object = Reflect.apply(bind, statement, args)
      return bound === statement ? bound : trackStatement(bound, markWrite)
    })
  }
  return statement
}

function trackSessionWrites<TSession extends D1SessionLike>(session: TSession, markWrite: () => void): TSession {
  const wrapper: object = Object.create(session)
  const rawBatch: unknown = Reflect.get(session, "batch", session)
  if (typeof rawBatch === "function") {
    Reflect.set(wrapper, "batch", async (...args: unknown[]) => {
      const results: D1BatchResult[] = await Reflect.apply(rawBatch, session, args)
      if (results.some(({ meta }) => meta?.changed_db || (meta?.rows_written ?? 0) > 0)) markWrite()
      return results
    })
  }
  const rawPrepare: unknown = Reflect.get(session, "prepare", session)
  if (typeof rawPrepare === "function") {
    Reflect.set(wrapper, "prepare", (query: string) => {
      const statement: object = Reflect.apply(rawPrepare, session, [query])
      return mayWrite(query) ? trackStatement(statement, markWrite) : statement
    })
  }
  const rawGetBookmark: unknown = Reflect.get(session, "getBookmark", session)
  if (typeof rawGetBookmark === "function") {
    Reflect.set(wrapper, "getBookmark", () => Reflect.apply(rawGetBookmark, session, []))
  }
  // SAFETY: `wrapper` inherits from `session` and overrides only `batch`, `prepare`, and `getBookmark`.
  return wrapper as TSession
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
    session = binding.withSession(constraint)
    if (!writes(request.standard)) {
      session = trackSessionWrites(session, () => request.bindingsThatMayHaveWritten.add(bindingName))
    }
    request.sessions.set(bindingName, session)
  }
  return session
}
