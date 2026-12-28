import { isRecord } from "../object.ts"
import { nitroFetchOwner } from "./nitro-fetch.ts"
import { pageToolsHtmlTransform, scriptPolicyNonce } from "./page-tools-html.ts"
import { readViteHubPageAccount, readViteHubPageSession, viteHubBasePath, viteHubPageSessionPath, viteHubPageToolsAssets, viteHubPageToolsCookie, viteHubPageToolsHintCookie, viteHubPageToolsInlineScript, viteHubPageToolsLoader, viteHubPageToolsMarker, viteHubPageToolsQuery, viteHubPageToolsWanted, viteHubPageSessionHandoffScript, withViteHubBase } from "./page-tools-shared.ts"
import { applicationRequestOrigin, matchesPublicOrigin, setApplicationRequestOrigin } from "./request-origin.ts"

import type { ViteHubPageAccount, ViteHubPageSession, ViteHubPageSessionHandoff, ViteHubPageToolInfo } from "./page-tools-shared.ts"

export { viteHubBasePath, viteHubPageSessionPath, viteHubPageToolsAssets, viteHubPageToolsCookie, viteHubPageToolsLoader, viteHubPageToolsMarker, viteHubPageToolsQuery, withViteHubBase }
export type { ViteHubPageAccount, ViteHubPageSession, ViteHubPageToolInfo } from "./page-tools-shared.ts"

/**
 * What the visitor check of a tool gets: the Request of the session route. In a ViteHub app, Nitro puts the Standard
 * Context of the request on it (`request["~standard"]`), so helpers that read a request event accept it.
 */
export interface ViteHubPageToolVisitor {
  request: Request
}

/**
 * A tool that ViteHub adds to the app's HTML pages, such as the Comments overlay. An owner package registers it when
 * the server starts, then calls `installViteHubPageTools(nitroApp)`.
 */
export interface ViteHubPageTool extends ViteHubPageToolInfo {
  /** Script URL, read only when the session includes this tool. A getter can use runtime bindings. */
  script: string
  /**
   * Whether this visitor may use the tool. The session route calls it, and the loader imports only the scripts of
   * allowed tools. It does not replace the access checks of the tool's own API, which must check each call again.
   * `"lazy"` allows the tool but loads its script only when the visitor opens it, such as a sign-in prompt that most
   * visitors never open. The request URL has `?page=<path>`, the page of the loader, and `&open=<tool id>` when the page
   * address has `?vitehub=<tool id>`.
   */
  allowed(visitor: ViteHubPageToolVisitor): Promise<boolean | "lazy">
  /**
   * The roles that give a permission of this tool, such as `comments-write`. Site access in the Console offers them when
   * someone invites a guest, and signs them into the roles of the Site access token. The tool checks the roles itself.
   */
  grants?: readonly ViteHubPageGrant[]
}

/** A role that gives one permission of a page tool, such as `{ id: "comments-write", label: "Write comments" }`. */
export interface ViteHubPageGrant {
  id: string
  label: string
  description?: string
}

interface PageToolsState {
  tools: WeakMap<object, Map<string, ViteHubPageTool>>
  apps: WeakMap<object, object>
  installed: WeakSet<object>
  bases: WeakMap<object, string>
  origins?: WeakMap<object, readonly string[] | (() => readonly string[])>
  grants?: Map<string, ViteHubPageGrant>
  siteVisitor?: ViteHubSiteVisitorReader
  accounts?: WeakMap<object, ViteHubPageAccountReader>
  sessionHandoffs?: WeakSet<object>
}

/**
 * Reads the person who is signed in to the app, for the account menu of the pill. It returns `undefined` for a visitor
 * without a session. The owner of the app's Auth registers it, such as the Console of `vite-hub`.
 */
export type ViteHubPageAccountReader = (visitor: ViteHubPageToolVisitor & { denied: readonly string[] }) => Promise<ViteHubPageAccount | undefined>

const stateKey: unique symbol = Symbol.for("vitehub.page-tools")
// SAFETY: This module owns the process slot. Owner packages bundle their own copy of it, so the registry and the
// installed Nitro apps must be shared through the slot, not through module state.
const scope = globalThis as typeof globalThis & { [stateKey]?: PageToolsState }

function state(): PageToolsState {
  return scope[stateKey] ??= { installed: new WeakSet(), tools: new WeakMap(), apps: new WeakMap(), bases: new WeakMap() }
}

/** Registers a page tool for one Nitro app, before or after installation. The same id replaces only that app's tool. */
export function registerViteHubPageTool(nitroApp: unknown, tool: ViteHubPageTool): void {
  if (nitroApp === null || typeof nitroApp !== "object") return
  const { tools } = state()
  let registry = tools.get(nitroApp)
  if (!registry) {
    registry = new Map()
    tools.set(nitroApp, registry)
  }
  registry.set(tool.id, tool)
  const grants = state().grants ??= new Map()
  for (const grant of tool.grants ?? []) grants.set(grant.id, grant)
}

/** Registers the account reader of one Nitro app. A second call replaces it. */
export function registerViteHubPageAccount(nitroApp: unknown, read: ViteHubPageAccountReader): void {
  if (nitroApp === null || typeof nitroApp !== "object") return
  const accounts = state().accounts ??= new WeakMap()
  accounts.set(nitroApp, read)
}

async function readAccount(nitroApp: object, request: Request, denied: string[]): Promise<{ account?: ViteHubPageAccount, failed?: true }> {
  const read = state().accounts?.get(nitroApp)
  if (!read) return {}
  try {
    const account = readViteHubPageAccount(await read({ request, denied }))
    return account ? { account } : {}
  }
  catch (error) {
    console.error("[vitehub] The page tools could not read the signed-in person. The pill shows no account for this request.", error)
    return { failed: true }
  }
}

/**
 * Whether the page tool `id` of the request's app allows this visitor, by the same check as the session route. `false`
 * when the app has no such tool, the check throws, or the request did not come through the app's `fetch`.
 */
export async function viteHubPageToolAllows(request: Request, id: string): Promise<boolean> {
  const nitroApp = state().apps.get(request)
  const tool = nitroApp && state().tools.get(nitroApp)?.get(id)
  if (!tool) return false
  try {
    return await tool.allowed({ request }) === true
  }
  catch (error) {
    console.error(`[vitehub] The visitor check of the page tool "${id}" failed. The tool stays off for this request.`, error)
    return false
  }
}

/** The grants of the request's current tools, or the process grant catalog when called without a request. */
export function viteHubPageGrants(request?: Request): ViteHubPageGrant[] {
  if (request) {
    const app = state().apps.get(request)
    if (!app) return []
    return [...state().tools.get(app)?.values() ?? []].flatMap(tool => tool.grants ?? [])
  }
  return [...state().grants?.values() ?? []]
}

/**
 * A person that Site access in the ViteHub Console signed in to the app: a Console member, or a guest, with their roles,
 * such as `console` and `comments-write`. The Console signs them in a Site access token, which the app keeps in its
 * site cookie.
 */
export interface ViteHubSiteVisitor {
  id: string
  name: string
  email?: string
  image?: string
  roles: string[]
  /** `member` for a member of the Console team, who has the `console` role. `guest` for an invited guest. */
  kind: "member" | "guest"
  commentsAgent?: { project: { id: string, teamId: string, url: string, name?: string }, resolve: boolean }
}

/** Reads the Site access person of a request. It returns undefined without a valid cookie of this app. */
export type ViteHubSiteVisitorReader = (request: Request) => Promise<ViteHubSiteVisitor | undefined>

/**
 * Installs the reader of the Site access cookie. The Console installs it when the server starts, so page tools, such as
 * Comments, know the person without depending on the Console.
 */
export function installViteHubSiteVisitor(reader: ViteHubSiteVisitorReader): void {
  state().siteVisitor = reader
}

/** The reader of the Site access cookie, or undefined in an app where the Console did not install one. */
export function viteHubSiteVisitorReader(): ViteHubSiteVisitorReader | undefined {
  return state().siteVisitor
}

function servesOrigin(nitroApp: object, request: Request): boolean {
  const origins = state().origins?.get(nitroApp) ?? []
  return matchesPublicOrigin(request, typeof origins === "function" ? origins() : origins)
}

function pathBelow(base: string, pathname: string): string {
  return base && (pathname === base || pathname.startsWith(`${base}/`)) ? pathname.slice(base.length) || "/" : pathname
}

function isPagePath(url: URL, base: string): boolean {
  if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false
  const path = pathBelow(base, url.pathname)
  return !(path.startsWith("/_vitehub") || path === "/api" || path.startsWith("/api/"))
}

/**
 * Whether a request asks for the page tools, by the rule of `viteHubPageToolsWanted()`: the `?vitehub` query, the
 * `vitehub-tools=1` cookie that the session route sets, or an Auth session that the session route has not checked yet.
 * It is a hint, never a credential. Paths under `<base>/_vitehub` and `<base>/api/` never get the page tools. `base` is
 * the path of the app base, such as `/portal`.
 */
export function hasViteHubPageToolsHint(request: Request, base = ""): boolean {
  const url = new URL(request.url)
  return isPagePath(url, viteHubBasePath(base)) && viteHubPageToolsWanted(url.search, request.headers.get("cookie") ?? "")
}

function pageAddition(nitroApp: Record<string, unknown>, request: Request, base: string, parsedUrl?: URL): "loader" | "bootstrap" | undefined {
  if ((state().tools.get(nitroApp)?.size ?? 0) === 0) return undefined
  const url = parsedUrl ?? new URL(request.url)
  if (!isPagePath(url, base)) return undefined
  if (!request.headers.has("x-nitro-prerender") && !servesOrigin(nitroApp, request)) return undefined
  return viteHubPageToolsWanted(url.search, request.headers.get("cookie") ?? "") ? "loader" : "bootstrap"
}

function loaderTag(base: string, nonce?: string): string {
  return `<script type="module" src="${base}${viteHubPageToolsLoader}"${nonce ? ` nonce="${nonce}"` : ""} ${viteHubPageToolsMarker}></script>`
}

const sessionCompleteHeader = "x-vitehub-page-session"

function sessionResponse(value: ViteHubPageSession | { error: { code: string, why: string } }, init: { status?: number, cookie?: string, complete?: boolean } = {}): Response {
  const headers = new Headers({ "cache-control": "private, no-store", "content-type": "application/json; charset=utf-8" })
  if (init.cookie) headers.append("set-cookie", init.cookie)
  if (init.complete) headers.set(sessionCompleteHeader, "complete")
  return new Response(JSON.stringify(value), { headers, status: init.status ?? 200 })
}

/**
 * Answers `GET <base>/_vitehub/page/tools`: the tools whose `allowed` check passes for this visitor, in registration
 * order. The app base is the part of the request path before the session path, as the Console finds its own base, and
 * each tool `script` path gets it. When at least one tool is allowed, the answer also has the `account` of a signed-in
 * visitor, from the reader of `registerViteHubPageAccount()`. An anonymous visitor never gets one. It sets the hint cookie to `1` when at least one tool is allowed, and to `0` when
 * none is, so a signed-in person without access does not ask again on each page. A tool whose check throws is not
 * allowed. The answer has `x-vitehub-page-session: complete` when every check and the account reader answered without
 * throwing, so a denied tool or a missing account is the decision for this visitor and not a failure. Requests from other sites get 403 and run no check. An origin that the app does not serve its page tools on
 * gets 404.
 */
export async function respondViteHubPageSession(nitroApp: object, request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return sessionResponse({ error: { code: "VITEHUB_PAGE_TOOLS_METHOD", why: "The page tools session accepts GET only." } }, { status: 405 })
  }
  const origin = request.headers.get("origin")
  if ((origin && origin !== applicationRequestOrigin(request)) || request.headers.get("sec-fetch-site") === "cross-site") {
    return sessionResponse({ error: { code: "VITEHUB_PAGE_TOOLS_CROSS_ORIGIN", why: "The page tools session answers the site's own pages only." } }, { status: 403 })
  }
  if (!servesOrigin(nitroApp, request)) {
    return sessionResponse({ error: { code: "VITEHUB_PAGE_TOOLS_ORIGIN", why: "The page tools answer only on the public URL of the app." } }, { status: 404 })
  }
  const registered = [...state().tools.get(nitroApp)?.values() ?? []]
  const checks = await Promise.all(registered.map(async (tool) => {
    try {
      return await tool.allowed({ request })
    }
    catch (error) {
      console.error(`[vitehub] The visitor check of the page tool "${tool.id}" failed. The tool stays off for this request.`, error)
      return null
    }
  }))
  const pathname = new URL(request.url).pathname
  const at = pathname.lastIndexOf(viteHubPageSessionPath)
  const base = at > 0 ? pathname.slice(0, at) : ""
  const denied: string[] = []
  const tools = registered.flatMap((registeredTool, index) => {
    const check = checks[index]
    if (check === false) denied.push(registeredTool.id)
    if (check !== true && check !== "lazy") return []
    const { allowed: _allowed, grants: _grants, ...tool } = registeredTool
    return [{ ...tool, ...(check === "lazy" ? { lazy: true } : {}), script: withViteHubBase(base, tool.script) }]
  })
  const { account, failed } = tools.length > 0 ? await readAccount(nitroApp, request, denied) : {}
  return sessionResponse(account ? { tools, account } : { tools }, { cookie: viteHubPageToolsHintCookie(tools.length > 0), complete: !failed && !checks.includes(null) })
}

/**
 * The route of `GET /_vitehub/page/tools`: a Fetchable (https://fetchable.org). `installViteHubPageTools()` binds
 * each Request to its app in Nitro's `request` hook, so the route finds the tools of that app.
 */
export const viteHubPageSessionHandler: { fetch(request: Request): Promise<Response> } = {
  async fetch(request) {
    const nitroApp = state().apps.get(request)
    if (!nitroApp) return sessionResponse({ error: { code: "VITEHUB_PAGE_TOOLS_APP", why: "The page tools session has no Nitro app." } }, { status: 503 })
    return await respondViteHubPageSession(nitroApp, request)
  },
}

/**
 * The script nonce of a page's Content Security Policy. A policy with `'strict-dynamic'`, such as the one of
 * nuxt-security, blocks a script without it, even from the same origin.
 */
export function scriptNonce(headers: Headers): string | undefined {
  return scriptPolicyNonce(headers.get("content-security-policy") ?? "")
}

/**
 * Inserts the loader script tag before `</body>` of a streamed HTML body, or at its end when it has none. `base` is the
 * path of the app base, such as `/portal`. A page that already has the loader, such as a single page app whose
 * `index.html` Vite changed, gets no second one. The generated SPA inline check becomes the external loader, with
 * the response policy's nonce when present. This supports header or meta policies that allow same-origin external
 * scripts but block inline scripts. The page varies per person, so it drops `content-length` and sends
 * `cache-control: private, no-store`. Other responses return unchanged, including compressed HTML. `policyHeaders`
 * supplies the effective CSP when the host keeps it outside the Response.
 */
export function injectPageToolsLoader(response: Response, base = "", policyHeaders?: Headers): Response {
  return transformPage(response, () => loaderTag(base, scriptNonce(policyHeaders ?? response.headers)), true)
}

function attribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")
}

function handoffMarkup(handoff: ViteHubPageSessionHandoff, nonce: string | undefined): string {
  const preloads = handoff.session.tools
    .filter(tool => !tool.lazy)
    .map(tool => `<link rel="modulepreload" href="${attribute(tool.script)}"${nonce ? ` nonce="${nonce}"` : ""}>`)
  return `${viteHubPageSessionHandoffScript(handoff, nonce)}${preloads.join("")}`
}

interface PendingHandoff {
  current?: ViteHubPageSessionHandoff
}

const sharedCacheHeader = /^(?:(?:[a-z0-9-]+-)?cdn-cache-control|surrogate-control)$/

const sharedCacheRules = ["isr", "swr", "cache", "prerender"]

function sharedCacheMayStore(request: Request, response: Response): boolean {
  const control = response.headers.get("cache-control")?.toLowerCase() ?? ""
  if (/(?:^|[\s,])(?:public|s-maxage)(?:[\s,=]|$)/.test(control)) return true
  for (const [name] of response.headers) if (sharedCacheHeader.test(name)) return true
  const context: unknown = Reflect.get(request, "context")
  if (context === null || typeof context !== "object" || !Reflect.get(context, "nitro")) return true
  const rules: unknown = Reflect.get(context, "routeRules")
  if (rules === undefined) return false
  if (rules === null || typeof rules !== "object") return true
  return sharedCacheRules.some((name) => {
    const rule: unknown = Reflect.get(rules, name)
    return rule !== undefined && rule !== null && rule !== false
  })
}

export function acceptsHtml(request: Request): boolean {
  return request.headers.get("accept")?.split(",").some((range) => {
    const [type, ...parameters] = range.split(";").map(part => part.trim())
    if (type?.toLowerCase() !== "text/html") return false
    const quality = parameters.find(part => /^q\s*=/i.test(part))?.split("=")[1]?.trim()
    return quality === undefined || (Number(quality) > 0 && Number(quality) <= 1)
  }) === true
}

function mayHandOffSession(request: Request): boolean {
  return request.method === "GET" && !request.headers.has("x-nitro-prerender") && acceptsHtml(request)
    && (request.headers.has("cookie") || request.headers.has("authorization"))
}

function sessionRequestFor(request: Request, base: string, url: URL): { inner: Request, open: string | null, page: string } | undefined {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim().toLowerCase()
  if (forwarded && `${forwarded}:` !== url.protocol) return undefined
  const target = new URL(`${base}${viteHubPageSessionPath}`, url)
  target.searchParams.set("page", url.pathname)
  const activation = url.searchParams.get(viteHubPageToolsQuery)
  if (activation) target.searchParams.set("open", activation)
  const headers = new Headers(request.headers)
  for (const name of [...pageConditions, "origin", "content-length", "content-type", "upgrade-insecure-requests", "sec-fetch-user"]) headers.delete(name)
  headers.set("accept", "application/json")
  headers.set("sec-fetch-site", "same-origin")
  headers.set("sec-fetch-mode", "cors")
  headers.set("sec-fetch-dest", "empty")
  const inner = new Request(target, { headers })
  const runtime: unknown = Reflect.get(request, "runtime")
  if (runtime !== null && typeof runtime === "object") {
    Reflect.set(inner, "runtime", Object.fromEntries(Object.entries(runtime).filter(([key]) => key !== "node")))
  }
  for (const field of ["ip", "waitUntil", "cf"]) {
    const value: unknown = Reflect.get(request, field)
    if (value === undefined) continue
    try { Object.defineProperty(inner, field, { configurable: true, enumerable: true, value }) }
    catch {
      // Non-configurable request properties are checked immediately below.
    }
    if (Reflect.get(inner, field) !== value) return undefined
  }
  setApplicationRequestOrigin(inner, applicationRequestOrigin(request))
  return { inner, open: activation, page: url.pathname }
}

function startHandoff(send: (request: Request) => Promise<unknown>, request: Request, base: string, url: URL): PendingHandoff | undefined {
  const prepared = sessionRequestFor(request, base, url)
  if (!prepared) return undefined
  const { inner, open, page } = prepared
  const pending: PendingHandoff = {}
  const route = `${base}${viteHubPageSessionPath}`
  void (async () => {
    try {
      const response = await send(inner)
      if (!(response instanceof Response) || response.status !== 200 || response.headers.get(sessionCompleteHeader) !== "complete") return
      const session = readViteHubPageSession(await response.json())
      if (session.tools.length > 0) pending.current = { route, page, ...(open ? { open } : {}), session }
    }
    catch {
      // Page tool preflight is best-effort; pages still render without it.
    }
  })()
  return pending
}

interface ReverseEtagEntry {
  base: string
  etag: string
  rawUpstream: string
  tag: string
  upstream: string
}

const etagEncoder = new TextEncoder()
const etagCache = new Map<string, { etag: string, opaque: string }>()
const etagReverseCache = new Map<string, ReverseEtagEntry>()
const bootstrapTagCache = new Map<string, string>()
const maxEtagCacheEntries = 512

function bootstrapTagFor(base: string): string {
  let tag = bootstrapTagCache.get(base)
  if (tag === undefined) {
    tag = viteHubPageToolsInlineScript(base)
    if (bootstrapTagCache.size >= 64) {
      const oldest = bootstrapTagCache.keys().next().value
      if (oldest !== undefined) bootstrapTagCache.delete(oldest)
    }
    bootstrapTagCache.set(base, tag)
  }
  return tag
}

function rememberReverseEtag(opaque: string, entry: ReverseEtagEntry): void {
  etagReverseCache.delete(opaque)
  if (etagReverseCache.size >= maxEtagCacheEntries) {
    const oldest = etagReverseCache.keys().next().value
    if (oldest !== undefined) etagReverseCache.delete(oldest)
  }
  etagReverseCache.set(opaque, entry)
}

function matchReverseEtags(ifNoneMatch: string, base: string): ReverseEtagEntry[] | undefined {
  const candidate = ifNoneMatch.trim()
  if (!candidate || candidate === "*") return undefined
  const tokens = candidate.match(/(?:W\/)?"[^"]*"/g)
  if (!tokens?.length) return undefined
  const expectedTag = bootstrapTagFor(base)
  const matches: ReverseEtagEntry[] = []
  for (const token of tokens) {
    const opaque = token.startsWith("W/") ? token.slice(2) : token
    const entry = etagReverseCache.get(opaque)
    if (!entry || entry.base !== base || entry.tag !== expectedTag) continue
    etagReverseCache.delete(opaque)
    etagReverseCache.set(opaque, entry)
    matches.push(entry)
  }
  return matches.length > 0 ? matches : undefined
}

function computeBootstrapEtag(
  key: string,
  upstream: string,
  tag: string,
  reverse?: { base: string, rawUpstream: string },
): Promise<{ etag: string, opaque: string }> {
  return crypto.subtle.digest("SHA-256", etagEncoder.encode(JSON.stringify([upstream, tag]))).then((digest) => {
    const opaque = `"vh-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}"`
    const derived = { etag: `W/${opaque}`, opaque }
    if (etagCache.size >= maxEtagCacheEntries) {
      const oldest = etagCache.keys().next().value
      if (oldest !== undefined) etagCache.delete(oldest)
    }
    etagCache.set(key, derived)
    if (reverse) rememberReverseEtag(opaque, { base: reverse.base, etag: derived.etag, rawUpstream: reverse.rawUpstream, tag, upstream })
    return derived
  })
}

function deriveBootstrapEtag(
  upstream: string,
  tag: string,
  reverse?: { base: string, rawUpstream: string },
): { etag: string, opaque: string } | Promise<{ etag: string, opaque: string }> {
  const key = `${upstream}\0${tag}`
  const cached = etagCache.get(key)
  if (cached) {
    etagCache.delete(key)
    etagCache.set(key, cached)
    if (reverse) rememberReverseEtag(cached.opaque, { base: reverse.base, etag: cached.etag, rawUpstream: reverse.rawUpstream, tag, upstream })
    return cached
  }
  return computeBootstrapEtag(key, upstream, tag, reverse)
}

function isRevalidatablePage(response: Response, request: Request): boolean {
  return request.method === "HEAD" ? rewritableHtmlHeaders(response) : rewritablePage(response)
}

async function injectPageScriptWithRevalidation(
  response: Response,
  request: Request,
  script: () => string,
  ifNoneMatch: string | null,
  reverseBase?: string,
): Promise<Response> {
  if (!isRevalidatablePage(response, request)) return response
  const head = request.method === "HEAD"
  const tag = script()
  const rawUpstream = response.headers.get("etag")?.trim() ?? ""
  const upstream = /^(?:W\/)?("[\x21\x23-\x7e\x80-\xff]*")$/.exec(rawUpstream)?.[1]
  const control = response.headers.get("cache-control") ?? ""
  if ((request.method !== "GET" && !head) || request.headers.has("authorization") || request.headers.has("cookie")
    || response.headers.has("set-cookie") || /(?:^|,)\s*(?:private|no-store)\s*(?:[=,]|$)/i.test(control) || !upstream) {
    if (head) {
      void response.body?.cancel().catch(() => undefined)
      return new Response(null, { headers: transformedPageHeaders(response, false), status: response.status, statusText: response.statusText })
    }
    return transformPage(response, () => tag, false)
  }
  const { etag, opaque } = await deriveBootstrapEtag(upstream, tag, reverseBase !== undefined ? { base: reverseBase, rawUpstream } : undefined)
  const candidate = ifNoneMatch?.trim()
  if (candidate === "*" || candidate?.match(/(?:W\/)?"[^"]*"/g)?.some(value => value === opaque || value === etag)) {
    const headers = transformedPageHeaders(response, false, etag)
    void response.body?.cancel().catch(() => undefined)
    return new Response(null, { headers, status: 304 })
  }
  if (head) {
    void response.body?.cancel().catch(() => undefined)
    return new Response(null, { headers: transformedPageHeaders(response, false, etag), status: response.status, statusText: response.statusText })
  }
  return transformPage(response, () => tag, false, undefined, etag)
}

function injectPageToolsBootstrap(response: Response, request: Request, base: string, ifNoneMatch: string | null): Promise<Response> {
  const nonce = scriptNonce(response.headers)
  return injectPageScriptWithRevalidation(
    response,
    request,
    () => nonce ? viteHubPageToolsInlineScript(base, nonce) : bootstrapTagFor(base),
    ifNoneMatch,
    nonce === undefined ? base : undefined,
  )
}

/** Options for deriving a revalidatable ETag and answering `304 Not Modified` when injecting a ViteHub page script. */
export interface ViteHubPageScriptOptions {
  /** The incoming request, used to check method and credential headers (`Cookie`, `Authorization`). */
  request: Request
  /** Saved `If-None-Match` header when the caller stripped conditional headers before upstream fetch. Defaults to `request.headers.get("if-none-match")`. */
  ifNoneMatch?: string | null
  /** Effective CSP headers when the host keeps them outside the Response. */
  policyHeaders?: Headers
}

/**
 * Inserts another ViteHub script before `</body>` of an HTML page by the rules of the page tools bootstrap, such as the
 * Hosted Comments loader of an app without app Comments. `script` gets the nonce of the response policy. Its tag must
 * have the `data-vitehub-page-tools` attribute: a page that already has a page tools script gets no second one, and the
 * nonce of a meta policy goes before that attribute. The page keeps its cache policy. When `options` is passed, derives
 * a cached weak ETag from the upstream ETag and injected script tag and short-circuits `304 Not Modified` without
 * streaming when `If-None-Match` matches.
 */
export function injectViteHubPageScript(response: Response, script: (nonce: string | undefined) => string, policyHeaders?: Headers): Response
export function injectViteHubPageScript(response: Response, script: (nonce: string | undefined) => string, options: ViteHubPageScriptOptions): Promise<Response>
export function injectViteHubPageScript(
  response: Response,
  script: (nonce: string | undefined) => string,
  policyOrOptions?: Headers | ViteHubPageScriptOptions,
): Response | Promise<Response> {
  if (policyOrOptions && !(policyOrOptions instanceof Headers)) {
    return injectPageScriptWithRevalidation(
      response,
      policyOrOptions.request,
      () => script(scriptNonce(policyOrOptions.policyHeaders ?? response.headers)),
      policyOrOptions.ifNoneMatch !== undefined ? policyOrOptions.ifNoneMatch : policyOrOptions.request.headers.get("if-none-match"),
    )
  }
  return transformPage(response, () => script(scriptNonce(policyOrOptions ?? response.headers)), false)
}

const pageBodyHeaders = ["content-length", "etag", "last-modified"]
const pageConditions = ["if-none-match", "if-modified-since"]

function hasPageConditions(request: Request): boolean {
  return pageConditions.some(name => request.headers.has(name))
}

function revalidatesPage(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false
  return acceptsHtml(request) && hasPageConditions(request)
}

function nodeRequestHeaders(request: Request): Record<string, unknown> | undefined {
  const runtime: unknown = Reflect.get(request, "runtime")
  if (typeof runtime !== "object" || runtime === null) return undefined
  const node: unknown = Reflect.get(runtime, "node")
  if (typeof node !== "object" || node === null) return undefined
  const req: unknown = Reflect.get(node, "req")
  if (typeof req !== "object" || req === null) return undefined
  const headers: unknown = Reflect.get(req, "headers")
  // SAFETY: IncomingMessage headers are a plain object of header names.
  return typeof headers === "object" && headers !== null ? headers as Record<string, unknown> : undefined
}

function withoutPageConditions(request: Request): Request {
  try {
    for (const name of pageConditions) request.headers.delete(name)
    const nodeHeaders = nodeRequestHeaders(request)
    if (nodeHeaders) for (const name of pageConditions) delete nodeHeaders[name]
    return request
  }
  catch {
    const headers = new Headers(request.headers)
    for (const name of pageConditions) headers.delete(name)
    return new Request(request, { headers })
  }
}

function withUpstreamIfNoneMatch(request: Request, upstreamIfNoneMatch: string): Request {
  try {
    request.headers.set("if-none-match", upstreamIfNoneMatch)
    request.headers.delete("if-modified-since")
    const nodeHeaders = nodeRequestHeaders(request)
    if (nodeHeaders) {
      nodeHeaders["if-none-match"] = upstreamIfNoneMatch
      delete nodeHeaders["if-modified-since"]
    }
    return request
  }
  catch {
    const headers = new Headers(request.headers)
    headers.set("if-none-match", upstreamIfNoneMatch)
    headers.delete("if-modified-since")
    return new Request(request, { headers })
  }
}

/**
 * Removes `If-None-Match` and `If-Modified-Since` from a conditional HTML request before forwarding it upstream,
 * returning the saved validator and a restore function to call in a finally block after the upstream fetch.
 */
export function stripViteHubPageConditions(request: Request): { request: Request, ifNoneMatch: string | null, restore: () => void } {
  const ifNoneMatch = request.headers.get("if-none-match")
  const ifModifiedSince = request.headers.get("if-modified-since")
  const nodeHeaders = nodeRequestHeaders(request)
  const saved = nodeHeaders && Object.fromEntries(pageConditions.filter(name => Object.hasOwn(nodeHeaders, name)).map(name => [name, nodeHeaders[name]]))
  const stripped = withoutPageConditions(request)
  function restore() {
    if (stripped === request) {
      if (ifNoneMatch !== null) request.headers.set("if-none-match", ifNoneMatch)
      if (ifModifiedSince !== null) request.headers.set("if-modified-since", ifModifiedSince)
    }
    if (nodeHeaders && saved) Object.assign(nodeHeaders, saved)
  }
  return { request: stripped, ifNoneMatch, restore }
}

function htmlCharset(type: string): string | undefined {
  return /;\s*charset\s*=\s*"?([^";]*)/i.exec(type)?.[1]?.trim()
}

function isHtmlPage(response: Response): boolean {
  return response.status === 200 && (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")
}

function rewritableHtmlHeaders(response: Response): boolean {
  if (!isHtmlPage(response) || response.headers.has("content-range")) return false
  const type = response.headers.get("content-type") ?? ""
  const encoding = response.headers.get("content-encoding")
  if (encoding && encoding.toLowerCase() !== "identity") return false
  return /^utf-?8$/i.test(htmlCharset(type) ?? "")
}

function rewritablePage(response: Response): boolean {
  return Boolean(response.body) && rewritableHtmlHeaders(response)
}

function transformedPageHeaders(response: Response, personal: boolean, etag?: string): Headers {
  const headers = new Headers(response.headers)
  for (const name of pageBodyHeaders) headers.delete(name)
  if (personal) headers.set("cache-control", "private, no-store")
  if (etag) {
    headers.set("etag", etag)
    const vary = headers.get("vary")
    if (!vary) headers.set("vary", "Accept-Encoding")
    else if (!/(?:^|,)\s*(?:\*|accept-encoding)\s*(?:,|$)/i.test(vary)) headers.append("vary", "Accept-Encoding")
  }
  return headers
}

function transformPage(response: Response, tag: () => string, personal: boolean, late?: (nonce: string | undefined) => string, etag?: string): Response {
  if (!response.body || !rewritablePage(response)) return response
  const headers = transformedPageHeaders(response, personal, etag)
  return new Response(response.body.pipeThrough(pageToolsHtmlTransform(tag(), late)), { headers, status: response.status, statusText: response.statusText })
}

/** How the app installs the page tools. */
export interface ViteHubPageToolsInstallOptions {
  /** The app base, such as `/portal/` from the Vite `base`. The loader tag uses it. Default: the root. */
  base?: string
  /**
   * The origins that serve the page tools, such as `["https://shop.example.com"]` from `vitehub({ publicUrl })`. Pages
   * on another hostname of the same deployment get no pill, and the page tools route answers 404 there. A function is
   * called for each request, so it can read the bindings of a Cloudflare Worker. Default: every origin.
   */
  origins?: readonly string[] | (() => readonly string[])
  /** Opt in only when all page tools and the account reader see equivalent inputs on both requests and HTML stays private. */
  sessionHandoff?: boolean
}

/**
 * Adds the page tools to the HTML pages of a Nitro app when at least one tool is registered. A request with the hint
 * gets the loader script, and the page is sent with `cache-control: private, no-store`. Every other page gets the
 * bootstrap, a short inline script that loads the loader in the browser only when the hint appears there. The
 * bootstrap is in prerendered pages too, so a host that serves them as static files, such as Cloudflare Workers
 * static assets, still shows the pill. Call it from each owner's Nitro plugin: it installs once per app, whatever the
 * number of calls. It reads that app's registry and configured base on each request, so plugin order does not matter.
 * It binds each request to the app in Nitro's `request` hook too, since another wrapper of `fetch` may pass a copy of
 * the request inward, such as the `security` policy of `vite-hub` on Node.js.
 *
 * With `sessionHandoff` enabled, it asks the session route beside the render for a navigation with credentials and puts a
 * complete answer with at least one tool in the page: every visitor check and the account reader answered without
 * throwing, so the tools and the account that it leaves out are the decision for this visitor. A page that a shared cache may
 * store gets none: its headers say so (`public`, `s-maxage`, `Surrogate-Control`, any `*CDN-Cache-Control`), or the
 * route rules that Nitro set on `request.context` have `isr`, `swr`, `cache` or `prerender`, which some presets turn
 * into CDN headers after this point. A request without Nitro's `context.nitro`, such as a copy that another wrapper
 * passed inward, has unknown rules and gets none. The server's request keeps the credentials and the host's request
 * context (`runtime` without the Node.js request, `ip`, `waitUntil`, Cloudflare's `cf`). An app must not opt in if a
 * browser-only input can change the session, or if a CDN can override the private cache policy. A proxy scheme that
 * differs from the URL is left to the loader, since a `trustProxy`
 * hook changes the URL of a real Node.js request and not of a copy.
 */
export function installViteHubPageTools(nitroApp: unknown, options: ViteHubPageToolsInstallOptions = {}): void {
  if (!isRecord(nitroApp)) return
  const { installed, bases } = state()
  if (options.base !== undefined) bases.set(nitroApp, viteHubBasePath(options.base))
  if (options.origins !== undefined) (state().origins ??= new WeakMap()).set(nitroApp, options.origins)
  if (options.sessionHandoff === true) (state().sessionHandoffs ??= new WeakSet()).add(nitroApp)
  if (installed.has(nitroApp)) return
  installed.add(nitroApp)

  const hooks: unknown = Reflect.get(nitroApp, "hooks")
  const hook: unknown = hooks && typeof hooks === "object" ? Reflect.get(hooks, "hook") : undefined
  if (hook instanceof Function) {
    Reflect.apply(hook, hooks, ["request", (event: { req?: unknown } | undefined) => {
      if (event?.req instanceof Request) state().apps.set(event.req, nitroApp)
    }])
  }

  const owner = nitroFetchOwner(nitroApp)
  const fetch = owner.fetch
  if (fetch instanceof Function) {
    Reflect.set(owner, "fetch", async (request: Request, ...rest: unknown[]) => {
      const base = state().bases.get(nitroApp) ?? ""
      const isRequest = request instanceof Request
      const conditional = isRequest && hasPageConditions(request)
      const handing = isRequest && state().sessionHandoffs?.has(nitroApp) === true && mayHandOffSession(request)
      let parsedUrl: URL | undefined
      const requestUrl = (): URL => parsedUrl ??= new URL(request.url)
      const early = conditional || handing ? pageAddition(nitroApp, request, base, requestUrl()) : undefined
      const pending = handing && early === "loader" ? startHandoff(async (inner: Request): Promise<unknown> => {
        state().apps.set(inner, nitroApp)
        return await Reflect.apply(fetch, owner, [inner])
      }, request, base, requestUrl()) : undefined
      const revalidates = early && revalidatesPage(request)
      const ifNoneMatch = isRequest ? request.headers.get("if-none-match") : null
      const reverseMatches = revalidates
        && early === "bootstrap"
        && ifNoneMatch
        && (request.method === "GET" || request.method === "HEAD")
        && !request.headers.has("authorization")
        && !request.headers.has("cookie")
        ? matchReverseEtags(ifNoneMatch, base)
        : undefined
      if (revalidates) {
        request = reverseMatches
          ? withUpstreamIfNoneMatch(request, reverseMatches.map(entry => entry.rawUpstream).join(", "))
          : withoutPageConditions(request)
      }
      if (request instanceof Request) state().apps.set(request, nitroApp)
      let response: unknown = await Reflect.apply(fetch, owner, [request, ...rest])
      if (reverseMatches && response instanceof Response && response.status === 304) {
        const control = response.headers.get("cache-control") ?? ""
        const responseUpstream = /^(?:W\/)?("[\x21\x23-\x7e\x80-\xff]*")$/.exec(response.headers.get("etag") ?? "")?.[1]
        const matched = responseUpstream
          ? reverseMatches.find(entry => entry.upstream === responseUpstream)
          : reverseMatches.length === 1 ? reverseMatches[0] : undefined
        if (matched
          && scriptNonce(response.headers) === undefined
          && !response.headers.has("set-cookie")
          && !/(?:^|,)\s*(?:private|no-store)\s*(?:[=,]|$)/i.test(control)) {
          return new Response(null, { headers: transformedPageHeaders(response, false, matched.etag), status: 304, statusText: response.statusText })
        }
        request = withoutPageConditions(request)
        state().apps.set(request, nitroApp)
        response = await Reflect.apply(fetch, owner, [request, ...rest])
      }
      if (!(response instanceof Response) || !(request instanceof Request) || !isHtmlPage(response)) return response
      const addition = conditional || handing ? early : pageAddition(nitroApp, request, base, requestUrl())
      if (addition === "loader") {
        const handoff = pending && !sharedCacheMayStore(request, response) ? pending : undefined
        const late = handoff && ((nonce: string | undefined) => handoff.current ? handoffMarkup(handoff.current, nonce) : "")
        return transformPage(response, () => loaderTag(base, scriptNonce(response.headers)), true, late)
      }
      return addition === "bootstrap" ? injectPageToolsBootstrap(response, request, base, ifNoneMatch) : response
    })
    return
  }
}
