import { H3 } from "h3"
import { admin } from "better-auth/plugins"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineAuth, extendAuth } from "../src/index.ts"
import { applyAuthExtensions } from "../src/extension.ts"
import { authForRequest } from "../src/auth-instance.ts"
import { createAuthAccessHandler, handleAuthRequest, requireAuth, resetAuth, setAuthRuntimeEnvResolver, useAuth, withAnonymousAuthorization, withAuth, withAuthorization } from "../src/internal/server.ts"
import { requestEvent } from "./request-event.ts"
import { returnHeaders } from "./session-result.ts"

const provider = vi.hoisted(() => ({
  betterAuth: vi.fn(),
  getSession: vi.fn(),
  handler: vi.fn(),
}))

vi.mock("better-auth", () => ({ betterAuth: provider.betterAuth, getBaseURL: () => "https://app.example" }))

vi.mock("#vitehub/auth/definition", async () => {
  const { defineAuth } = await import("../src/index.ts")
  return { default: defineAuth(({ requestOrigin }) => ({ appName: "ViteHub", baseURL: requestOrigin })) }
})

const session = { session: { id: "session" }, user: { id: "user" } }

function request(url: string): Request {
  return new Request(url, { headers: { cookie: "session=1" } })
}

describe("Auth request instances", () => {
  beforeEach(() => {
    resetAuth()
    provider.betterAuth.mockReset().mockImplementation(() => ({
      $context: Promise.resolve({}),
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    }))
    provider.getSession.mockReset().mockResolvedValue(session)
    provider.handler.mockReset().mockImplementation(async () => new Response("ok"))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetAuth()
  })

  it("reuses one instance for requests with equal resolved options", async () => {
    const definition = defineAuth({ appName: "ViteHub" })
    const guard = withAuth(() => "ok", definition)
    expect(await guard(request("https://app.example/one"))).toBe("ok")
    expect(await guard(requestEvent(request("https://app.example/two")))).toBe("ok")
    expect((await handleAuthRequest(definition, request("https://app.example/api/auth/ok"))).status).toBe(200)
    expect(provider.betterAuth).toHaveBeenCalledOnce()
  })

  it("gives authorize the request event, or the Request of a direct call", async () => {
    const definition = defineAuth({ appName: "ViteHub" })
    const events: unknown[] = []
    const authorize = ({ event }: { event: unknown }) => events.push(event) > 0
    const event = requestEvent(request("https://app.example/photo"))
    const direct = request("https://app.example/photo")
    expect(await withAuthorization(authorize, () => "ok", definition)(event)).toBe("ok")
    expect(await withAuthorization(authorize, () => "ok", definition)(direct)).toBe("ok")
    provider.getSession.mockResolvedValueOnce(null)
    expect(await withAnonymousAuthorization(authorize, () => "ok", definition)(event)).toBe("ok")
    expect(events).toEqual([event, direct, event])
  })

  it("reuses the instance of a callback that returns plain values", async () => {
    const definition = defineAuth(({ requestOrigin }) => ({ appName: "ViteHub", baseURL: requestOrigin, socialProviders: { github: { clientId: "id", clientSecret: "secret" } } }))
    const guard = withAuth(() => "ok", definition)
    await guard(request("https://app.example/one"))
    await guard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledOnce()
  })

  it.each(["direct", "guard"])("isolates deferred tenant hooks through the %s lookup", async (lookup) => {
    const definition = defineAuth(ctx => ({
      appName: "ViteHub",
      databaseHooks: { user: { create: { before: async (user: Record<string, unknown>) => ({ data: { ...user, tenant: ctx.request?.headers.get("x-tenant") } }) } } },
    }))
    const guard = withAuth(() => "ok", definition)
    for (const tenant of ["first", "second"]) {
      const req = new Request("https://app.example/", { headers: { "x-tenant": tenant, cookie: "session=1" } })
      if (lookup === "direct") await authForRequest(req, undefined, definition).$context
      else await guard(req)
    }
    const hooks = provider.betterAuth.mock.calls.map(([options]) => options.databaseHooks.user.create.before())
    expect(await Promise.all(hooks)).toEqual([{ data: { tenant: "first" } }, { data: { tenant: "second" } }])
  })

  it("reuses the instance of a callback that constructs plugins and closures, and isolates changed inputs", async () => {
    const resolver = vi.fn(({ env, requestOrigin }: { env: Record<string, unknown>, requestOrigin: string }) => ({
      appName: "ViteHub",
      baseURL: requestOrigin,
      secret: String(env.SECRET ?? "default-secret-at-least-32-characters"),
      emailAndPassword: { enabled: true, sendResetPassword: async () => {} },
      databaseHooks: { user: { create: { before: async (user: Record<string, unknown>) => ({ data: user }) } } },
      plugins: [admin({ defaultRole: String(env.DEFAULT_ROLE ?? "user") })],
      access: { routes: [{ route: "/private/**", authorize: () => true }] },
    }))
    const definition = defineAuth(resolver, { cacheByInput: true })
    let currentEnv: Record<string, unknown> = { SECRET: "first-secret-at-least-32-characters", DEFAULT_ROLE: "user" }
    setAuthRuntimeEnvResolver(() => currentEnv, definition)

    try {
      const first = authForRequest(request("https://app.example/one"), undefined, definition)
      await first.$context
      expect(authForRequest(request("https://app.example/two"), undefined, definition)).toBe(first)
      expect(resolver).toHaveBeenCalledOnce()
      expect(resolver.mock.calls[0]?.[0]).not.toHaveProperty("request")
      expect(provider.betterAuth).toHaveBeenCalledOnce()

      const guard = withAuth(() => "ok", definition)
      expect(await guard(request("https://app.example/three"))).toBe("ok")
      expect((await handleAuthRequest(definition, request("https://app.example/api/auth/ok"))).status).toBe(200)
      expect(provider.betterAuth).toHaveBeenCalledOnce()

      const spoofed = authForRequest(new Request("https://app.example/four", { headers: { "x-forwarded-host": "evil.example" } }), undefined, definition)
      expect(spoofed).toBe(first)
      expect(provider.betterAuth).toHaveBeenCalledOnce()

      const otherOrigin = authForRequest(request("https://other.example/one"), undefined, definition)
      await otherOrigin.$context
      expect(otherOrigin).not.toBe(first)
      expect(provider.betterAuth).toHaveBeenCalledTimes(2)

      currentEnv = { SECRET: "first-secret-at-least-32-characters", DEFAULT_ROLE: "member" }
      const otherRole = authForRequest(request("https://app.example/five"), undefined, definition)
      await otherRole.$context
      expect(otherRole).not.toBe(first)
      expect(provider.betterAuth).toHaveBeenCalledTimes(3)

      currentEnv = { SECRET: "second-secret-at-least-32-characters", DEFAULT_ROLE: "member" }
      const otherSecret = authForRequest(request("https://app.example/six"), undefined, definition)
      await otherSecret.$context
      expect(otherSecret).not.toBe(otherRole)
      expect(provider.betterAuth).toHaveBeenCalledTimes(4)
    }
    finally {
      setAuthRuntimeEnvResolver(undefined, definition)
    }
  })

  it("preserves cacheByInput across applyAuthExtensions so extended definitions reuse one provider", async () => {
    const resolver = vi.fn(({ requestOrigin }: { requestOrigin: string }) => ({
      appName: "ViteHub",
      baseURL: requestOrigin,
      plugins: [admin()],
    }))
    const extended = applyAuthExtensions(
      defineAuth(resolver, { cacheByInput: true }),
      "server/auth.ts",
      [{ file: "server/auth.extend.ts", extension: extendAuth({ plugins: [] }) }],
    )
    const first = authForRequest(request("https://app.example/one"), undefined, extended)
    await first.$context
    for (let i = 0; i < 10; i++) {
      expect(authForRequest(request("https://app.example/two"), undefined, extended)).toBe(first)
    }
    expect(resolver).toHaveBeenCalledOnce()
    expect(provider.betterAuth).toHaveBeenCalledOnce()
  })

  it("runs a cacheByInput callback once for the guards and the Auth route of equal inputs", async () => {
    const resolver = vi.fn(({ env, requestOrigin }: { env: Record<string, unknown>, requestOrigin: string }) => ({
      appName: String(env.TENANT),
      baseURL: requestOrigin,
      plugins: [admin()],
      access: { routes: [{ route: "/private/**", authorize: () => true }] },
    }))
    const definition = defineAuth(resolver, { cacheByInput: true })
    let currentEnv: Record<string, unknown> = { TENANT: "first" }
    setAuthRuntimeEnvResolver(() => currentEnv, definition)
    const guard = withAuth(() => "ok", definition)
    const route = (url: string, headers?: Record<string, string>) => handleAuthRequest(definition, new Request(url, { headers: { cookie: "session=1", ...headers } }))

    try {
      expect(await guard(request("https://app.example/one"))).toBe("ok")
      expect(await guard(request("https://app.example/two"))).toBe("ok")
      expect((await route("https://app.example/api/auth/ok")).status).toBe(200)
      expect((await route("https://app.example/api/auth/get-session")).status).toBe(200)
      expect(resolver).toHaveBeenCalledOnce()
      expect(provider.betterAuth).toHaveBeenCalledOnce()

      currentEnv = { TENANT: "second" }
      expect((await route("https://app.example/api/auth/ok")).status).toBe(200)
      expect((await route("https://other.example/api/auth/ok")).status).toBe(200)
      expect(await guard(request("https://other.example/one"))).toBe("ok")
      expect(resolver.mock.calls.map(([context]) => [context.env.TENANT, context.requestOrigin])).toEqual([
        ["first", "https://app.example"],
        ["second", "https://app.example"],
        ["second", "https://other.example"],
      ])
      expect(provider.betterAuth.mock.calls.map(([options]) => [options.appName, options.baseURL])).toEqual([
        ["first", "https://app.example"],
        ["second", "https://app.example"],
        ["second", "https://other.example"],
      ])

      await route("https://app.example/api/auth/ok", { "x-forwarded-host": "evil.example" })
      await route("https://app.example/api/auth/ok", { "x-forwarded-host": "evil.example" })
      expect(resolver).toHaveBeenCalledTimes(5)
    }
    finally {
      setAuthRuntimeEnvResolver(undefined, definition)
    }
  })

  it("disables proxy trust when the forwarded origin rejects it after a direct cache hit", async () => {
    const definition = defineAuth(({ requestOrigin }) => ({
      appName: "ViteHub",
      advanced: { trustedProxyHeaders: requestOrigin === "https://app.example" },
    }), { cacheByInput: true })
    const direct = authForRequest(request("https://app.example/"), undefined, definition)
    await direct.$context
    const forwarded = new Request("https://app.example/", { headers: { "x-forwarded-host": "other.example" } })
    const fallback = authForRequest(forwarded, undefined, definition)
    expect(fallback).not.toBe(direct)
    expect(provider.betterAuth).toHaveBeenLastCalledWith(expect.objectContaining({
      advanced: expect.objectContaining({ trustedProxyHeaders: false }),
    }))
  })

  it("isolates per-request bindings wrapped in adapter closures and Cloudflare event bindings", async () => {
    class D1Binding {}
    const definition = defineAuth(({ env }) => ({
      appName: "ViteHub",
      database: (() => env.DB) as never,
      plugins: [admin()],
    }), { cacheByInput: true })
    setAuthRuntimeEnvResolver(() => ({ DB: new D1Binding() }), definition)
    try {
      const first = authForRequest(request("https://app.example/one"), undefined, definition)
      await first.$context
      const second = authForRequest(request("https://app.example/two"), undefined, definition)
      await second.$context
      expect(second).not.toBe(first)
      expect(provider.betterAuth).toHaveBeenCalledTimes(2)
    }
    finally {
      setAuthRuntimeEnvResolver(undefined, definition)
    }

    const cfDefinition = defineAuth(() => ({ appName: "ViteHub", plugins: [admin()] }), { cacheByInput: true })
    const cfFirst = authForRequest(
      request("https://app.example/one"),
      requestEvent(request("https://app.example/one"), { DB: new D1Binding() }),
      cfDefinition,
    )
    await cfFirst.$context
    const cfSecond = authForRequest(
      request("https://app.example/two"),
      requestEvent(request("https://app.example/two"), { DB: new D1Binding() }),
      cfDefinition,
    )
    await cfSecond.$context
    expect(cfSecond).not.toBe(cfFirst)
    expect(provider.betterAuth).toHaveBeenCalledTimes(4)
  })

  it("reuses the instance of a callback that calls authDatabase()", async () => {
    const authDatabase = (name: string) => Object.assign(() => { throw new Error("Adapter must not run") }, { vitehubDatabase: name })
    const definition = defineAuth(({ request }) => ({ appName: "ViteHub", database: authDatabase(request?.headers.get("x-database") ?? "default") }))
    const guard = withAuth(() => "ok", definition)
    const send = (database?: string) => guard(new Request("https://app.example/private", { headers: { cookie: "session=1", ...(database ? { "x-database": database } : {}) } }))
    await send()
    await send()
    expect(provider.betterAuth).toHaveBeenCalledOnce()
    await send("other")
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("builds another instance for another baseURL", async () => {
    const guard = withAuth(() => "ok", defineAuth({ appName: "ViteHub" }))
    await guard(request("https://one.example/private"))
    await guard(request("https://two.example/private"))
    await guard(request("https://one.example/private"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
    expect(provider.betterAuth.mock.calls.map(([options]) => options.baseURL)).toEqual(["https://one.example", "https://two.example"])
  })

  it("builds another instance for another proxy trust result or secret", async () => {
    const guard = withAuth(() => "ok", defineAuth(({ request }) => ({
      advanced: { trustedProxyHeaders: request?.headers.get("x-trust") === "1" },
      secret: request?.headers.get("x-secret") ?? undefined,
    })))
    const send = (headers: Record<string, string>) => guard(new Request("https://app.example/private", { headers: { cookie: "session=1", ...headers } }))
    await send({})
    await send({ "x-trust": "1" })
    await send({ "x-secret": "another-secret-at-least-32-bytes-long" })
    await send({})
    expect(provider.betterAuth).toHaveBeenCalledTimes(3)
  })

  it.each([
    ["BETTER_AUTH_SECRET", "first-secret-at-least-32-characters", "second-secret-at-least-32-characters"],
    ["AUTH_SECRET", "first-secret-at-least-32-characters", "second-secret-at-least-32-characters"],
    ["BETTER_AUTH_SECRETS", "1:first-secret-at-least-32-characters", "2:second-secret-at-least-32-characters"],
    ["BETTER_AUTH_TRUSTED_ORIGINS", "https://one.example", "https://two.example"],
  ])("builds another instance when Better Auth's %s changes", async (name, first, second) => {
    const guard = withAuth(() => "ok", defineAuth({ appName: "ViteHub" }))
    vi.stubEnv(name, first)
    await guard(request("https://app.example/one"))
    await guard(request("https://app.example/two"))
    vi.stubEnv(name, second)
    await guard(request("https://app.example/three"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("does not read the environment values that the options replace", async () => {
    vi.stubEnv("VITEHUB_ADMIN_CLAIM", "not-a-hash")
    vi.stubEnv("VITEHUB_SECRET", "short")
    const secret = "explicit-secret-at-least-32-characters"
    for (const runtime of [{ secret }, { secrets: [{ version: 1, value: secret }] }]) {
      const definition = defineAuth(() => ({ adminClaim: false as const, ...runtime }))
      expect((await handleAuthRequest(definition, request("https://app.example/api/auth/ok"))).status).toBe(200)
      expect(await withAuth(() => "ok", definition)(request("https://app.example/private"))).toBe("ok")
    }
  })

  it("does not share an instance that captured the bindings of another request", async () => {
    const definition = defineAuth(({ env }) => ({ appName: "ViteHub", database: env.DB as never }))
    class D1Binding {}
    setAuthRuntimeEnvResolver(() => ({ DB: new D1Binding() }), definition)
    const guard = withAuth(() => "ok", definition)
    await guard(request("https://app.example/one"))
    await guard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
    expect(provider.betterAuth.mock.calls[0]![0].database).not.toBe(provider.betterAuth.mock.calls[1]![0].database)
    setAuthRuntimeEnvResolver(undefined, definition)
  })

  it("builds the instance again after its setup failed", async () => {
    provider.betterAuth.mockImplementationOnce(() => {
      const $context = Promise.reject(new Error("setup failed"))
      $context.catch(() => {})
      return { $context, api: { getSession: returnHeaders(provider.getSession) }, handler: provider.handler }
    })
    const guard = withAuth(() => "ok", defineAuth({ appName: "ViteHub" }))
    await guard(request("https://app.example/one"))
    await new Promise(resolve => setTimeout(resolve))
    await guard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("reuses the instance of the discovered Definition in useAuth()", async () => {
    const first = useAuth(requestEvent(request("https://app.example/one")))
    await first.$context
    expect(useAuth(request("https://app.example/two"))).toBe(first)
    expect(provider.betterAuth).toHaveBeenCalledOnce()
    expect(useAuth(request("https://other.example/one"))).not.toBe(first)
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("keeps an instance that is still starting with the request that started it", async () => {
    let start = (): void => undefined
    provider.betterAuth.mockImplementationOnce(() => ({
      $context: new Promise<object>((resolve) => { start = () => resolve({}) }),
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    }))
    const one = request("https://app.example/one")
    const first = useAuth(one)
    expect(useAuth(one)).toBe(first)
    const second = useAuth(request("https://app.example/two"))
    expect(second).not.toBe(first)
    expect(useAuth(one)).toBe(first)
    await second.$context
    expect(useAuth(request("https://app.example/three"))).toBe(second)
    start()
    await first.$context
    expect(useAuth(one)).toBe(second)
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("shares cacheByInput options while each request starts its own provider", async () => {
    const resolver = vi.fn(() => ({ appName: "ViteHub", plugins: [admin()] }))
    const definition = defineAuth(resolver, { cacheByInput: true })
    const first = authForRequest(request("https://app.example/one"), undefined, definition)
    const second = authForRequest(request("https://app.example/two"), undefined, definition)
    expect(second).not.toBe(first)
    expect(resolver).toHaveBeenCalledOnce()
    await Promise.all([first.$context, second.$context])
    expect(authForRequest(request("https://app.example/three"), undefined, definition)).toBe(first)
  })

  it("keeps the options of a provider that finishes after its options leave the cache", async () => {
    const resolver = vi.fn(() => ({ appName: "ViteHub", plugins: [admin()] }))
    const definition = defineAuth(resolver, { cacheByInput: true })
    let start = (): void => undefined
    provider.betterAuth.mockImplementationOnce(() => ({
      $context: new Promise<object>((resolve) => { start = () => resolve({}) }),
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    }))
    const first = authForRequest(request("https://app.example/one"), undefined, definition)
    for (let index = 0; index < 16; index++) {
      await authForRequest(request(`https://tenant${index}.example/`), undefined, definition).$context
    }
    start()
    await first.$context
    expect(authForRequest(request("https://app.example/two"), undefined, definition)).toBe(first)
    expect(resolver).toHaveBeenCalledTimes(17)
  })

  it("shares static providers across requests only after startup", async () => {
    const definition = defineAuth({ appName: "ViteHub" })
    const one = request("https://app.example/one")
    const first = authForRequest(one, undefined, definition)
    expect(authForRequest(one, undefined, definition)).toBe(first)
    expect(authForRequest(request("https://app.example/two"), undefined, definition)).not.toBe(first)
    await first.$context
    expect(authForRequest(request("https://app.example/three"), undefined, definition)).toBe(first)
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("shares a successful instance after another request's startup fails", async () => {
    let start = (): void => undefined
    provider.betterAuth.mockImplementationOnce(() => ({
      $context: new Promise<object>((resolve) => { start = () => resolve({}) }),
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    })).mockImplementationOnce(() => ({
      $context: Promise.reject(new Error("setup failed")),
      api: { getSession: returnHeaders(provider.getSession) },
      handler: provider.handler,
    }))

    const first = useAuth(request("https://app.example/one"))
    const second = useAuth(request("https://app.example/two"))
    await expect(second.$context).rejects.toThrow("setup failed")
    start()
    await first.$context
    expect(useAuth(request("https://app.example/three"))).toBe(first)
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("reads the session once for every guard of one request", async () => {
    const definition = defineAuth({ access: { routes: ["/private/**"] }, appName: "ViteHub" })
    const access = createAuthAccessHandler([{ route: "/private/**" }], definition)
    const handler = withAuthorization(true, withAuth(() => "ok", definition), definition)
    const app = new H3().get("/private/data", async (event) => {
      expect(await access(event)).toBeUndefined()
      await requireAuth(event, definition)
      return handler(event)
    })

    expect(await (await app.fetch(request("https://app.example/private/data"))).text()).toBe("ok")
    expect(provider.getSession).toHaveBeenCalledOnce()

    await app.fetch(request("https://app.example/private/data"))
    expect(provider.getSession).toHaveBeenCalledTimes(2)
  })

  it("reuses one provider across Cloudflare env wrappers with identical values and isolates differing secrets, URLs, and bindings", async () => {
    class D1Binding { query() {} }
    class WorkerEnv {
      SECRET: string
      APP_URL: string
      DB: D1Binding
      constructor(secret: string, appUrl: string, db: D1Binding) {
        this.SECRET = secret
        this.APP_URL = appUrl
        this.DB = db
      }
    }
    const sharedDb = new D1Binding()
    const otherDb = new D1Binding()
    const resolver = vi.fn(({ env, requestOrigin }: { env: Record<string, unknown>, requestOrigin: string }) => ({
      appName: String(env.APP_URL),
      baseURL: requestOrigin,
      secret: String(env.SECRET),
      plugins: [admin()],
    }))
    const definition = defineAuth(resolver, { cacheByInput: true })
    setAuthRuntimeEnvResolver(
      event => ((event as { env?: Record<string, unknown> } | undefined)?.env ?? {}),
      definition,
    )

    try {
      const secretA = "first-cloudflare-secret-at-least-32-chars"
      const secretB = "second-cloudflare-secret-at-least-32-chars"

      const firstReq = request("https://app.example/one")
      const first = authForRequest(
        firstReq,
        requestEvent(firstReq, new WorkerEnv(secretA, "https://app.example", sharedDb) as unknown as Record<string, unknown>),
        definition,
      )
      await first.$context

      const secondReq = request("https://app.example/two")
      const second = authForRequest(
        secondReq,
        requestEvent(secondReq, new WorkerEnv(secretA, "https://app.example", sharedDb) as unknown as Record<string, unknown>),
        definition,
      )
      expect(second).toBe(first)

      const getterEnv: Record<string, unknown> = {}
      Object.defineProperty(getterEnv, "DB", { enumerable: true, get: () => sharedDb })
      Object.defineProperty(getterEnv, "SECRET", { enumerable: true, get: () => secretA })
      Object.defineProperty(getterEnv, "APP_URL", { enumerable: true, get: () => "https://app.example" })
      const thirdReq = request("https://app.example/three")
      expect(authForRequest(thirdReq, requestEvent(thirdReq, getterEnv), definition)).toBe(first)

      const shuffledReq = request("https://app.example/four")
      expect(authForRequest(shuffledReq, requestEvent(shuffledReq, { DB: sharedDb, APP_URL: "https://app.example", SECRET: secretA }), definition)).toBe(first)
      expect(resolver).toHaveBeenCalledOnce()
      expect(provider.betterAuth).toHaveBeenCalledOnce()

      const diffSecretReq = request("https://app.example/five")
      const diffSecret = authForRequest(
        diffSecretReq,
        requestEvent(diffSecretReq, new WorkerEnv(secretB, "https://app.example", sharedDb) as unknown as Record<string, unknown>),
        definition,
      )
      await diffSecret.$context
      expect(diffSecret).not.toBe(first)

      const diffUrlReq = request("https://app.example/six")
      const diffUrl = authForRequest(
        diffUrlReq,
        requestEvent(diffUrlReq, new WorkerEnv(secretA, "https://other.example", sharedDb) as unknown as Record<string, unknown>),
        definition,
      )
      await diffUrl.$context
      expect(diffUrl).not.toBe(first)
      expect(diffUrl).not.toBe(diffSecret)

      const diffDbReq = request("https://app.example/seven")
      const diffDb = authForRequest(
        diffDbReq,
        requestEvent(diffDbReq, new WorkerEnv(secretA, "https://app.example", otherDb) as unknown as Record<string, unknown>),
        definition,
      )
      await diffDb.$context
      expect(diffDb).not.toBe(first)
      expect(provider.betterAuth).toHaveBeenCalledTimes(4)

      class PrivateEnv {
        [key: string]: unknown
        APP_URL = "https://app.example"
        #secret: string
        constructor(secret: string) { this.#secret = secret }
        get SECRET() { return this.#secret }
      }
      const resolve = (env: Record<string, unknown>) => {
        const req = request("https://app.example/private")
        return authForRequest(req, requestEvent(req, env), definition)
      }
      const hidden = (secret: string) => Object.defineProperty({ APP_URL: "https://app.example" }, "SECRET", { value: secret })
      for (const wrap of [(secret: string) => new PrivateEnv(secret), hidden]) {
        const previous = resolve(wrap(secretA))
        await previous.$context
        expect(resolve(wrap(secretB))).not.toBe(previous)
        expect(provider.betterAuth).toHaveBeenLastCalledWith(expect.objectContaining({ secret: secretB }))
      }
    }
    finally {
      setAuthRuntimeEnvResolver(undefined, definition)
    }
  })

  it("caches static defineAuth providers per (origin, env) and invalidates cleanly when env changes", async () => {
    const definition = defineAuth({ appName: "ViteHub Static", plugins: [admin()] })
    const guard = withAuth(() => "ok", definition)

    vi.stubEnv("VITEHUB_ADMINS", "github:1")
    await guard(request("https://one.example/a"))
    await guard(request("https://one.example/b"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(1)

    await guard(request("https://two.example/a"))
    await guard(request("https://two.example/b"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)

    await guard(request("https://one.example/c"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)

    vi.stubEnv("VITEHUB_ADMINS", "github:2")
    await guard(request("https://one.example/d"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(3)
    await guard(request("https://one.example/e"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(3)

    const cfReq = request("https://one.example/f")
    await guard(requestEvent(cfReq, { VITEHUB_ADMINS: "github:3" }))
    expect(provider.betterAuth).toHaveBeenCalledTimes(4)

    const direct = (secret: string) => {
      const req = request("https://one.example/direct")
      return authForRequest(req, requestEvent(req, { BETTER_AUTH_SECRET: secret }), definition)
    }
    const firstSecret = "first-cloudflare-secret-at-least-32-chars"
    const secondSecret = "second-cloudflare-secret-at-least-32-chars"
    const first = direct(firstSecret)
    await first.$context
    expect(direct(firstSecret)).toBe(first)
    expect(direct(secondSecret)).not.toBe(first)
    expect(provider.betterAuth).toHaveBeenLastCalledWith(expect.objectContaining({ secret: secondSecret }))
  })
})
