import { runInNewContext } from "node:vm"
import { createRequestLogger, initLogger } from "evlog"
import { H3 } from "h3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Response as ForeignResponse } from "undici"

import { defineAuth } from "../src/index.ts"
import { createAuthAccessHandler, requireAuth, requireAuthAccessRoutes, requireAuthorization, setAuthAccessIdentityResolver, withAuthorization } from "../src/internal/server.ts"
import { requestEvent } from "./request-event.ts"
import { returnHeaders } from "./session-result.ts"

const provider = vi.hoisted(() => ({
  betterAuth: vi.fn(),
  getSession: vi.fn(),
  handler: vi.fn(),
}))

vi.mock("better-auth", () => ({ betterAuth: provider.betterAuth }))

const session = { session: { id: "session" }, user: { id: "user" } }

describe("Auth access handlers", () => {
  beforeEach(() => {
    provider.betterAuth.mockReset().mockReturnValue({
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    })
    provider.getSession.mockReset().mockResolvedValue(session)
    provider.handler.mockReset()
  })

  afterEach(() => setAuthAccessIdentityResolver("/portal/_vitehub/mcp", undefined))

  it("checks overlapping route policies for an integration identity only on its exact path", async () => {
    provider.getSession.mockResolvedValue(null)
    const first = vi.fn(() => true)
    const second = vi.fn(() => false)
    const routes = [{ route: "/**", authorize: true as const }, { route: "/portal/_vitehub/**", authorize: true as const }]
    const handler = createAuthAccessHandler(routes, defineAuth({ access: { routes: [
      { route: "/**", authorize: first },
      { route: "/portal/_vitehub/**", authorize: second },
    ] } }))
    const resolve = vi.fn(async () => ({ id: "token-user" }))
    setAuthAccessIdentityResolver("/portal/_vitehub/mcp", resolve)
    const request = new Request("https://app.example/portal/_vitehub/mcp", { method: "POST" })
    const event = requestEvent(request)
    expect((await handler(event))?.status).toBe(403)
    expect(first).toHaveBeenCalledWith({ event, request, session: {}, user: { id: "token-user" } })
    expect(second).toHaveBeenCalledOnce()
    second.mockReturnValue(true)
    await expect(handler(request)).resolves.toBeUndefined()
    expect(resolve).toHaveBeenLastCalledWith(request, request, false)
    for (const path of ["/portal/_vitehub/mcp/extra", "/portal/_vitehub/rpc/kv.get", "/_vitehub/mcp"]) {
      expect((await handler(new Request(`https://app.example${path}`)))?.status).toBe(401)
    }
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it("preserves an integration's invalid-token response even with a valid browser session", async () => {
    const authorize = vi.fn(() => true)
    const handler = createAuthAccessHandler([{ route: "/**", authorize: true }], defineAuth({ access: { routes: [{ route: "/**", authorize }] } }))
    const response = new Response("Invalid token", { headers: { "www-authenticate": 'Bearer error="invalid_token"' }, status: 401 })
    const resolve = vi.fn(async () => response)
    setAuthAccessIdentityResolver("/portal/_vitehub/mcp", resolve)
    const request = new Request("https://app.example/portal/_vitehub/mcp")
    await expect(handler(request)).resolves.toBe(response)
    expect(resolve).toHaveBeenCalledWith(request, request, true)
    expect(authorize).not.toHaveBeenCalled()
  })

  it("reuses an opted-in successful route check only for the same request, Definition, and rules", async () => {
    const authorize = vi.fn(() => true)
    const definition = defineAuth({ access: { routes: [
      { route: "/private/**", authorize },
      { route: "/private/admin", authorize },
    ] } })
    const handler = createAuthAccessHandler([{ route: "/private/**", authorize: true }], definition)
    const input = requestEvent(new Request("https://app.example/private/admin"))
    await expect(requireAuthAccessRoutes(input, [0], definition, [0], { reuse: true })).resolves.toBeUndefined()
    await expect(handler(input)).resolves.toBeUndefined()
    expect(authorize).toHaveBeenCalledOnce()
    const next = requestEvent(input["~standard"].req.clone())
    await expect(handler(next)).resolves.toBeUndefined()
    await expect(requireAuthAccessRoutes(next, [0], definition, [0], { reuse: true })).resolves.toBeUndefined()
    expect(authorize).toHaveBeenCalledTimes(2)
    await expect(requireAuthAccessRoutes(input, [1], definition, [1])).resolves.toBeUndefined()
    expect(authorize).toHaveBeenCalledTimes(3)
    const otherAuthorize = vi.fn(() => false)
    const otherDefinition = defineAuth({ access: { routes: [{ route: "/private/**", authorize: otherAuthorize }] } })
    expect((await requireAuthAccessRoutes(input, [0], otherDefinition, [0]))?.status).toBe(403)
    expect(otherAuthorize).toHaveBeenCalledOnce()
  })

  it("does not reuse a denial or an unchecked authorization requirement", async () => {
    const authorize = vi.fn(() => false)
    const definition = defineAuth({ access: { routes: [{ route: "/private", authorize }] } })
    const input = requestEvent(new Request("https://app.example/private"))
    expect((await requireAuthAccessRoutes(input, [0], definition, [0], { reuse: true }))?.status).toBe(403)
    authorize.mockReturnValue(true)
    await expect(requireAuthAccessRoutes(input, [0], definition, [0], { reuse: true })).resolves.toBeUndefined()
    expect(authorize).toHaveBeenCalledTimes(2)
    const missing = defineAuth({ access: { routes: ["/private"] } })
    await expect(requireAuthAccessRoutes(input, [0], missing, [], { reuse: true })).resolves.toBeUndefined()
    expect((await requireAuthAccessRoutes(input, [0], missing, [0]))?.status).toBe(403)
  })

  it.each(["web", "host"] as const)("matches exact, recursive and method rules for %s requests", async (adapter) => {
    const authorize = vi.fn(() => true)
    const definition = defineAuth({ access: { routes: [
      { route: "/private", authorize },
      { route: "/admin/**", method: "post", authorize },
      { route: "/patch", method: "PATCH", authorize },
    ] } })
    const handler = createAuthAccessHandler([
      { route: "/private", authorize: true },
      { route: "/admin/**", method: "post", authorize: true },
      { route: "/patch", method: "PATCH", authorize: true },
    ], definition)

    for (const [path, method, matches] of [
      ["/private?next=/public", "GET", true],
      ["/private/child", "GET", false],
      ["/private-other", "GET", false],
      ["/admin", "POST", true],
      ["/admin/users", "POST", true],
      ["/admin/users", "GET", false],
      ["/administrator", "POST", false],
      ["/patch", "patch", true],
    ] as const) {
      authorize.mockClear()
      provider.getSession.mockClear()
      const request = new Request(`https://app.example${path}`, { method })
      const input = adapter === "host" ? requestEvent(request) : request
      await expect(handler(input)).resolves.toBeUndefined()
      expect(authorize).toHaveBeenCalledTimes(matches ? 1 : 0)
      expect(provider.getSession).toHaveBeenCalledTimes(matches ? 1 : 0)
      if (matches) expect(authorize).toHaveBeenCalledWith({ event: input, request, ...session })
    }
  })

  it("runs authorize callbacks on routes from another JavaScript realm", async () => {
    const foreignRoute = runInNewContext("({ route: '/private', authorize: () => true })") as never
    const handler = createAuthAccessHandler([{ route: "/private", authorize: true }], defineAuth({
      access: { routes: [foreignRoute] },
    }))

    await expect(handler(new Request("https://app.example/private"))).resolves.toBeUndefined()
  })

  it("refuses a signed-in user without the role of a route, before authorize runs", async () => {
    const authorize = vi.fn(() => true)
    const handler = createAuthAccessHandler([{ route: "/api/**", authorize: true }], defineAuth({ access: { routes: [{ route: "/api/**", role: ["team", "admin"], authorize }] } }))
    provider.getSession.mockResolvedValue({ ...session, user: { id: "user", role: "user" } })
    expect((await handler(new Request("https://app.example/api/feedback")))?.status).toBe(403)
    expect(authorize).not.toHaveBeenCalled()
    provider.getSession.mockResolvedValue({ ...session, user: { id: "user", role: "user, team" } })
    await expect(handler(new Request("https://app.example/api/feedback"))).resolves.toBeUndefined()
    expect(authorize).toHaveBeenCalledOnce()
    provider.getSession.mockResolvedValue(null)
    expect((await handler(new Request("https://app.example/api/feedback")))?.status).toBe(401)
  })

  it("refuses a route whose build-time role is missing from the runtime Definition", async () => {
    const handler = createAuthAccessHandler([{ route: "/api/**", role: true }], defineAuth(() => ({ access: { routes: [{ route: "/api/**" }] } })))
    expect((await handler(new Request("https://app.example/api/feedback")))?.status).toBe(403)
  })

  it("refuses a route whose runtime role is missing its build-time authorize", async () => {
    const handler = createAuthAccessHandler([{ route: "/api/**", authorize: true, role: true }], defineAuth(() => ({ access: { routes: [{ route: "/api/**", role: "user" }] } })))
    provider.getSession.mockResolvedValue({ ...session, user: { id: "user", role: "user" } })
    expect((await handler(new Request("https://app.example/api/feedback")))?.status).toBe(403)
  })

  it("rejects an invalid role that a Definition callback returns", async () => {
    const handler = createAuthAccessHandler([{ route: "/api/**", role: true }], defineAuth(() => ({ access: { routes: [{ route: "/api/**", role: [] as never }] } })))
    await expect(handler(new Request("https://app.example/api/feedback"))).rejects.toThrow("access.routes[0].role must be a role name")
  })

  it("checks a role on the stored session when the cookie cache is on", async () => {
    const handler = createAuthAccessHandler([{ route: "/admin/**", role: true }], defineAuth({
      session: { cookieCache: { enabled: true } },
      access: { routes: [{ route: "/admin/**", role: "admin" }] },
    }))
    provider.getSession.mockImplementation(async (input: { query?: { disableCookieCache?: boolean } }) => ({
      ...session,
      session: input.query?.disableCookieCache ? session.session : { ...session.session, impersonatedBy: "previous-actor" },
      user: { id: "user", role: input.query?.disableCookieCache ? "admin" : "user" },
    }))
    const request = new Request("https://app.example/admin/users")
    const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
    Object.assign(request, { context: { log } })
    await expect(handler(request)).resolves.toBeUndefined()
    expect(log.set.mock.calls).toEqual([[{ user: { id: "user", role: "admin" } }]])
    expect(provider.getSession).toHaveBeenCalledTimes(2)
    expect(provider.getSession).toHaveBeenLastCalledWith(expect.objectContaining({ query: { disableCookieCache: true } }))
  })

  it("does not log the cached user when the stored session has ended", async () => {
    const handler = createAuthAccessHandler([{ route: "/admin/**", role: true }], defineAuth({
      session: { cookieCache: { enabled: true } },
      access: { routes: [{ route: "/admin/**", role: "admin" }] },
    }))
    provider.getSession.mockImplementation(async (input: { query?: { disableCookieCache?: boolean } }) => input.query?.disableCookieCache ? null : session)
    const request = new Request("https://app.example/admin/users")
    const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
    Object.assign(request, { context: { log } })
    expect((await handler(request))?.status).toBe(401)
    expect(log.set.mock.calls).toEqual([[{ auth: { outcome: "refused", status: 401, code: "SIGNED_OUT" } }]])
    expect(provider.getSession).toHaveBeenCalledTimes(2)
  })

  it.each([null, { ...session, user: { id: "stored-user", role: "admin" } }])("names only the stored session after requireAuth() read the cached one (stored: %j)", async (stored) => {
    const definition = defineAuth({
      session: { cookieCache: { enabled: true } },
      access: { routes: [{ route: "/admin/**", role: "admin" }] },
    })
    const handler = createAuthAccessHandler([{ route: "/admin/**", role: true }], definition)
    provider.getSession.mockImplementation(async (input: { query?: { disableCookieCache?: boolean } }) => input.query?.disableCookieCache
      ? stored
      : { session: { ...session.session, impersonatedBy: "previous-actor" }, user: { id: "cached-user", role: "old-role" } })
    const request = new Request("https://app.example/admin/users")
    initLogger({ silent: true })
    const log = createRequestLogger()
    Object.assign(request, { context: { log } })
    await requireAuth(request, definition)
    log.set({ session: { device: "desktop" }, user: { team: "support" } })
    expect((await handler(request))?.status).toBe(stored ? undefined : 401)
    await requireAuth(request, definition)
    const emitted = log.emit()
    expect(emitted).not.toBeNull()
    if (stored) expect(emitted?.user).toEqual({ ...stored.user, team: "support" })
    else {
      expect(emitted).not.toHaveProperty("user.id")
      expect(emitted).not.toHaveProperty("user.role")
    }
    expect(emitted).toMatchObject({ session: { device: "desktop" }, user: { team: "support" } })
    expect(emitted).not.toHaveProperty("session.impersonatedBy")
    expect(provider.getSession).toHaveBeenCalledTimes(2)
  })

  it.each(["/admin/users", "/custom/auth/profile"])("keeps the guard's identity when no role check runs on %s", async (path) => {
    const definition = defineAuth({
      basePath: "/custom/auth",
      session: { cookieCache: { enabled: true } },
      access: { routes: [{ route: "/**", role: "admin" }] },
    })
    const handler = createAuthAccessHandler([{ route: "/**", role: true }], definition, ["/custom/auth/**"])
    initLogger({ silent: true })
    const log = createRequestLogger()
    const request = Object.assign(new Request(`https://app.example${path}`), { context: { log } })
    if (path === "/admin/users") {
      await expect(requireAuthorization(request, () => false, definition)).rejects.toMatchObject({ status: 403 })
    }
    else {
      await expect(handler(request)).resolves.toBeUndefined()
      await requireAuth(request, definition)
    }
    expect(log.emit()?.user).toEqual(session.user)
    expect(provider.getSession).toHaveBeenCalledTimes(1)
  })

  it("passes the stored session to every authorize callback on a role-guarded request", async () => {
    const first = vi.fn(() => true)
    const second = vi.fn(() => true)
    const handler = createAuthAccessHandler([
      { route: "/api/**", authorize: true },
      { route: "/api/team", authorize: true, role: true },
    ], defineAuth({
      session: { cookieCache: { enabled: true } },
      access: { routes: [
        { route: "/api/**", authorize: first },
        { route: "/api/team", authorize: second, role: "team" },
      ] },
    }))
    const stored = { session: { id: "session", updatedAt: new Date(1) }, user: { id: "user", name: "Current name", role: "team" } }
    provider.getSession.mockImplementation(async (input: { query?: { disableCookieCache?: boolean } }) => input.query?.disableCookieCache
      ? stored
      : { ...session, user: { id: "user", name: "Previous name", role: "team" } })

    const request = new Request("https://app.example/api/team")
    await expect(handler(request)).resolves.toBeUndefined()
    expect(first).toHaveBeenCalledWith(expect.objectContaining(stored))
    expect(second).toHaveBeenCalledWith(expect.objectContaining(stored))
  })

  it("does not resolve Auth for unmatched requests", async () => {
    const handler = createAuthAccessHandler([{ route: "/private/**" }])
    await expect(handler(new Request("https://app.example/public"))).resolves.toBeUndefined()
    expect(provider.betterAuth).not.toHaveBeenCalled()
  })

  it("requires every overlapping authorization rule using one Definition snapshot", async () => {
    const first = vi.fn(() => true)
    const second = vi.fn(() => false)
    const resolve = vi.fn(() => ({ access: { routes: [
      { route: "/admin/**", authorize: first },
      { route: "/admin/users", authorize: second },
    ] } }))
    const handler = createAuthAccessHandler([
      { route: "/admin/**", authorize: true },
      { route: "/admin/users", authorize: true },
    ], defineAuth(resolve))

    expect((await handler(new Request("https://app.example/admin/users")))?.status).toBe(403)
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    expect(resolve).toHaveBeenCalledOnce()
    expect(provider.getSession).toHaveBeenCalledOnce()
  })

  it("fails closed when a discovered authorize callback is absent at runtime", async () => {
    const handler = createAuthAccessHandler([{ route: "/admin/**", authorize: true }], defineAuth(() => ({
      access: { routes: ["/admin/**"] },
    })))
    expect((await handler(new Request("https://app.example/admin/users")))?.status).toBe(403)
  })

  it("preserves missing runtime route diagnostics", async () => {
    const handler = createAuthAccessHandler([{ route: "/admin/**", authorize: true }], defineAuth(() => ({
      access: { routes: [] },
    })))
    await expect(handler(new Request("https://app.example/admin/users"))).rejects.toMatchObject({ code: "AUTH_R0008" })
  })

  it("assimilates a stateful thenable with one then lookup", async () => {
    let reads = 0
    const result = {
      get then() {
        reads++
        if (reads > 1) throw new Error("then getter read twice")
        return (resolve: (value: boolean) => void) => resolve(true)
      },
    }
    const handler = createAuthAccessHandler([{ route: "/**", authorize: true }], defineAuth({
      access: { routes: [{ route: "/**", authorize: () => result as never }] },
    }))

    await expect(handler(new Request("https://app.example/"))).resolves.toBeUndefined()
    expect(reads).toBe(1)
  })

  it.each([
    ["a Promise from another realm", runInNewContext("Promise.resolve(true)") as Promise<boolean>],
  ])("adopts native authorization promises from %s without reflective then", async (_label, result) => {
    const handler = createAuthAccessHandler([{ route: "/**", authorize: true }], defineAuth({
      access: { routes: [{ route: "/**", authorize: () => result as never }] },
    }))

    await expect(handler(new Request("https://app.example/"))).resolves.toBeUndefined()
  })


  it("returns a Response with an own then method without assimilating it", async () => {
    const response = new Response("Policy rejected", { status: 409 })
    const then = vi.fn(() => { throw new Error("Response must not be assimilated") })
    Object.defineProperty(response, "then", { configurable: true, value: then })
    const handler = createAuthAccessHandler([{ route: "/**", authorize: true }], defineAuth({
      access: { routes: [{ route: "/**", authorize: () => response }] },
    }))

    const result = await handler(new Request("https://app.example/"))
    expect(result).toBeInstanceOf(Response)
    expect(result).not.toBe(response)
    expect(result?.status).toBe(409)
    expect(then).not.toHaveBeenCalled()
  })

  describe("authorize results", () => {
    const run = async (result: unknown) => {
      const handler = createAuthAccessHandler([{ route: "/**", authorize: true }], defineAuth({
        access: { routes: [{ route: "/**", authorize: () => result as never }] },
      }))
      return handler(new Request("https://app.example/"))
    }

    it.each([
      ["a Response with separate Set-Cookie headers", () => new Response("Policy rejected", {
        status: 409,
        headers: [["set-cookie", "first=1"], ["set-cookie", "second=2"], ["x-policy", "reject"]],
      })],
      ["a Response with a consumed body", async () => {
        const response = new Response("consumed", { status: 409 })
        await response.text()
        return response
      }],
      ["Response.error()", () => Response.error()],
      ["a Response subclass", () => new (class PolicyResponse extends Response {})("Policy rejected", { status: 409 })],
      ["a Response with a shadowed accessor", () => {
        const response = new Response("Policy rejected", { status: 409 })
        Object.defineProperty(response, "status", { get: () => 409 })
        return response
      }],
    ])("returns %s unchanged", async (_name, create) => {
      const source = await create()
      await expect(run(source)).resolves.toBe(source)
    })

    it("keeps the status, headers, and body of a custom rejection", async () => {
      const result = await run(new Response("Policy rejected", { status: 409, headers: { "x-policy": "reject" } }))
      expect(result?.status).toBe(409)
      expect(result?.headers.get("x-policy")).toBe("reject")
      await expect(result?.text()).resolves.toBe("Policy rejected")
    })

    it.each([
      ["false", () => false],
      ["undefined", () => undefined],
      ["a string", () => "allow"],
      ["a plain object", () => ({ status: 200 })],
      ["a Response from another Fetch implementation", () => new ForeignResponse("Policy rejected", { status: 409 })],
      ["a Response from another Fetch implementation with one cookie and no getSetCookie", () => {
        const response = new ForeignResponse("Policy rejected", { status: 409, headers: { "set-cookie": "first=1" } })
        Object.defineProperty(response.headers, "getSetCookie", { value: undefined })
        return response
      }],
      ["a Response created in another realm", () => runInNewContext(`new Response("Policy rejected", { status: 409 })`, { Response: ForeignResponse })],
      ["a proxy around a Response", () => new Proxy(new Response("Policy rejected", { status: 409 }), {})],
      ["an object created from Response.prototype", () => Object.create(Response.prototype)],
      ["an object tagged Response", () => ({ status: 409, statusText: "Conflict", headers: new Headers(), [Symbol.toStringTag]: "Response" })],
      ["an instance of a class named Response", () => runInNewContext(`new (class Response {
        get status() { return 409 }
        get headers() { return new Headers({ "x-policy": "forged" }) }
        get body() { return null }
      })()`, { Headers })],
      ["a proxy whose reflection throws", () => new Proxy({}, {
        getPrototypeOf: () => { throw new Error("reflection failed") },
        getOwnPropertyDescriptor: () => { throw new Error("reflection failed") },
      })],
    ])("returns 403 for %s", async (_name, create) => {
      const result = await run(create())
      expect(result).toBeInstanceOf(Response)
      expect(result?.status).toBe(403)
      expect(result?.headers.has("x-policy")).toBe(false)
      await expect(result?.json()).resolves.toEqual({ status: 403, statusText: "Forbidden", message: "Forbidden.", data: { code: "FORBIDDEN" } })
    })

    it("does not read the getters of a forged Response", async () => {
      const status = vi.fn(() => 409)
      const headers = vi.fn(() => new Headers({ "x-policy": "forged" }))
      const prototype = Object.defineProperties({}, {
        constructor: { value: function Response() {} },
        [Symbol.toStringTag]: { value: "Response" },
        status: { get: status },
        headers: { get: headers },
      })

      await expect(run(Object.create(prototype))).resolves.toMatchObject({ status: 403 })
      expect(status).not.toHaveBeenCalled()
      expect(headers).not.toHaveBeenCalled()
    })
  })

  describe.each(["access.routes", "withAuthorization"] as const)("%s refusals over H3", (guard) => {
    function serve(authorize: () => Response) {
      const protectedHandler = vi.fn(() => "Allowed")
      const app = new H3()
      const route = "/private"
      if (guard === "access.routes") {
        const definition = defineAuth({ access: { routes: [{ route, authorize }] } })
        app.use(createAuthAccessHandler([{ route, authorize: true }], definition))
        app.get(route, protectedHandler)
      }
      else {
        app.get(route, withAuthorization(authorize, protectedHandler, defineAuth({})))
      }
      return { protectedHandler, response: app.fetch(new Request(`https://app.example${route}`)) }
    }

    it("sends the status, Location, and body of a runtime Response", async () => {
      const { protectedHandler, response } = serve(() => new Response("Choose an account.", {
        status: 302,
        headers: { location: "/choose-account" },
      }))

      const result = await response
      expect(result.status).toBe(302)
      expect(result.headers.get("location")).toBe("/choose-account")
      await expect(result.text()).resolves.toBe("Choose an account.")
      expect(protectedHandler).not.toHaveBeenCalled()
    })

    it("sends the default 403 for a Response from another Fetch implementation", async () => {
      const { protectedHandler, response } = serve(() => new ForeignResponse("Choose an account.", {
        status: 302,
        headers: { location: "/choose-account" },
      }) as unknown as Response)

      const result = await response
      expect(result.status).toBe(403)
      expect(result.headers.get("location")).toBeNull()
      await expect(result.json()).resolves.toMatchObject({ data: { code: "FORBIDDEN" } })
      expect(protectedHandler).not.toHaveBeenCalled()
    })
  })

  it("guards every path but the public routes with `/**`", async () => {
    provider.getSession.mockResolvedValue(null)
    provider.handler.mockResolvedValue(Response.json({ url: "https://provider.example/sign-in" }))
    const publicRoutes = ["/", "/login", "/api/auth/**"]
    const handler = createAuthAccessHandler([{ route: "/**" }], defineAuth({
      access: { routes: ["/**"], public: publicRoutes, signIn: { provider: "github" } },
    }), publicRoutes)

    for (const path of ["/", "/login?next=/drops", "/api/auth", "/api/auth/sign-in/social"]) {
      await expect(handler(new Request(`https://app.example${path}`)), path).resolves.toBeUndefined()
    }
    expect(provider.getSession).not.toHaveBeenCalled()
    for (const path of ["/drops", "/login/extra", "/api/authx", "/api/drops/1"]) {
      expect((await handler(new Request(`https://app.example${path}`)))?.status, path).toBe(401)
    }
    const page = await handler(new Request("https://app.example/drops", { headers: { accept: "text/html" } }))
    expect(page?.status).toBe(302)
    expect(page?.headers.get("location")).toBe("https://provider.example/sign-in")

    provider.getSession.mockResolvedValue(session)
    await expect(handler(new Request("https://app.example/drops"))).resolves.toBeUndefined()
  })

  it("starts provider sign-in only for matched unauthenticated HTML requests", async () => {
    provider.getSession.mockResolvedValue(null)
    provider.handler.mockResolvedValue(Response.json({ url: "https://provider.example/sign-in" }))
    const authorize = vi.fn(() => true)
    const handler = createAuthAccessHandler([{ route: "/private", authorize: true }], defineAuth({
      access: {
        routes: [{ route: "/private", authorize }],
        signIn: { provider: "github" },
        afterSignIn: "/private",
      },
    }))
    const response = await handler(new Request("https://app.example/private", { headers: { accept: "text/html" } }))
    expect(response?.status).toBe(302)
    expect(response?.headers.get("location")).toBe("https://provider.example/sign-in")
    expect(authorize).not.toHaveBeenCalled()

    provider.handler.mockClear()
    expect((await handler(new Request("https://app.example/private")))?.status).toBe(401)
    expect(provider.handler).not.toHaveBeenCalled()
  })
})

describe("requireAuthAccessRoutes sign-in return URLs", () => {
  const definition = defineAuth({
    access: {
      routes: [{ route: "/_vitehub/**" }],
      afterSignIn: "/dashboard",
      signIn: { errorCallbackURL: "/sign-in?failed=1", provider: "github" },
    },
  })

  beforeEach(() => {
    provider.betterAuth.mockReset().mockReturnValue({
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    })
    provider.getSession.mockReset().mockResolvedValue(null)
    provider.handler.mockReset().mockImplementation(async () => Response.json({ url: "https://provider.example/sign-in" }))
  })

  async function signInBody(options?: Parameters<typeof requireAuthAccessRoutes>[4]): Promise<unknown> {
    const request = new Request("https://app.example/_vitehub/agents", { headers: { accept: "text/html" } })
    const response = await requireAuthAccessRoutes(request, [0], definition, [], options)
    expect(response?.status).toBe(302)
    const signIn: Request = provider.handler.mock.calls[0]?.[0]
    return await signIn.json()
  }

  it("returns to the URLs of access.signIn when the guard names none", async () => {
    await expect(signInBody()).resolves.toMatchObject({ callbackURL: "/dashboard", errorCallbackURL: "/sign-in?failed=1", provider: "github" })
  })

  it("returns to the URLs that the guard names, in place of those of access.signIn", async () => {
    const body = signInBody({ signIn: { callbackURL: "/_vitehub/agents", errorCallbackURL: "/_vitehub?auth_error=signin" } })
    await expect(body).resolves.toMatchObject({ callbackURL: "/_vitehub/agents", errorCallbackURL: "/_vitehub?auth_error=signin", provider: "github" })
  })
})
