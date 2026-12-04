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
  // Optional: a copy of this module from an older release may have made the slot without it.
  origins?: WeakMap<object, readonly string[] | (() => readonly string[])>
  grants?: Map<string, ViteHubPageGrant>
  siteVisitor?: ViteHubSiteVisitorReader
  // Optional: a copy of this module from an older release may have made the slot without it.
  accounts?: WeakMap<object, ViteHubPageAccountReader>
  sessionHandoffs?: WeakSet<object>
}

/**
 * Reads the person who is signed in to the app, for the account menu of the pill. It returns `undefined` for a visitor
 * without a session. The owner of the app's Auth registers it, such as the Console of `vite-hub`.
 */
export type ViteHubPageAccountReader = (visitor: ViteHubPageToolVisitor) => Promise<ViteHubPageAccount | undefined>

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

/** The account of a visitor, none without a reader or a session, and `failed` when the reader throws. */
async function readAccount(nitroApp: object, request: Request): Promise<{ account?: ViteHubPageAccount, failed?: true }> {
  const read = state().accounts?.get(nitroApp)
  if (!read) return {}
  try {
    const account = readViteHubPageAccount(await read({ request }))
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

/** Whether the app serves its page tools on the origin of the request. Every origin counts for an app without `origins`. */
function servesOrigin(nitroApp: object, request: Request): boolean {
  const origins = state().origins?.get(nitroApp) ?? []
  return matchesPublicOrigin(request, typeof origins === "function" ? origins() : origins)
}

/** The path of a URL below the app base. A path outside the base stays as it is. */
function pathBelow(base: string, pathname: string): string {
  return base && (pathname === base || pathname.startsWith(`${base}/`)) ? pathname.slice(base.length) || "/" : pathname
}

/** Whether a URL is an app page that can get the page tools: inside the app base, and not under `/_vitehub` or `/api`. */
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

/**
 * What ViteHub adds to the page of this request: the loader for a request with the hint, the bootstrap for any other
 * page, or nothing when no tool is registered or the path is not a page.
 */
function pageAddition(nitroApp: object, request: Request, base: string): "loader" | "bootstrap" | undefined {
  const url = new URL(request.url)
  if ((state().tools.get(nitroApp)?.size ?? 0) === 0 || !isPagePath(url, base)) return undefined
  // The prerenderer asks on a made-up origin. A host serves the prerendered page on the public origin.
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
  const tools = registered.flatMap((registeredTool, index) => {
    const check = checks[index]
    if (check !== true && check !== "lazy") return []
    const { allowed: _allowed, grants: _grants, ...tool } = registeredTool
    return [{ ...tool, ...(check === "lazy" ? { lazy: true } : {}), script: withViteHubBase(base, tool.script) }]
  })
  const { account, failed } = tools.length > 0 ? await readAccount(nitroApp, request) : {}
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

function acceptsHtml(request: Request): boolean {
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

function sessionRequestFor(request: Request, base: string): Request | undefined {
  const url = new URL(request.url)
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
    catch {}
    if (Reflect.get(inner, field) !== value) return undefined
  }
  setApplicationRequestOrigin(inner, applicationRequestOrigin(request))
  return inner
}

function startHandoff(send: (request: Request) => Promise<unknown>, request: Request, base: string): PendingHandoff | undefined {
  const inner = sessionRequestFor(request, base)
  if (!inner) return undefined
  const pending: PendingHandoff = {}
  const route = `${base}${viteHubPageSessionPath}`
  const page = new URL(request.url).pathname
  void (async () => {
    try {
      const response = await send(inner)
      if (!(response instanceof Response) || response.status !== 200 || response.headers.get(sessionCompleteHeader) !== "complete") return
      const session = readViteHubPageSession(await response.json())
      const open = new URL(inner.url).searchParams.get("open")
      if (session.tools.length > 0) pending.current = { route, page, ...(open ? { open } : {}), session }
    }
    catch {}
  })()
  return pending
}

/**
 * Inserts the page tools bootstrap, `viteHubPageToolsInlineScript()`, before `</body>` of an HTML page for a request
 * without the hint, with the response policy's nonce when present. The bootstrap is the same for every visitor, so the
 * page keeps its cache policy. Body validators are removed because they describe the upstream HTML. A page that
 * already has a page tools script, such as a prerendered page, gets no second one. Other responses return unchanged,
 * including compressed HTML and pages without an explicit UTF-8 charset.
 */
function injectPageToolsBootstrap(response: Response, base = "", policyHeaders?: Headers): Response {
  return transformPage(response, () => viteHubPageToolsInlineScript(base, scriptNonce(policyHeaders ?? response.headers)), false)
}

/**
 * Inserts another ViteHub script before `</body>` of an HTML page by the rules of the page tools bootstrap, such as the
 * Hosted Comments loader of an app without app Comments. `script` gets the nonce of the response policy. Its tag must
 * have the `data-vitehub-page-tools` attribute: a page that already has a page tools script gets no second one, and the
 * nonce of a meta policy goes before that attribute. The page keeps its cache policy.
 */
export function injectViteHubPageScript(response: Response, script: (nonce: string | undefined) => string, policyHeaders?: Headers): Response {
  return transformPage(response, () => script(scriptNonce(policyHeaders ?? response.headers)), false)
}

// These describe the upstream body, not the HTML after adding or updating a page tools script.
const pageBodyHeaders = ["content-length", "etag", "last-modified"]
const pageConditions = ["if-none-match", "if-modified-since"]

function hasPageConditions(request: Request): boolean {
  return pageConditions.some(name => request.headers.has(name))
}

/** Whether a request is a page navigation with validators, which must reach the app without them. */
function revalidatesPage(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false
  // Browser navigations explicitly accept HTML. Resource requests with other or wildcard Accept values must
  // retain their validators: their paths alone cannot tell us whether the response will be transformed.
  return acceptsHtml(request) && hasPageConditions(request)
}

/** The headers of the Node.js request that srvx keeps under `runtime.node.req`, when there is one. */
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
    // In place: on Node.js, srvx passes its own request class, which `new Request()` cannot copy, and which carries
    // fields that a copy would lose, such as `ip` and `waitUntil`.
    for (const name of pageConditions) request.headers.delete(name)
    // srvx keeps a separate header store on the Node request, and Nitro's Node-format routes read that one.
    const nodeHeaders = nodeRequestHeaders(request)
    if (nodeHeaders) for (const name of pageConditions) delete nodeHeaders[name]
    return request
  }
  catch {
    // The headers of an incoming request on Cloudflare Workers cannot change, and that request is a native one.
    const headers = new Headers(request.headers)
    for (const name of pageConditions) headers.delete(name)
    return new Request(request, { headers })
  }
}

function htmlCharset(type: string): string | undefined {
  return /;\s*charset\s*=\s*"?([^";]*)/i.exec(type)?.[1]?.trim()
}

/** Whether a response is an HTML page that can get a page tools script. It reads the status and type, not the body. */
function isHtmlPage(response: Response): boolean {
  return response.status === 200 && (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html")
}

function transformPage(response: Response, tag: () => string, personal: boolean, late?: (nonce: string | undefined) => string): Response {
  // On Node.js, reading `body` makes srvx build a web Response and stream it, so the checks that need no body go first.
  if (!isHtmlPage(response) || !response.body) return response
  const type = response.headers.get("content-type") ?? ""
  const encoding = response.headers.get("content-encoding")
  if (encoding && encoding.toLowerCase() !== "identity") return response
  const charset = htmlCharset(type)
  // A missing HTTP charset can select a legacy encoding through HTML metadata or browser fallback sniffing.
  if (!/^utf-?8$/i.test(charset ?? "")) return response
  const headers = new Headers(response.headers)
  for (const name of pageBodyHeaders) headers.delete(name)
  if (personal) headers.set("cache-control", "private, no-store")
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
 * It wraps `nitroApp.fetch`, the Web entry that every preset and the prerenderer call. The tag uses `options.base`.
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
  if (nitroApp === null || typeof nitroApp !== "object") return
  const { installed, bases } = state()
  if (options.base !== undefined) bases.set(nitroApp, viteHubBasePath(options.base))
  if (options.origins !== undefined) (state().origins ??= new WeakMap()).set(nitroApp, options.origins)
  if (options.sessionHandoff === true) (state().sessionHandoffs ??= new WeakSet()).add(nitroApp)
  if (installed.has(nitroApp)) return
  installed.add(nitroApp)

  // The hook gets the `event.req` that the routes get, even when an inner wrapper of `fetch` copied the request.
  const hooks: unknown = Reflect.get(nitroApp, "hooks")
  const hook: unknown = hooks && typeof hooks === "object" ? Reflect.get(hooks, "hook") : undefined
  if (hook instanceof Function) {
    Reflect.apply(hook, hooks, ["request", (event: { req?: unknown } | undefined) => {
      if (event?.req instanceof Request) state().apps.set(event.req, nitroApp)
    }])
  }

  const fetch: unknown = Reflect.get(nitroApp, "fetch")
  if (fetch instanceof Function) {
    Reflect.set(nitroApp, "fetch", async (request: Request, ...rest: unknown[]) => {
      const base = state().bases.get(nitroApp) ?? ""
      // An upstream 304 on a document request could reuse a page cached before this bootstrap was deployed, so a
      // request with validators is checked before the app answers. Any other request is checked only when the app
      // answers with an HTML page, so JSON and other responses skip parsing the request URL.
      const conditional = request instanceof Request && hasPageConditions(request)
      const handing = state().sessionHandoffs?.has(nitroApp) === true && request instanceof Request && mayHandOffSession(request)
      const early = conditional || handing ? pageAddition(nitroApp, request, base) : undefined
      const pending = handing && early === "loader" ? startHandoff(async (inner: Request): Promise<unknown> => {
        state().apps.set(inner, nitroApp)
        return await Reflect.apply(fetch, nitroApp, [inner])
      }, request, base) : undefined
      if (early && revalidatesPage(request)) request = withoutPageConditions(request)
      // Nitro 3 preserves the Web request as event.req. Each request carries its own app binding.
      if (request instanceof Request) state().apps.set(request, nitroApp)
      const response: unknown = await Reflect.apply(fetch, nitroApp, [request, ...rest])
      if (!(response instanceof Response) || !(request instanceof Request) || !isHtmlPage(response)) return response
      const addition = conditional || handing ? early : pageAddition(nitroApp, request, base)
      if (addition === "loader") {
        const handoff = pending && !sharedCacheMayStore(request, response) ? pending : undefined
        const late = handoff && ((nonce: string | undefined) => handoff.current ? handoffMarkup(handoff.current, nonce) : "")
        return transformPage(response, () => loaderTag(base, scriptNonce(response.headers)), true, late)
      }
      return addition === "bootstrap" ? injectPageToolsBootstrap(response, base) : response
    })
    return
  }
}
