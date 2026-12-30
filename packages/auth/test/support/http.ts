import { DatabaseSync } from "node:sqlite"
import { defineHandler } from "h3"
import { installStandardContext } from "@vite-hub/runtime/internal/h3"
import { onTestFinished, vi } from "vitest"

import { eventDatabase } from "../event-helpers.ts"
import { openSignUpRow } from "../open-sign-ups.ts"

import type { H3Event } from "h3"
import type { AuthContext, BetterAuthOptions, SecondaryStorage } from "better-auth"
import type { Result, ViteHubContext } from "@vite-hub/runtime"

export type MemoryRow = Record<string, unknown>

export function memoryTables(options: { openSignUps?: boolean, extra?: Record<string, MemoryRow[]> } = {}): Record<string, MemoryRow[]> {
  return {
    account: [],
    session: [],
    user: [],
    verification: options.openSignUps ? [openSignUpRow()] : [],
    ...options.extra,
  }
}

export function cookieHeader(...sources: Array<Response | string | { headers: Headers }>): string {
  const cookies = new Map<string, string>()
  for (const source of sources) {
    if (typeof source === "string") {
      for (const pair of source.split("; ").filter(Boolean)) {
        cookies.set(pair.slice(0, pair.indexOf("=")), pair)
      }
      continue
    }
    for (const value of source.headers.getSetCookie()) {
      const pair = value.split(";")[0]!
      const name = pair.slice(0, pair.indexOf("="))
      if (/;\s*max-age=0(?:;|$)/i.test(value) || pair.endsWith("=")) cookies.delete(name)
      else cookies.set(name, pair)
    }
  }
  return [...cookies.values()].join("; ")
}

export function sessionDeletions(headers: Headers): string[] {
  return headers.getSetCookie().filter(cookie => cookie.startsWith("better-auth.session_token=;") && /Max-Age=0/i.test(cookie))
}

export function authRequest(origin: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  const url = `${origin}/api/auth/${path.replace(/^\//, "")}`
  if (body === undefined) return new Request(url, { headers })
  return new Request(url, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin, ...headers },
    method: "POST",
  })
}

export function signUpRequest(
  origin: string,
  account: { email?: string, name?: string, password?: string } = {},
  headers: Record<string, string> = {},
): Request {
  const email = account.email ?? "ada@example.com"
  return authRequest(origin, "sign-up/email", {
    email,
    name: account.name ?? "Ada",
    password: account.password ?? "passwordpassword",
  }, headers)
}

export function memoryStorage(hooks: {
  before?: () => void
  beforeGet?: (key: string) => Promise<void> | void
  beforeSet?: (key: string, value: string) => void
} = {}): { cache: Map<string, string>, storage: SecondaryStorage } {
  const cache = new Map<string, string>()
  const storage: SecondaryStorage = {
    get: async (key) => {
      hooks.before?.()
      await hooks.beforeGet?.(key)
      return cache.get(key) ?? null
    },
    set: async (key, value) => {
      hooks.beforeSet?.(key, value)
      hooks.before?.()
      cache.set(key, value)
    },
    delete: async (key) => {
      hooks.before?.()
      cache.delete(key)
    },
    getAndDelete: async (key) => {
      hooks.before?.()
      const value = cache.get(key) ?? null
      cache.delete(key)
      return value
    },
    increment: async (key) => {
      hooks.before?.()
      const value = Number(cache.get(key) ?? 0) + 1
      cache.set(key, String(value))
      return value
    },
  }
  return { cache, storage }
}

export interface StubGitHubAccount {
  id: number
  email: string
  verified?: boolean
  orgs?: Record<string, number>
  login?: string
  name?: string
  scope?: string
  accessToken?: string
}

export function stubGitHub(account: StubGitHubAccount): void {
  const realFetch = globalThis.fetch
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    const [input] = args
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.href.startsWith("https://github.com/login/oauth/access_token")) {
      return Response.json({
        access_token: account.accessToken ?? `gho_${account.id}`,
        token_type: "bearer",
        scope: account.scope ?? "read:user,user:email,read:org",
      })
    }
    if (url.href === "https://api.github.com/user") {
      return Response.json({
        id: account.id,
        login: account.login ?? "person",
        name: account.name ?? "Person",
        email: account.email,
        avatar_url: "",
      })
    }
    if (url.href === "https://api.github.com/user/emails") {
      return Response.json([{
        email: account.email,
        primary: true,
        verified: account.verified ?? true,
        visibility: "public",
      }])
    }
    const membership = /^https:\/\/api\.github\.com\/user\/memberships\/orgs\/(.+)$/.exec(url.href)
    if (membership && account.orgs) {
      const status = account.orgs[decodeURIComponent(membership[1]!)] ?? 404
      return status === 200 ? Response.json({ state: "active" }) : new Response(null, { status })
    }
    return await realFetch(...args)
  })
}

export async function socialOAuth(
  handle: (request: Request) => Promise<Response>,
  origin: string,
  options: {
    provider?: string
    path?: string
    callbackURL?: string
    errorCallbackURL?: string
    cookie?: string
  } = {},
) {
  const provider = options.provider ?? "github"
  const headers: Record<string, string> = options.cookie ? { cookie: options.cookie } : {}
  const start = await handle(authRequest(origin, options.path ?? "sign-in/social", {
    provider,
    callbackURL: options.callbackURL ?? "/",
    ...(options.errorCallbackURL ? { errorCallbackURL: options.errorCallbackURL } : {}),
  }, headers))
  const { url } = await start.json() as { url: string }
  const authorizeURL = new URL(url)
  const state = authorizeURL.searchParams.get("state")
  const cookie = cookieHeader(...(options.cookie ? [options.cookie] : []), start)
  const callback = await handle(authRequest(origin, `callback/${provider}?code=code&state=${state}`, undefined, { cookie }))
  const location = callback.headers.get("location")
  return {
    start,
    callback,
    authorizeURL,
    cookie: cookieHeader(cookie, callback),
    error: location ? new URL(location, origin).searchParams.get("error") : null,
  }
}

export async function roleOf<Options extends BetterAuthOptions>(auth: { $context: Promise<AuthContext<Options>> }, email: string): Promise<unknown> {
  const found = await (await auth.$context).internalAdapter.findUserByEmail(email)
  return found ? Reflect.get(found.user, "role") : undefined
}

export async function unwrap<T>(operation: Promise<Result<T>>): Promise<T> {
  const [error, value] = await operation
  if (error) throw error
  return value
}

export function serveH3(handler: (event: H3Event & ViteHubContext) => unknown, origin: string) {
  const app = defineHandler(async (event) => {
    installStandardContext(event)
    return handler(event)
  })
  return (path: string, init?: RequestInit) => app.fetch(new Request(new URL(path, origin), init))
}

export function managedEventDatabase(path = ":memory:") {
  const database = eventDatabase(path)
  onTestFinished(() => database.sqlite.close())
  return database
}

export function managedSqlite(path = ":memory:"): DatabaseSync {
  const sqlite = new DatabaseSync(path)
  onTestFinished(() => sqlite.close())
  return sqlite
}
