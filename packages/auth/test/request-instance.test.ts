import { SecretEnv } from "@vite-hub/env"
import { H3 } from "h3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/index.ts"
import { authForRequest } from "../src/auth-instance.ts"
import { mcpOAuth } from "../src/mcp.ts"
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

  it("reuses one instance for a callback that builds adapters, hooks, policy, and plugins from env and requestOrigin", async () => {
    let members = "alice@example.com"
    let secret = "first-secret-at-least-32-bytes-long"
    const makeAdapter = () => () => ({ id: "drizzle" })
    const makePlugin = (origin: string) => ({
      endpoints: { check: () => origin },
      id: "example-plugin",
      options: { origin },
    })
    const definition = defineAuth(({ env, requestOrigin }) => ({
      access: { policy: { allow: ({ user }) => String(env.members).includes(user.email) } },
      appName: "ViteHub",
      baseURL: requestOrigin,
      database: makeAdapter() as never,
      databaseHooks: { user: { create: { before: async user => (String(env.members).includes(user.email) ? { data: user } : false) } } },
      plugins: [
        ...mcpOAuth({ loginPage: "/oauth", resource: `${requestOrigin}/mcp` }),
        makePlugin(requestOrigin) as never,
      ],
      secret: (env.secret as SecretEnv<string>).unseal(),
    }))
    setAuthRuntimeEnvResolver(() => ({
      members,
      secret: new SecretEnv(secret),
    }), definition)

    const guard = withAuth(() => "ok", definition)
    await guard(request("https://app.example/one"))
    await guard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledOnce()

    members = "bob@example.com"
    await guard(request("https://app.example/three"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)

    secret = "second-secret-at-least-32-bytes-long"
    await guard(request("https://app.example/four"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(3)

    setAuthRuntimeEnvResolver(undefined, definition)
  })

  it("does not share an instance when a callback wraps a per-request env binding in an adapter closure", async () => {
    class D1Binding {}
    const definition = defineAuth(({ env }) => ({
      appName: "ViteHub",
      database: (() => env.DB) as never,
    }))
    setAuthRuntimeEnvResolver(() => ({ DB: new D1Binding() }), definition)

    const guard = withAuth(() => "ok", definition)
    await guard(request("https://app.example/one"))
    await guard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
    setAuthRuntimeEnvResolver(undefined, definition)
  })

  it("skips async getter entries on null-prototype Server Env namespaces without invoking them", async () => {
    const asyncGetter = vi.fn(() => {
      throw new Error("async env provider must not be read synchronously")
    })
    const definition = defineAuth(({ env, requestOrigin }) => ({
      appName: "ViteHub",
      baseURL: requestOrigin,
      database: (() => "adapter") as never,
      secret: (env.secret as SecretEnv<string>).unseal(),
    }))
    setAuthRuntimeEnvResolver(() => {
      const namespace = Object.create(null) as Record<string, unknown>
      namespace.secret = new SecretEnv("namespace-secret-at-least-32-bytes")
      Object.defineProperty(namespace, "asyncToken", { enumerable: true, get: asyncGetter })
      return namespace
    }, definition)

    const guard = withAuth(() => "ok", definition)
    await guard(request("https://app.example/one"))
    await guard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledOnce()
    expect(asyncGetter).not.toHaveBeenCalled()
    setAuthRuntimeEnvResolver(undefined, definition)
  })

  it("rebuilds when a callback switches closures or returns distinct bound functions", async () => {
    let allow = true
    const switched = defineAuth(() => ({
      access: { policy: { allow: allow ? () => true : () => false } },
      appName: "ViteHub",
      database: "memory",
    }))
    const switchedGuard = withAuth(() => "ok", switched)
    await switchedGuard(request("https://app.example/one"))
    await switchedGuard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledOnce()
    allow = false
    await switchedGuard(request("https://app.example/three"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)

    provider.betterAuth.mockClear()
    const base = function check(this: { ok: boolean }) { return this.ok }
    const bound = defineAuth(() => ({
      access: { policy: { allow: base.bind({ ok: true }) } },
      appName: "ViteHub",
      database: "memory",
    }))
    const boundGuard = withAuth(() => "ok", bound)
    await boundGuard(request("https://app.example/one"))
    await boundGuard(request("https://app.example/two"))
    expect(provider.betterAuth).toHaveBeenCalledTimes(2)
  })

  it("reuses mcpOAuth() plugins for equal options and separates different resources", () => {
    const first = mcpOAuth({ loginPage: "/oauth", resource: "https://one.example/mcp" })
    const second = mcpOAuth({ loginPage: "/oauth", resource: "https://one.example/mcp" })
    const third = mcpOAuth({ loginPage: "/oauth", resource: "https://two.example/mcp" })
    expect(second).not.toBe(first)
    expect(second[0]).toBe(first[0])
    expect(second[1]).toBe(first[1])
    expect(second[2]).toBe(first[2])
    expect(third[1]).not.toBe(first[1])
  })
})
