import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { registerViteHubPageTool, respondViteHubPageSession } from "@vite-hub/internal/runtime/page-tools"
import { readViteHubPageSession } from "@vite-hub/internal/runtime/page-tools-shared"
import { isSiteIntent, signSiteHandoff, siteStateHash, signSiteToken } from "@vite-hub/internal/site-token"

import { defineComments } from "../../comments/dist/index.js"
import { createCommentsHandler, defineCommentsPlugin } from "../../comments/dist/runtime/index.js"
import { consoleSiteAccessUrl } from "../src/console/runtime/client/project-link.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"
import { consoleOperationRegistry, installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import { installConsolePill } from "../src/console/runtime/server/pill.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { siteAccessOperations } from "../src/console/runtime/server/site-access-operation.ts"
import siteAccessRoute, { siteActionRoute } from "../src/console/runtime/server/site.ts"
import { consoleEntryRoute, hostedCommentsEntryRoute, siteEntryPage, siteEntryRoute } from "../src/console/runtime/server/site-entry.ts"
import { consoleRoutes } from "../src/console/runtime/server/routes.ts"
import { readConsoleSiteVisitor, siteCookieNames, siteSessionLifetime } from "../src/console/runtime/server/site-visitor.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { consoleTestKey, signedRpcRequest } from "./support/console-signature.ts"
import { siteActionBrowser } from "./support/site-token.ts"
import { operationRpcResponseResult } from "../../internal/test-utils/operation-rpc.ts"

import type { SiteTokenClaims } from "@vite-hub/internal/site-token"
import type { ConsoleCallerUser } from "@vite-hub/internal/console-signature"

const origin = "http://localhost:5173"
const ada: ConsoleCallerUser = { email: "ada@example.com", id: "console-ada", name: "Ada" }
const key = await consoleTestKey("CONSOLE_01234567")
const other = await consoleTestKey("CONSOLE_OTHER")

function setCookies(response: Response): Record<string, string> {
  return Object.fromEntries(response.headers.getSetCookie().map((line) => {
    const pair = line.split(";")[0]!
    const at = pair.indexOf("=")
    return [pair.slice(0, at), line]
  }))
}

function cookieValue(line: string | undefined): string {
  const pair = (line ?? "").split(";")[0]!
  return pair.slice(pair.indexOf("=") + 1)
}

async function startVisit(page = "/docs", base = "", cookie = "") {
  const response = await siteAccessRoute.fetch(new Request(`${origin}${base}/_vitehub/site?${new URLSearchParams({ return: page })}`, { headers: { cookie } }))
  const stateCookie = response.headers.getSetCookie()[0]?.split(";")[0] ?? ""
  return { response, state: cookieValue(stateCookie), stateCookie, location: new URL(response.headers.get("location") ?? "", origin) }
}

async function token(state: string, claims: Partial<Omit<SiteTokenClaims, "iat" | "exp">> = {}, options: { now?: number, signer?: typeof key.key } = {}): Promise<string> {
  return await signSiteToken({
    key: options.signer ?? key.key,
    claims: { aud: origin, sub: "console-ada", name: "Ada", email: "ada@example.com", roles: ["console", "comments-write"], kind: "site", path: "/docs?tab=1", state: await siteStateHash(state), ...claims },
    ...(options.now === undefined ? {} : { now: options.now }),
  })
}

async function finish(value: string, state: string, base = "", cookie = `__Host-vitehub-site-state=${state}`): Promise<Response> {
  return await siteAccessRoute.fetch(new Request(`${origin}${base}/_vitehub/site?${new URLSearchParams({ token: value })}`, { headers: { cookie } }))
}

async function signIn(claims: Partial<Omit<SiteTokenClaims, "iat" | "exp">> = {}): Promise<string> {
  const { state } = await startVisit()
  const response = await finish(await token(state, claims), state)
  expect(response.status).toBe(303)
  return `__Host-vitehub-site=${cookieValue(setCookies(response)["__Host-vitehub-site"])}`
}

beforeEach(() => {
  for (const [name, value] of Object.entries(key.env)) vi.stubEnv(name, value)
  installConsoleAccess({ mode: "token" })
  installConsoleSections("console-site", ["site", "logs"])
  registerViteHubPageTool({}, {
    id: "comments",
    label: "Comments",
    icon: "i-lucide-message-square-text",
    script: "/comments.js",
    grants: [{ id: "comments-read", label: "Read comments" }, { id: "comments-write", label: "Write comments", description: "Write and reply." }],
    allowed: async () => true,
  })
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.console.access"))
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.page-tools"))
  installConsoleDevelopment("/app", false)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("GET /_vitehub/site?return=", () => {
  it("uses the configured Console for app visits and the signed issuer for handoffs", async () => {
    vi.stubGlobal("__VITEHUB_CONSOLE_URL__", "https://self-hosted.example.com")
    expect((await startVisit()).location.origin).toBe("https://self-hosted.example.com")
    const app = `${origin}/portal`
    const issuer = "https://console.vitehub.dev"
    const url = await signSiteHandoff({ app, issuer, project: "hosted-project", path: "/docs?tab=1", key: key.key })
    expect(url).toBeDefined()
    const response = await siteAccessRoute.fetch(new Request(url!))
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get("location")!)
    const names = await siteCookieNames("/portal")
    const state = cookieValue(setCookies(response)[names.state])
    expect(state).toMatch(/^[\w-]{43}$/)
    expect(`${location.origin}${location.pathname}`).toBe(`${issuer}/visit`)
    expect(Object.fromEntries(location.searchParams)).toEqual({ app, project: "hosted-project", return: "/docs?tab=1", state: await siteStateHash(state) })

    for (const [name, value] of [["issuer", "https://other.example.com"], ["project", "other-project"], ["return", "/other"]] as const) {
      const tampered = new URL(url!)
      tampered.searchParams.set(name, value)
      expect((await siteAccessRoute.fetch(new Request(tampered))).status).toBe(400)
    }
    expect((await siteAccessRoute.fetch(new Request(`${app}/_vitehub/site?issuer=${encodeURIComponent(issuer)}`))).status).toBe(400)
  })

  it("refuses Site access on plain http beyond loopback, where the browser drops its Secure cookies", async () => {
    const lan = "http://192.168.0.43:4749"
    for (const query of ["return=/docs", "token=vst1.x", "intent=preview&return=/docs"]) {
      const response = await siteAccessRoute.fetch(new Request(`${lan}/_vitehub/site?${query}`))
      expect(response.status).toBe(403)
      expect(response.headers.getSetCookie()).toEqual([])
      const page = await response.text()
      expect(page).toContain("CONSOLE_SITE_ORIGIN_INSECURE")
      expect(page).toContain("HTTPS")
    }
    expect((await siteAccessRoute.fetch(new Request("https://192.168.0.43:4749/_vitehub/site?return=/docs"))).status).toBe(303)
    expect((await siteAccessRoute.fetch(new Request("http://127.0.0.1:4749/_vitehub/site?return=/docs"))).status).toBe(303)
  })

  it("keeps a state in a cookie and sends the browser to the Console visit URL with the hash of the state", async () => {
    const { response, state, location } = await startVisit("/docs?tab=1")
    expect(response.status).toBe(303)
    expect(state).toMatch(/^[\w-]{43}$/)
    expect(setCookies(response)["__Host-vitehub-site-state"]).toBe(`__Host-vitehub-site-state=${state}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`)
    expect(`${location.origin}${location.pathname}`).toBe("https://console.vitehub.dev/visit")
    expect(Object.fromEntries(location.searchParams)).toEqual({ app: origin, state: await siteStateHash(state), return: "/docs?tab=1" })
  })

  it.each([false, true])("signs in for a Console thread link with an existing app cookie: %s", async (existing) => {
    const project = { id: "project-a", url: origin }
    const path = "/docs?comment=7"
    const cookie = existing ? await signIn() : ""
    const response = await siteAccessRoute.fetch(new Request(consoleSiteAccessUrl(project, path), { headers: { cookie } }))
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get("location")!)
    expect(location.pathname).toBe("/visit")
    expect(location.searchParams.get("return")).toBe(path)
    expect(location.searchParams.get("project")).toBe(project.id)
    const state = cookieValue(setCookies(response)["__Host-vitehub-site-state"])
    const signed = await finish(await token(state, { path, roles: ["console", "comments-read"] }), state)
    expect(signed.headers.get("location")).toBe(`${origin}${path}&vitehub`)
    const session = signed.headers.getSetCookie().find(line => line.startsWith("__Host-vitehub-site="))?.split(";")[0] ?? ""
    const visitor = await readConsoleSiteVisitor(new Request(`${origin}${path}`, { headers: { cookie: session } }))
    expect(visitor?.roles).toEqual(["console", "comments-read"])
  })

  it("sends a draft link to the Console visit in one hop, with its own intent and the target of the preview", async () => {
    const draft = { section: "content", collection: "posts", id: "blog/hello" }
    for (const route of [siteAccessRoute, siteActionRoute]) {
      const response = await route.fetch(new Request(`${origin}/_vitehub/site?${new URLSearchParams({ kind: "preview", ...draft })}`))
      expect(response.status).toBe(303)
      const location = new URL(response.headers.get("location")!)
      const intent = location.searchParams.get("intent")!
      expect(isSiteIntent(intent)).toBe(true)
      const stateCookie = setCookies(response)[`__Host-vitehub-site-state-${intent}`]!
      expect(stateCookie).toMatch(/Max-Age=120; HttpOnly; Secure; SameSite=Lax$/)
      expect(Object.keys(setCookies(response))).toEqual([`__Host-vitehub-site-state-${intent}`])
      expect(`${location.origin}${location.pathname}`).toBe("https://console.vitehub.dev/visit")
      expect(Object.fromEntries(location.searchParams)).toEqual({ app: origin, state: await siteStateHash(cookieValue(stateCookie)), return: "/", intent, kind: "preview", ...draft })
    }
  })

  it("refuses a draft link without a complete target, and sets no cookie", async () => {
    for (const query of ["kind=preview", "kind=preview&section=content&collection=posts", "kind=other&section=content&collection=posts&id=hello"]) {
      const response = await siteActionRoute.fetch(new Request(`${origin}/_vitehub/site?${query}`))
      expect(response.status, query).toBe(400)
      expect(response.headers.getSetCookie()).toEqual([])
    }
  })

  it("keeps the state of this browser, so the visit of another tab still ends here", async () => {
    const first = await startVisit()
    const second = await startVisit("/other", "", first.stateCookie)
    expect(second.state).toBe(first.state)
    const one = await finish(await token(first.state), first.state)
    expect(one.status).toBe(303)
    expect(setCookies(one)["__Host-vitehub-site-state"]).toBeUndefined()
    const two = await finish(await token(second.state, { path: "/other" }), second.state)
    expect(two.headers.get("location")).toBe(`${origin}/other?vitehub`)
  })

  it("keeps pending visits and sessions independent across app bases on one origin", async () => {
    const [portal, shop] = await Promise.all([startVisit("/docs", "/portal"), startVisit("/docs", "/shop")])
    const nameOf = (cookie: string) => cookie.split("=")[0]!
    expect(nameOf(portal.stateCookie)).not.toBe(nameOf(shop.stateCookie))
    const states = `${portal.stateCookie}; ${shop.stateCookie}`
    const complete = async (base: string, state: string, sub: string) => {
      const response = await finish(await token(state, { aud: `${origin}${base}`, sub }), state, base, states)
      expect(response.status).toBe(303)
      return response.headers.getSetCookie()[0]!.split(";")[0]!
    }
    const sessionA = await complete("/portal", portal.state, "portal-user")
    const sessionB = await complete("/shop", shop.state, "shop-user")
    expect(nameOf(sessionA)).not.toBe(nameOf(sessionB))
    const sessions = `${sessionA}; ${sessionB}`
    expect(await readConsoleSiteVisitor(new Request(`${origin}/portal/docs`, { headers: { cookie: sessions } }), "/portal/")).toMatchObject({ id: "portal-user" })
    expect(await readConsoleSiteVisitor(new Request(`${origin}/shop/docs`, { headers: { cookie: sessions } }), "/shop")).toMatchObject({ id: "shop-user" })
    const entry = await siteEntryRoute.fetch(new Request(`${origin}/shop/_vitehub/docs`, { headers: { cookie: sessions } }))
    expect(entry.headers.get("location")).toBe("/shop/docs?vitehub")
    const signedOut = await siteAccessRoute.fetch(new Request(`${origin}/shop/_vitehub/site/`, { method: "POST", headers: { origin, cookie: sessions } }))
    expect(signedOut.status).toBe(204)
    const cleared = setCookies(signedOut)
    expect(cleared[nameOf(sessionB)]).toContain("Max-Age=0")
    expect(cleared[nameOf(shop.stateCookie)]).toContain("Max-Age=0")
    expect(cleared[nameOf(sessionA)]).toBeUndefined()
    expect(cleared[nameOf(portal.stateCookie)]).toBeUndefined()
  })

  it("names the app with its base, and refuses a return that is not a path of the app", async () => {
    const { location } = await startVisit("/runs/42", "/portal")
    expect(location.searchParams.get("app")).toBe(`${origin}/portal`)
    for (const page of ["//evil.example/x", "https://evil.example/", "/\\evil.example"]) {
      expect((await startVisit(page)).response.status, page).toBe(400)
    }
  })
})

describe("GET /_vitehub/site?token=", () => {
  it("keeps a good token in the site cookie for 12 hours and opens the page with the pill", async () => {
    const { state } = await startVisit()
    const value = await token(state)
    const response = await finish(value, state)
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe(`${origin}/docs?tab=1&vitehub`)
    const cookies = setCookies(response)
    expect(cookies["__Host-vitehub-site"]).toMatch(new RegExp(`^__Host-vitehub-site=${state}\\.${value.replaceAll(".", "\\.")}; Path=/; Max-Age=(4319[0-9]|43200); HttpOnly; Secure; SameSite=Lax$`))
    expect(cookies.vitehub_session).toMatch(/^vitehub_session=1; /)
  })

  it.each([
    ["a token for the state of another browser", async (state: string) => ({ value: await token(state, { state: await siteStateHash("x".repeat(43)) }), state })],
    ["a token without the state cookie", async (state: string) => ({ value: await token(state), state: "" })],
    ["an expired token", async (state: string) => ({ value: await token(state, {}, { now: Date.now() - 61_000 }), state })],
    ["a token for another app", async (state: string) => ({ value: await token(state, { aud: "https://evil.example" }), state })],
    ["a token of an unknown key", async (state: string) => ({ value: await token(state, {}, { signer: other.key }), state })],
  ])("refuses %s with 401 and sets no cookie", async (_name, make) => {
    const visit = await startVisit()
    const { value, state } = await make(visit.state)
    const response = await finish(value, state)
    expect(response.status).toBe(401)
    expect(await response.text()).toContain("CONSOLE_SITE_TOKEN_REFUSED")
    expect(response.headers.getSetCookie()).toEqual([])
  })
})

describe("GET /_vitehub/site?token= with an impersonate or preview token", () => {
  const target = { collection: "posts", id: "hello", section: "content" }

  it.each([
    ["a token for another app", "AUDIENCE", { claims: { aud: "https://evil.example" } }],
    ["a token of another kind", "KIND", { kind: "site" as const }],
    ["an expired token", "EXPIRED", { now: Date.now() - 61_000 }],
  ])("refuses %s with 401 (%s), and the app runs no action", async (_name, code, input) => {
    const visit = await siteActionBrowser(siteActionRoute, origin)
    const response = await visit.open(await visit.token({ key: key.key, kind: "preview", target, ...input }))
    expect(response.status).toBe(401)
    const page = await response.text()
    expect(page).toContain("CONSOLE_SITE_TOKEN_REFUSED")
    expect(page).toContain(`(SITE_TOKEN_${code})`)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it("refuses the token in another browser, which has its own state", async () => {
    const first = await siteActionBrowser(siteActionRoute, origin)
    const second = await siteActionBrowser(siteActionRoute, origin)
    const value = await first.token({ key: key.key, kind: "impersonate", target: { action: "stop" } })
    for (const cookie of [second.cookie, ""]) {
      const response = await first.open(value, cookie)
      expect(response.status).toBe(401)
      expect(await response.text()).toContain("(SITE_TOKEN_STATE)")
    }
  })

  it("does not make an impersonate or preview token a Site access visitor", async () => {
    const visit = await siteActionBrowser(siteAccessRoute, origin)
    for (const kind of ["impersonate", "preview"] as const) {
      const value = await visit.token({ key: key.key, kind, target })
      const cookie = `__Host-vitehub-site=${visit.state}.${value}`
      expect(await readConsoleSiteVisitor(new Request(`${origin}/docs`, { headers: { cookie } })), kind).toBeUndefined()
    }
  })
})

describe("the Console and Content pill scripts", () => {
  it("reads the Worker binding after registering the tools", async () => {
    vi.stubEnv("VITEHUB_CONSOLE_URL", undefined)
    const app = {}
    installConsolePill(app, { base: "/portal/", development: true, version: "0.4.0", content: true })
    vi.stubGlobal("__env__", { VITEHUB_CONSOLE_URL: "https://console.example.com" })
    const response = await respondViteHubPageSession(app, new Request(`${origin}/portal/_vitehub/page/tools`))
    expect(readViteHubPageSession(await response.json()).tools.map(({ script }) => script)).toEqual([
      "https://console.example.com/page/0.4.0/page-tool.js?base=%2Fportal",
      "https://console.example.com/page/0.4.0/content-tool.js?base=%2Fportal",
    ])
  })
})

describe("the site cookie", () => {
  it("names the person of the token, a member with the console role and a guest without it", async () => {
    const member = await signIn()
    expect(await readConsoleSiteVisitor(new Request(`${origin}/docs`, { headers: { cookie: member } }))).toEqual({ id: "console-ada", name: "Ada", email: "ada@example.com", roles: ["console", "comments-write"], kind: "member" })
    const guest = await signIn({ sub: "guest-1", name: "Ana", email: undefined, roles: ["comments-write"] })
    expect(await readConsoleSiteVisitor(new Request(`${origin}/docs`, { headers: { cookie: guest } }))).toMatchObject({ id: "guest-1", roles: ["comments-write"], kind: "guest" })
  })

  it.each([
    { roles: ["console"], read: false, write: false, notice: "Members" },
    { roles: ["console", "comments-write"], read: false, write: false, notice: "server/comments.ts", blocked: true },
    { roles: ["console", "comments-read"], read: true, write: false },
    { roles: ["console", "comments-write"], read: true, write: true },
    { roles: ["comments-read"], read: true, write: false },
  ])("keeps the signed roles $roles in the toolbar and the Comments API", async ({ roles, read, write, notice, blocked }) => {
    const cookie = await signIn({ roles })
    const comments = defineComments(blocked ? { authorize: () => false } : {})
    const app = createCommentsHandler({ comments, realtime: false })
    defineCommentsPlugin({
      comments,
      overlay: "/comments.js",
      database: () => undefined,
      pillSegments: [app => installConsolePill(app, { version: "0.4.0" })],
    })(app)
    const request = (path: string) => new Request(origin + path, { headers: { cookie } })
    const session = await respondViteHubPageSession(app, request("/_vitehub/page/tools?page=/docs"))
    const { tools, account } = readViteHubPageSession(await session.json())
    if (notice) expect(account?.notice).toContain(notice)
    else expect(account?.notice).toBeUndefined()
    expect(tools.some(tool => tool.id === "comments")).toBe(read)
    const response = await app.fetch(request("/_vitehub/comments/session?page=/docs"))
    expect(await response.json()).toMatchObject({ data: { can: { read, comment: write, resolve: false, delete: false } } })
  })

  it("keeps signed Comments API permissions when only the overlay is disabled", async () => {
    const cookie = await signIn({ roles: ["console", "comments-read", "comments-write", "comments-resolve", "comments-delete"] })
    const comments = defineComments()
    for (const overlay of ["/comments.js", false] as const) {
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.page-tools"))
      const app = createCommentsHandler({ comments, realtime: false })
      defineCommentsPlugin({
        comments,
        overlay,
        database: () => undefined,
        ...(overlay ? { pillSegments: [app => installConsolePill(app, { version: "0.4.0" })] } : { siteVisitor: readConsoleSiteVisitor }),
      })(app)
      const response = await app.fetch(new Request(`${origin}/_vitehub/comments/session`, { headers: { cookie } }))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ data: { can: { read: true, comment: true, resolve: true, delete: true } } })
    }
  })

  it("ends 12 hours after the Console signed the token, and after the key of the link is gone", async () => {
    const cookie = await signIn()
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + 12 * 60 * 60 * 1_000)
    expect(await readConsoleSiteVisitor(new Request(`${origin}/docs`, { headers: { cookie } }))).toBeUndefined()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    for (const [name, value] of Object.entries(other.env)) vi.stubEnv(name, value)
    expect(await readConsoleSiteVisitor(new Request(`${origin}/docs`, { headers: { cookie } }))).toBeUndefined()
  })

  it("tells the Console user that a revoked browser keeps access until its cookie ends", () => {
    const site = readFileSync(new URL("../src/console/runtime/components/console-site.vue", import.meta.url), "utf8")
    const consoleRevokes = site.match(/usesConsoleSiteAccess\(\)\s*\? \(revoking\.value\.session\.kind === "guest" \? "([^"]+)" : "([^"]+)"\)/)?.slice(1) ?? []
    expect(consoleRevokes).toHaveLength(2)
    for (const copy of consoleRevokes) expect(copy).toContain(`keeps access until its cookie ends, at most ${siteSessionLifetime / 3_600} hours`)
  })

  it("signs the browser out with a POST from a page of the app", async () => {
    const response = await siteAccessRoute.fetch(new Request(`${origin}/_vitehub/site`, { method: "POST", headers: { "sec-fetch-site": "same-origin" } }))
    expect(response.status).toBe(204)
    expect(setCookies(response)["__Host-vitehub-site"]).toMatch(/^__Host-vitehub-site=; .*Max-Age=0/)
    expect((await siteAccessRoute.fetch(new Request(`${origin}/_vitehub/site`, { method: "POST", headers: { "sec-fetch-site": "cross-site" } }))).status).toBe(403)
  })

  it("signs out without Sec-Fetch-Site only for the Origin of the app", async () => {
    const signOut = async (headers: Record<string, string>) => (await siteAccessRoute.fetch(new Request(`${origin}/_vitehub/site`, { method: "POST", headers }))).status
    expect(await signOut({ origin })).toBe(204)
    expect(await signOut({})).toBe(403)
    expect(await signOut({ origin: "null" })).toBe(403)
    expect(await signOut({ origin: "https://evil.example" })).toBe(403)
    expect(await signOut({ "sec-fetch-site": "same-site", origin })).toBe(403)
    expect(await signOut({ "sec-fetch-site": "same-origin", origin: "null" })).toBe(403)
  })

  it("marks guest accounts and gives the Console segment to members only", async () => {
    const nitroApp = {}
    installConsolePill(nitroApp, { version: "0.4.0" })
    registerViteHubPageTool(nitroApp, { id: "comments", label: "Comments", icon: "i-lucide-message-square-text", script: "/comments.js", allowed: async () => true })
    const session = async (cookie = "") => readViteHubPageSession(await (await respondViteHubPageSession(nitroApp, new Request(`${origin}/_vitehub/page/tools`, { headers: { cookie } }))).json())
    const member = await session(await signIn())
    expect(member.tools.map(tool => tool.id)).toEqual(["console", "comments"])
    expect(member.account).toEqual({ name: "Ada", email: "ada@example.com", via: "console", signOut: "/_vitehub/site" })
    const guest = await session(await signIn({ name: "Ana", roles: ["comments-write"] }))
    expect(guest.tools.map(tool => tool.id)).toEqual(["comments"])
    expect(guest.account).toEqual({ name: "Ana", via: "console", guest: true, signOut: "/_vitehub/site" })
    expect(await session()).toEqual({ tools: [expect.objectContaining({ id: "comments" })] })
  })
})

describe("GET /_vitehub in an app with Comments", () => {
  async function enter(path = "/_vitehub", headers: Record<string, string> = {}): Promise<Response> {
    return await siteEntryRoute.fetch(new Request(`${origin}${path}`, { headers }))
  }

  it("sends a visitor without Site access to /_vitehub/site with the page of the Referer", async () => {
    const response = await enter("/_vitehub", { referer: `${origin}/runs/42?tab=logs` })
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe(`/_vitehub/site?${new URLSearchParams({ return: "/runs/42?tab=logs" })}`)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it("comes back to the path below /_vitehub and the app base", async () => {
    expect((await enter("/_vitehub/projects/meetups?task=x")).headers.get("location")).toBe(`/_vitehub/site?${new URLSearchParams({ return: "/projects/meetups?task=x" })}`)
    expect((await enter("/portal/_vitehub/runs/42")).headers.get("location")).toBe(`/portal/_vitehub/site?${new URLSearchParams({ return: "/runs/42" })}`)
  })

  it("goes to the page with the pill at once for a browser with a good site cookie, and on a development server", async () => {
    const open = async (cookie: string) => (await enter("/_vitehub/docs", { cookie })).headers.get("location")
    expect(await open(await signIn())).toBe("/docs?vitehub")
    expect(await open(await signIn({ roles: ["comments-write"] }))).toBe("/docs?vitehub")
    const { state } = await startVisit()
    expect(await open(`__Host-vitehub-site=${state}.${await token(state, { aud: `${origin}/portal` })}`)).toMatch(/^\/_vitehub\/site\?/)
    expect(await open("__Host-vitehub-site=forged")).toMatch(/^\/_vitehub\/site\?/)
    installConsoleDevelopment("", true)
    expect((await enter("/_vitehub/docs?tab=1")).headers.get("location")).toBe("/docs?tab=1&vitehub")
  })

  it("answers 404 for a path that ViteHub serves itself", async () => {
    for (const path of ["/_vitehub/rpc/x", "/_vitehub/site/x", "/_vitehub/page/assets/old.js", "/_vitehub/_vitehub/runs"]) {
      const response = await enter(path)
      expect(response.status, path).toBe(404)
      expect(response.headers.get("location"), path).toBeNull()
    }
  })

  it.each([
    [null, "/"],
    ["/guide/day-2", "/guide/day-2"],
    ["//evil.example/x", "/"],
    ["https://evil.example/", "/"],
    ["/\\evil.example", "/"],
    ["/\t/evil.example", "/"],
    ["/_vitehub/rpc", "/"],
  ])("reads %s as the page %s", (page, path) => {
    expect(siteEntryPage(page, "")).toBe(path)
  })

  it("answers only on the public URL, so another hostname of the deployment gets 404", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://drop.example.com" })
    expect((await siteEntryRoute.fetch(new Request("https://drop.example.com/_vitehub/d/report"))).status).toBe(303)
    expect((await siteEntryRoute.fetch(new Request("https://abc-drop.example.com/_vitehub"))).status).toBe(404)
    expect((await siteAccessRoute.fetch(new Request("https://abc-drop.example.com/_vitehub/site?return=/"))).status).toBe(404)
  })
})

describe("GET /_vitehub in an app without the pill, such as with comments: false", () => {
  async function enter(path = "/_vitehub", init: RequestInit = {}, base = origin): Promise<Response> {
    return await consoleEntryRoute.fetch(new Request(`${base}${path}`, init))
  }

  it("sends the browser to the app in the ViteHub Console", async () => {
    const response = await enter()
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("https://console.vitehub.dev/open?project=http%3A%2F%2Flocalhost%3A5173&path=%2F")
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it("opens the Console page below /_vitehub, with its query, for the app at its base", async () => {
    const location = async (path: string) => new URL((await enter(path)).headers.get("location") ?? "")
    const page = await location("/_vitehub/agents/bot?tab=trace")
    expect(page.origin).toBe("https://console.vitehub.dev")
    expect(Object.fromEntries(page.searchParams)).toEqual({ project: origin, path: "/agents/bot?tab=trace" })
    expect(Object.fromEntries((await location("/portal/_vitehub/runs/42")).searchParams)).toEqual({ project: `${origin}/portal`, path: "/runs/42" })
    expect(Object.fromEntries((await location("/_vitehub/_vitehub/runs")).searchParams)).toEqual({ project: origin, path: "/runs" })
  })

  it("goes to the Console also with a good site cookie", async () => {
    const response = await enter("/_vitehub/docs", { headers: { cookie: await signIn() } })
    expect(new URL(response.headers.get("location") ?? "").origin).toBe("https://console.vitehub.dev")
  })

  it("answers 404 for an app origin that the Console cannot open", async () => {
    installConsoleDevelopment("", true)
    expect((await enter("/_vitehub", {}, "http://192.168.0.38:3000")).status).toBe(404)
  })

  it("logs the runtime Console URL diagnostic instead of blaming the app origin", async () => {
    vi.stubEnv("VITEHUB_CONSOLE_URL", "console.example.com")
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      expect((await enter("/_vitehub", {}, "https://app.example.com")).status).toBe(500)
      expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: "RUNTIME_CONSOLE_URL_INVALID" }))
    }
    finally {
      log.mockRestore()
    }
  })

  it("opens the Console only with GET and HEAD", async () => {
    expect((await enter("/_vitehub", { method: "POST" })).status).toBe(405)
    expect((await enter("/_vitehub/rpc/x", { method: "POST" })).status).toBe(404)
    expect((await enter("/_vitehub", { method: "HEAD" })).status).toBe(303)
  })

  it("answers only on the public URL, so another hostname of the deployment gets 404", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: "https://drop.example.com" })
    expect((await consoleEntryRoute.fetch(new Request("https://drop.example.com/_vitehub/d/report"))).status).toBe(303)
    expect((await consoleEntryRoute.fetch(new Request("https://abc-drop.example.com/_vitehub"))).status).toBe(404)
  })
})

describe("GET /_vitehub in an app without Comments, which gets the Hosted Comments pill", () => {
  const app = "https://cocina.example.com"
  async function enter(path: string, init: RequestInit = {}): Promise<Response> {
    return await hostedCommentsEntryRoute.fetch(new Request(`${app}${path}`, init))
  }
  const location = async (path: string, init: RequestInit = {}) => (await enter(path, init)).headers.get("location")

  it("sends the browser back to the page with ?vitehub, which loads the pill", async () => {
    const response = await enter("/_vitehub/recetas/alioli-de-ajo-negro")
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/recetas/alioli-de-ajo-negro?vitehub")
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await location("/_vitehub")).toBe("/?vitehub")
    expect(await location("/_vitehub/docs?tab=1")).toBe("/docs?tab=1&vitehub")
    expect(await location("/portal/_vitehub/runs/42")).toBe("/portal/runs/42?vitehub")
  })

  it("goes back to the page of a same-origin Referer for the bare /_vitehub", async () => {
    expect(await location("/_vitehub", { headers: { referer: `${app}/recetas/alioli-de-ajo-negro?q=1` } })).toBe("/recetas/alioli-de-ajo-negro?q=1&vitehub")
    expect(await location("/_vitehub", { headers: { referer: "https://other.example.com/recetas/x" } })).toBe("/?vitehub")
  })

  it("opens the Console page for a path that ViteHub serves itself", async () => {
    expect(await location("/_vitehub/agents/support?tab=trace")).toBe("https://console.vitehub.dev/open?project=https%3A%2F%2Fcocina.example.com&path=%2Fagents%2Fsupport%3Ftab%3Dtrace")
    expect(new URL(await location("/_vitehub/comments/x") ?? "").origin).toBe("https://console.vitehub.dev")
  })

  it("opens the ViteHub Console when the app has no Console key, or on a development server", async () => {
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_01234567", "")
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CI", key.publicKey)
    expect(await location("/_vitehub/recetas/x")).toBe("https://console.vitehub.dev/open?project=https%3A%2F%2Fcocina.example.com&path=%2Frecetas%2Fx")
    vi.unstubAllEnvs()
    for (const [name, value] of Object.entries(key.env)) vi.stubEnv(name, value)
    installConsoleDevelopment("", true)
    expect(new URL((await consoleRoutes({ siteAccess: false, hostedComments: true }).fetch(new Request(`${origin}/_vitehub/docs`))).headers.get("location") ?? "").origin).toBe("https://console.vitehub.dev")
  })

  it("answers only on the public URL", async () => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: app })
    expect((await enter("/_vitehub/recetas/x")).status).toBe(303)
    expect((await hostedCommentsEntryRoute.fetch(new Request("https://abc-cocina.example.com/_vitehub"))).status).toBe(404)
  })
})

describe("the /_vitehub/** route", () => {
  it("sends /_vitehub/<page> back to the page in an app with the Hosted Comments pill", async () => {
    const routes = consoleRoutes({ siteAccess: false, hostedComments: true })
    expect((await routes.fetch(new Request("https://cocina.example.com/_vitehub/docs"))).headers.get("location")).toBe("/docs?vitehub")
    expect((await routes.fetch(new Request("https://cocina.example.com/_vitehub/site?return=%2Fdocs"))).status).toBe(404)
  })

  it.each(["", "/"])("serves Site access at /_vitehub/site%s only in an app with Comments", async (slash) => {
    const withComments = consoleRoutes({ siteAccess: true })
    const withoutComments = consoleRoutes({ siteAccess: false })
    const site = await withComments.fetch(new Request(`${origin}/_vitehub/site${slash}?return=%2Fdocs`))
    expect(new URL(site.headers.get("location") ?? "").pathname).toBe("/visit")
    expect(site.headers.get("set-cookie")).toMatch(/__Host-vitehub-site-state=/)
    expect((await withoutComments.fetch(new Request(`${origin}/_vitehub/site${slash}?return=%2Fdocs`))).status).toBe(404)
    expect((await withoutComments.fetch(new Request(`${origin}/portal/_vitehub/site${slash}`))).status).toBe(404)
    expect((await withComments.fetch(new Request(`${origin}/_vitehub/site${slash}`, { method: "POST", headers: { origin } }))).status).toBe(204)
    expect((await withoutComments.fetch(new Request(`${origin}/_vitehub/site${slash}`, { method: "POST", headers: { origin } }))).status).toBe(404)
  })

  it("starts an impersonation or a preview of the Console at /_vitehub/site also in an app without Comments", async () => {
    const routes = consoleRoutes({ siteAccess: false })
    const intent = "A".repeat(43)
    const response = await routes.fetch(new Request(`${origin}/_vitehub/site?${new URLSearchParams({ return: "/blog/hello", project: "p1", intent })}`))
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get("location") ?? "")
    expect(location.pathname).toBe("/visit")
    expect(location.searchParams.get("intent")).toBe(intent)
    expect(location.searchParams.get("project")).toBe("p1")
    expect(response.headers.get("set-cookie")).toContain(`__Host-vitehub-site-state-${intent}=`)
    expect((await routes.fetch(new Request(`${origin}/_vitehub/site?return=%2F&intent=bad`))).status).toBe(400)
  })

  it("sends /_vitehub/rpc to the Console RPC and every other path to the entry", async () => {
    for (const routes of [consoleRoutes({ siteAccess: true }), consoleRoutes({ siteAccess: false })]) {
      for (const slash of ["", "/"]) {
        expect((await routes.fetch(new Request(`${origin}/portal/_vitehub/rpc${slash}`, { method: "POST" }))).status).toBe(401)
      }
      expect((await routes.fetch(new Request(`${origin}/_vitehub/docs`))).status).toBe(303)
    }
  })
})

describe("site.access", () => {
  beforeEach(() => {
    installConsoleOperations([{ operations: siteAccessOperations, plugin: "vite-hub" }])
  })

  afterEach(() => {
    installConsoleOperations([])
  })

  async function call(name: string, user: ConsoleCallerUser = ada) {
    const response = await handleConsoleRpcRequest(await signedRpcRequest({ caller: { user, via: "console" }, input: {}, key: key.key, operation: name, url: `${origin}/_vitehub/rpc` }))
    const body: unknown = await operationRpcResponseResult(response)
    return { status: response.status, value: Reflect.get(Object(body), "value") }
  }

  it("is listed in project.get, and gives the page tool roles of the app", async () => {
    expect(Reflect.get(Object((await call("project.get")).value), "operations")).toContain("site.access")
    expect((await call("site.access")).value).toEqual({
      signedRoles: true,
      write: true,
      roles: [{ id: "comments-read", label: "Read comments" }, { id: "comments-write", label: "Write comments", description: "Write and reply." }],
    })
  })

  it("gives only the roles that console.authorize grants, read-only without site write", async () => {
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["site:read", "comments"], grants: ["comments-read"] }) })
    expect((await call("site.access")).value).toEqual({ signedRoles: true, write: false, roles: [{ id: "comments-read", label: "Read comments" }] })
  })

  it("caps page roles at the app's Comments section even with Site access", async () => {
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["site", "comments:read"] }) })
    expect((await call("site.access")).value).toMatchObject({ write: true, roles: [{ id: "comments-read" }] })
    installConsoleAccess({ mode: "token", authorize: () => ({ sections: ["site"] }) })
    expect((await call("site.access")).value).toMatchObject({ write: true, roles: [] })
  })

  it("is not registered in an app without Comments, so Agent operations() and the RPC do not have it", async () => {
    installConsoleSections("console-site", ["logs"])
    installConsoleOperations([])
    expect(consoleOperationRegistry().operations.map(operation => operation.name)).not.toContain("site.access")
    expect(Reflect.get(Object((await call("project.get")).value), "operations")).not.toContain("site.access")
    expect((await call("site.access")).status).toBe(404)
  })
})
