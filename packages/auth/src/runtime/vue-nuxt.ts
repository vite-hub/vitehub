// @ts-expect-error The package's standalone typecheck has no Nuxt virtual modules.
import { addRouteMiddleware, createError, defineNuxtPlugin, navigateTo, showError, tryUseNuxtApp, useRequestEvent, useRouter, useRuntimeConfig, useState } from "#app"

import { invariantError } from "@vite-hub/internal/invariant"
import { viteHubSessionMarkerCookie } from "@vite-hub/internal/runtime/page-tools-shared"

import { resolveAuthMountPath } from "../application-path.ts"
import { hasRole, isAuthRole } from "../roles.ts"
import { setDefaultAuthBasePath, setNuxtAppResolver, setNuxtErrorFactory, setRequestFetchResolver, setSessionSeedResolver, setSignOutHandler } from "../nuxt-bridge.ts"

import type { AuthPageGuardConfig, AuthPageMeta } from "../nuxt-types.ts"
import type { RequestFetch } from "../nuxt-bridge.ts"

type NuxtApp = {
  runWithContext<T>(run: () => T): T
  isHydrating?: boolean
  payload: { prerenderedAt?: unknown, isCached?: unknown, error?: unknown }
}
type RouteLike = { fullPath: string, matched: readonly object[], params: Record<string, unknown>, meta: { auth?: AuthPageMeta } }
type RouterLike = {
  currentRoute: { value: RouteLike }
  resolve(path: string): { matched: readonly object[], params: Record<string, unknown> }
}
function sameParams(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const values = (value: unknown) => JSON.stringify(value === undefined || value === "" ? [] : [value].flat())
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => values(a[key]) === values(b[key]))
}
type PageEvent = {
  url: URL
  req: Request & { ip?: string, runtime?: unknown, waitUntil?: unknown }
  res: { headers: Headers }
}

const stateKey = "vitehub:auth:session"
const guardRouteKey = "vitehub:auth:guard-route"

function invalidRoleError(message: string): Error & { code: "AUTH_ACCESS_ROLE_INVALID", docs: string, fix: string } {
  return Object.assign(new Error(message), {
    name: "AUTH_ACCESS_ROLE_INVALID",
    code: "AUTH_ACCESS_ROLE_INVALID" as const,
    docs: "https://vitehub.dev/docs/auth/diagnostics/auth_access_role_invalid",
    fix: "Set `role` to a role name or a non-empty list of role names without commas, as Better Auth's `admin()` plugin stores them in `user.role`, for example `{ route: '/api/**', role: ['team', 'admin'] }` or `pages: { '/dashboard/**': { role: 'team' } }`.",
  })
}

function hasSessionCookie(cookie: string | undefined): boolean {
  if (!cookie) return false
  const names = cookie.split(";").map(part => part.split("=")[0]?.trim() ?? "")
  return names.some(name => name === viteHubSessionMarkerCookie || /(?:^|\.)session_(?:token|data)$/.test(name))
}

const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

function reviveDates(value: unknown): unknown {
  if (typeof value === "string" && isoDate.test(value)) return new Date(value)
  if (Array.isArray(value)) return value.map(reviveDates)
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, reviveDates(entry)]))
  return value
}

function appendSetCookies(event: PageEvent, response: Response): void {
  for (const cookie of response.headers.getSetCookie()) event.res.headers.append("set-cookie", cookie)
}

const unforwardedHeaders = /^(?:accept|accept-encoding|connection|content-.+|expect|if-.+|keep-alive|proxy-.+|te|trailer|transfer-encoding|upgrade)$/

async function pageFetch(event: PageEvent, path: string, init?: RequestInit): Promise<Response> {
  if ((import.meta as ImportMeta & { client?: boolean }).client) throw invariantError("Auth page fetch runs only on the Nuxt server")
  const { serverFetch } = await import("nitro")
  const request = new Request(`${event.url.origin}${path}`, init)
  for (const [name, value] of event.req.headers) {
    if (!unforwardedHeaders.test(name) && !request.headers.has(name)) request.headers.set(name, value)
  }
  Object.assign(request, { ip: event.req.ip, runtime: event.req.runtime, waitUntil: event.req.waitUntil })
  return serverFetch(request)
}

function pathOf(input: string | URL | Request): string {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost")
  return url.pathname + url.search
}

function currentRequestFetch(): RequestFetch | undefined {
  const nuxtApp = tryUseNuxtApp() as object | undefined
  const event = nuxtApp ? useRequestEvent() as PageEvent | undefined : undefined
  if (!nuxtApp || !event) return undefined
  const requestFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const response = await pageFetch(event, pathOf(input), init)
    appendSetCookies(event, response)
    return response
  }
  return { request: nuxtApp, origin: event.url.origin, fetch: requestFetch }
}

function readServerSession(basePath: string): unknown {
  const event = useRequestEvent() as PageEvent | undefined
  if (!event) return undefined
  const cookie = event.req.headers.get("cookie") ?? undefined
  if (!hasSessionCookie(cookie)) return null
  return fetchServerSession(event, basePath)
}

async function fetchServerSession(event: PageEvent, basePath: string): Promise<unknown> {
  try {
    const response = await pageFetch(event, `${basePath}/get-session`)
    appendSetCookies(event, response)
    if (!response.ok) return undefined
    const data: unknown = await response.json()
    if (typeof data !== "object" || data === null) return null
    const session: unknown = Reflect.get(data, "session")
    const user: unknown = Reflect.get(data, "user")
    if (typeof session !== "object" || session === null || !user) return null
    const { token: _token, ...safeSession } = session as Record<string, unknown>
    return reviveDates({ session: safeSession, user })
  }
  catch {
    return undefined
  }
}

function userOf(session: unknown): unknown {
  return typeof session === "object" && session !== null ? Reflect.get(session, "user") ?? null : null
}

const serverReads = new WeakMap<object, () => unknown>()

const viteHubAuthPlugin: unknown = defineNuxtPlugin({
  name: "vitehub:auth",
  enforce: "pre",
  setup(nuxtApp: NuxtApp) {
    setNuxtAppResolver(() => tryUseNuxtApp() as NuxtApp | undefined)
    setNuxtErrorFactory(createError)
    if (!("window" in globalThis)) setRequestFetchResolver(currentRequestFetch)
    const runtimeConfig = useRuntimeConfig() as { app?: { baseURL?: string }, public?: { vitehubAuth?: false | Partial<AuthPageGuardConfig> } }
    const config = runtimeConfig.public?.vitehubAuth
    const signInPage = config ? config.signInPage : "/login"
    const afterSignIn = (config || undefined)?.afterSignIn ?? "/"
    const routeModes = new WeakMap<RouteLike, AuthPageMeta>()
    /** The page guard of `to`: where a visitor goes, or nothing when the page has no guard. */
    const guardOf = (to: RouteLike, meta = to.meta.auth) => {
      if (config === false || meta === undefined || meta === false) return
      const mode = typeof meta === "string" ? meta : meta === true ? "user" : meta.only ?? "user"
      const redirectTo = typeof meta === "object" ? meta.redirectTo : undefined
      const role = typeof meta === "object" ? meta.role : undefined
      if (role !== undefined && !isAuthRole(role)) {
        throw invalidRoleError("`definePageMeta()` auth.role must be a role name or a non-empty list of role names.")
      }
      const isThisPage = (target: string) => {
        const page = (useRouter() as RouterLike).resolve(target)
        return page.matched.length > 0 && page.matched.at(-1) === to.matched.at(-1) && sameParams(page.params, to.params)
      }
      return (loggedIn: boolean, signedOut = false, user?: unknown) => {
        if (mode === "guest") return loggedIn && !isThisPage(redirectTo ?? afterSignIn) ? navigateTo(redirectTo ?? afterSignIn) : undefined
        if (loggedIn) return role && user !== undefined && !hasRole(user, role) ? showError({ statusCode: 403, statusMessage: "Forbidden" }) : undefined
        const signInTarget = redirectTo ?? signInPage
        if (signInTarget && isThisPage(signInTarget)) return showError({ statusCode: 401, statusMessage: "Signed out" })
        if (redirectTo || signInPage !== null) return navigateTo({ path: redirectTo ?? signInPage ?? "/login", query: { redirect: to.fullPath } })
        if (signedOut) return showError({ statusCode: 401, statusMessage: "Signed out" })
        const signIn = `${resolveAuthMountPath(config?.basePath ?? "/api/auth", runtimeConfig.app?.baseURL)}/sign-in`
        return navigateTo(`${signIn}?${new URLSearchParams({ redirect: to.fullPath })}`, { external: true })
      }
    }
    if ("window" in globalThis) {
      setSignOutHandler(redirectTo => nuxtApp.runWithContext(() => {
        const seed = useState(stateKey, () => undefined) as { value: unknown }
        seed.value = null
        if (redirectTo) return navigateTo(redirectTo, { external: /^(?:[\w+.-]{2,}:|[/\\]{2})/.test(redirectTo) })
        const route = (useRouter() as RouterLike).currentRoute.value
        return guardOf(route, route.meta.auth ?? routeModes.get(route))?.(false, true)
      }))
    }
    if (config === false) return
    const basePath = resolveAuthMountPath(config?.basePath ?? "/api/auth", "window" in globalThis ? runtimeConfig.app?.baseURL : undefined)
    setDefaultAuthBasePath(basePath)
    let serverSession: (() => unknown) | undefined
    if (!("window" in globalThis)) {
      let read = false
      let session: unknown
      serverSession = () => {
        if (read) return session
        read = true
        const seed = useState(stateKey) as { value: unknown }
        session = seed.value !== undefined ? seed.value : readServerSession(basePath)
        if (session instanceof Promise) session = session.then(value => (session = seed.value = value))
        else seed.value = session
        return session
      }
      serverReads.set(nuxtApp, serverSession)
    }
    const stale = "window" in globalThis && Boolean(nuxtApp.payload.prerenderedAt || nuxtApp.payload.isCached)
    setSessionSeedResolver((read) => {
      if (stale) return undefined
      try {
        const app = read ? tryUseNuxtApp() as NuxtApp | undefined : undefined
        const readRequest = app && serverReads.get(app)
        return readRequest ? readRequest() : (useState(stateKey) as { value: unknown }).value
      }
      catch {
        return undefined
      }
    })

    let navigations = 0

    const guard = (to: RouteLike, meta: AuthPageMeta | undefined, navigation: number) => {
      const decide = guardOf(to, meta)
      if (!decide) return
      const page = to.fullPath.split("#", 1)[0]
      if (navigation === 1 && !serverSession && !stale && !nuxtApp.payload.error && nuxtApp.isHydrating && useState(guardRouteKey).value === page) return decide(true)
      const decideAndSeed = (user: unknown) => {
        const loggedIn = user !== null
        if (serverSession && loggedIn) {
          useState(guardRouteKey).value = page
          ;(useRequestEvent() as PageEvent | undefined)?.res.headers.set("cache-control", "private, no-store")
        }
        return decide(loggedIn, false, user)
      }
      const session = serverSession?.()
      const app = tryUseNuxtApp() as NuxtApp | undefined
      const inApp = <T>(run: () => T): T => app ? app.runWithContext(run) : run()
      const user = !serverSession
        // SAFETY: `refresh` is the session store's `read()`, which takes the query of Better Auth's `getSession()`.
        ? import("../vue.ts").then(({ useUserSession }) => inApp(() => (useUserSession().refresh as (query: object) => Promise<{ session?: unknown, user?: unknown } | null>)({})))
            .then(current => current?.session && current?.user ? current.user : null)
        : session instanceof Promise ? session.then(userOf) : userOf(session)
      if (!(user instanceof Promise)) return decideAndSeed(user)
      return user.then((value) => {
        if (navigation !== navigations) return
        return inApp(() => decideAndSeed(value))
      })
    }
    addRouteMiddleware("vitehub-auth", (to: RouteLike) => guard(to, to.meta.auth, ++navigations), { global: true })
    const pageGuards: [string, AuthPageMeta][] = [
      ["vitehub-auth-user", "user"],
      ["vitehub-auth-guest", "guest"],
      ...(config?.pageRoles ?? []).map((role, index): [string, AuthPageMeta] => [`vitehub-auth-role-${index}`, { role }]),
    ]
    for (const [name, meta] of pageGuards) {
      addRouteMiddleware(name, (to: RouteLike) => {
        if (to.meta.auth !== undefined) return
        routeModes.set(to, meta)
        return guard(to, meta, navigations)
      })
    }
  },
})

export default viteHubAuthPlugin
