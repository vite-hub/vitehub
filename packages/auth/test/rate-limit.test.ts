import { afterEach, describe, expect, it, vi } from "vitest"

import type { SecondaryStorage } from "better-auth"

import { authDatabase } from "../src/database.ts"
import { defineAuth } from "../src/definition.ts"
import type { AuthDefinition } from "../src/types.ts"
import { createAuthForRequest, createAuthHandler, createBetterAuthOptions, handleAuthRequest, resetAuth } from "../src/internal/server.ts"
import { openSignUps } from "./open-sign-ups.ts"
import { requestEvent } from "./request-event.ts"

const secret = "abcdefghijklmnopqrstuvwxyz0123456789"
const definition = defineAuth(() => ({ database: "memory" as const, emailAndPassword: { enabled: true }, secret }))
let ipCounter = 0

function nextAddress(): string {
  ipCounter += 1
  return `198.51.100.${ipCounter}`
}

function workerRuntime() {
  vi.stubGlobal("__VITEHUB_AUTH_DEV__", false)
  vi.stubEnv("NODE_ENV", "")
}

function signIn(headers: Record<string, string> = {}): Request {
  return new Request("https://app.example.com/api/auth/sign-in/email", {
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }),
    headers: { "content-type": "application/json", origin: "https://app.example.com", ...headers },
    method: "POST",
  })
}

function cloudflareRequest(address: string, headers: Record<string, string> = {}): Request {
  const request = signIn({ "cf-connecting-ip": address, ...headers })
  Object.defineProperty(request, "ip", { get: () => request.headers.get("cf-connecting-ip") })
  return request
}

function cloudflareGet(address: string, path: string): Request {
  return cloudflareRequestAt(address, `https://app.example.com/api/auth${path}`)
}

function cloudflareRequestAt(address: string, url: string, method = "GET"): Request {
  const request = new Request(url, { method, headers: { "cf-connecting-ip": address, origin: new URL(url).origin } })
  Object.defineProperty(request, "ip", { get: () => address })
  return request
}

async function storedKeys(definition: AuthDefinition, address: string): Promise<string[]> {
  const context = await createAuthForRequest(definition, signIn()).$context
  const rows = await context.adapter.findMany<{ key: string }>({ model: "rateLimit" })
  return rows.map(row => row.key).filter(key => key.startsWith(`${address}|`)).sort()
}

function standardEvent(request: Request, clientAddress?: string) {
  return requestEvent(Object.assign(request, { context: { clientAddress } }))
}

async function statuses(requests: Array<() => Promise<Response>>): Promise<number[]> {
  const result: number[] = []
  for (const send of requests) result.push((await send()).status)
  return result
}

describe("Auth rate limiting", () => {
  afterEach(() => {
    resetAuth()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it("turns the limiter on in a Worker build without NODE_ENV", async () => {
    workerRuntime()
    const auth = createAuthForRequest(definition, signIn())
    expect((await auth.$context).rateLimit.enabled).toBe(true)
  })

  it("keeps the limiter off on a development server", async () => {
    vi.stubGlobal("__VITEHUB_AUTH_DEV__", true)
    vi.stubEnv("NODE_ENV", "production")
    const auth = createAuthForRequest(definition, signIn())
    expect((await auth.$context).rateLimit.enabled).toBe(false)
  })

  it("keeps an explicit rateLimit.enabled", async () => {
    workerRuntime()
    const auth = createAuthForRequest(defineAuth(() => ({ database: "memory" as const, rateLimit: { enabled: false }, secret })), signIn())
    expect((await auth.$context).rateLimit.enabled).toBe(false)
  })

  it("limits each cf-connecting-ip address in its own bucket", async () => {
    workerRuntime()
    const first = nextAddress()
    const second = nextAddress()
    const send = (address: string) => () => handleAuthRequest(definition, cloudflareRequest(address))

    expect(await statuses([send(first), send(first), send(first), send(first)])).toEqual([401, 401, 401, 429])
    expect(await statuses([send(second)])).toEqual([401])
  })

  it("reads the Standard Context client address of the event", async () => {
    workerRuntime()
    const first = nextAddress()
    const second = nextAddress()
    const send = (address: string) => () => {
      const request = signIn()
      return handleAuthRequest(definition, standardEvent(request, address))
    }

    expect(await statuses([send(first), send(first), send(first), send(first)])).toEqual([401, 401, 401, 429])
    expect(await statuses([send(second)])).toEqual([401])
  })

  it("limits manual Web Request hosts by the supplied peer address", async () => {
    workerRuntime()
    const handler = createAuthHandler(definition)
    const first = nextAddress()
    const second = nextAddress()
    const send = (clientAddress: string, index: number) => () => handler(signIn({
      "x-forwarded-for": `203.0.113.${index}`,
      "x-vitehub-client-address": `203.0.113.${index}`,
    }), { clientAddress })

    expect(await statuses([send(first, 1), send(first, 2), send(first, 3), send(first, 4)])).toEqual([401, 401, 401, 429])
    expect(await statuses([send(second, 5)])).toEqual([401])
  })

  it("ignores client-sent X-Forwarded-For and client address headers", async () => {
    workerRuntime()
    const address = nextAddress()
    const send = (index: number) => () => handleAuthRequest(definition, cloudflareRequest(address, {
      "x-forwarded-for": `203.0.113.${index}`,
      "x-vitehub-client-address": `203.0.113.${index}`,
    }))

    expect(await statuses([send(1), send(2), send(3), send(4)])).toEqual([401, 401, 401, 429])
  })

  it("ignores client-sent X-Forwarded-For with advanced.trustedProxyHeaders", async () => {
    workerRuntime()
    const proxied = defineAuth(() => ({ advanced: { trustedProxyHeaders: true }, database: "memory" as const, emailAndPassword: { enabled: true }, secret }))
    const address = nextAddress()
    const send = (index: number) => () => handleAuthRequest(proxied, standardEvent(signIn({ "x-forwarded-for": `203.0.113.${index}` }), address))

    expect(await statuses([send(1), send(2), send(3), send(4)])).toEqual([401, 401, 401, 429])
  })

  it("records the host address on a session and drops a client-sent one", async () => {
    workerRuntime()
    const address = nextAddress()
    const signUp = (email: string, headers: Record<string, string>) => new Request("https://app.example.com/api/auth/sign-up/email", {
      body: JSON.stringify({ email, name: "Ada", password: "correct-horse-battery" }),
      headers: { "content-type": "application/json", origin: "https://app.example.com", ...headers },
      method: "POST",
    })
    const auth = createAuthForRequest(definition, signIn())
    const context = await auth.$context
    const ipOf = async (token: string) => (await context.internalAdapter.findSession(token))?.session.ipAddress ?? null

    const viaHandler = signUp("handler@example.com", { "cf-connecting-ip": address, "x-vitehub-client-address": "203.0.113.50" })
    Object.defineProperty(viaHandler, "ip", { get: () => viaHandler.headers.get("cf-connecting-ip") })
    const response = await handleAuthRequest(definition, viaHandler)
    const { token } = await response.json() as { token: string }
    expect(await ipOf(token)).toBe(address)

    await openSignUps(createAuthForRequest(definition, signIn()))
    const manualHandler = createAuthHandler(definition)
    const manualResponse = await manualHandler(signUp("manual@example.com", { "x-vitehub-client-address": "203.0.113.52" }), { clientAddress: address })
    expect(manualResponse.status).toBe(200)
    const manualSession = await manualResponse.json() as { token: string }
    expect(await ipOf(manualSession.token)).toBe(address)

    const viaApi = await auth.api.signUpEmail({
      body: { email: "api@example.com", name: "Ada", password: "correct-horse-battery" },
      headers: { "x-vitehub-client-address": "203.0.113.51" },
    })
    expect(await ipOf(viaApi.token!)).not.toBe("203.0.113.51")
  })

  it("counts only requests to the endpoints of the instance", async () => {
    workerRuntime()
    const stored = defineAuth(() => ({ database: "memory" as const, emailAndPassword: { enabled: true }, rateLimit: { storage: "database" as const }, secret }))
    const address = nextAddress()
    for (let index = 0; index < 20; index++) await handleAuthRequest(stored, cloudflareGet(address, `/made-up-${index}`))
    for (let index = 0; index < 5; index++) await handleAuthRequest(stored, cloudflareGet(address, `/callback/provider-${index}`))
    expect(await storedKeys(stored, address)).toEqual([])

    expect(await statuses(Array.from({ length: 4 }, () => () => handleAuthRequest(stored, cloudflareRequest(address))))).toEqual([401, 401, 401, 429])
    expect(await storedKeys(stored, address)).toEqual([`${address}|/sign-in/email`])
  })

  it("applies custom rules of the app, and wildcard rules to endpoints only", async () => {
    workerRuntime()
    const ruled = defineAuth(() => ({
      database: "memory" as const,
      emailAndPassword: { enabled: true },
      rateLimit: { storage: "database" as const, customRules: { "/sign-in/email": { window: 60, max: 1 }, "/get-*": { window: 60, max: 2 }, "/ok": false } },
      secret,
    }))
    const address = nextAddress()
    expect(await statuses([1, 2].map(() => () => handleAuthRequest(ruled, cloudflareRequest(address))))).toEqual([401, 429])
    expect(await statuses([1, 2, 3].map(() => () => handleAuthRequest(ruled, cloudflareGet(address, "/get-session"))))).toEqual([200, 200, 429])
    for (let index = 0; index < 5; index++) await handleAuthRequest(ruled, cloudflareGet(address, `/get-made-up-${index}`))
    for (let index = 0; index < 5; index++) await handleAuthRequest(ruled, cloudflareGet(address, "/ok"))
    expect(await storedKeys(ruled, address)).toEqual([`${address}|/get-session`, `${address}|/sign-in/email`])
  })

  it("preserves app wildcard limits on parameterized endpoints", async () => {
    workerRuntime()
    const ruled = defineAuth(() => ({
      database: "memory" as const,
      rateLimit: { storage: "database" as const, customRules: { "/callback/*": { window: 60, max: 1 } } },
      secret,
    }))
    const address = nextAddress()
    const send = (path: string) => handleAuthRequest(ruled, cloudflareGet(address, path))
    expect((await send("/callback/github/extra")).status).toBe(404)
    expect((await send("/callback/github")).status).toBe(302)
    expect((await send("/callback/github")).status).toBe(429)
    expect((await send("/callback/google")).status).toBe(302)
    expect(await storedKeys(ruled, address)).toEqual([`${address}|/callback/github`, `${address}|/callback/google`])
  })

  it.each([false, true])("matches the endpoint method and skipTrailingSlashes=%s", async (skipTrailingSlashes) => {
    workerRuntime()
    const stored = defineAuth(() => ({
      advanced: { skipTrailingSlashes },
      database: "memory" as const,
      rateLimit: { storage: "database" as const, max: 1 },
      secret,
    }))
    const address = nextAddress()
    const send = (path: string, method = "GET") => handleAuthRequest(stored, cloudflareRequestAt(address, `https://app.example.com${path}`, method))
    expect((await send("/api/auth/ok", "POST")).status).toBe(404)
    expect((await send("/ok")).status).toBe(404)
    expect((await send("/api/auth/ok//")).status).toBe(404)
    expect(await storedKeys(stored, address)).toEqual([])
    expect((await send("/api/auth/ok/")).status).toBe(skipTrailingSlashes ? 200 : 404)
    expect((await send("/api/auth/ok")).status).toBe(skipTrailingSlashes ? 429 : 200)
    expect(await storedKeys(stored, address)).toEqual([`${address}|/ok`])
  })

  it("uses only the selected mount when a dynamic base URL has a fallback", async () => {
    workerRuntime()
    const dynamic = defineAuth(() => ({
      baseURL: { allowedHosts: ["app.example.com"], fallback: "https://fallback.example.com/api/auth/fallback" },
      database: "memory" as const,
      rateLimit: { storage: "database" as const, max: 1 },
      secret,
    }))
    const address = nextAddress()
    const send = (url: string) => handleAuthRequest(dynamic, cloudflareRequestAt(address, url))
    expect((await send("https://app.example.com/api/auth/fallback/ok")).status).toBe(404)
    expect((await send("https://fallback.example.com/api/auth/ok")).status).toBe(404)
    expect(await storedKeys(dynamic, address)).toEqual([])
    expect((await send("https://app.example.com/api/auth/ok")).status).toBe(200)
    expect((await send("https://fallback.example.com/api/auth/fallback/ok")).status).toBe(429)
    expect(await storedKeys(dynamic, address)).toEqual([`${address}|/ok`])
  })

  it("counts only requests to the endpoints of an instance with a dynamic base URL", async () => {
    workerRuntime()
    const dynamic = defineAuth(() => ({
      baseURL: { allowedHosts: ["app.example.com"], protocol: "https" as const },
      database: "memory" as const,
      emailAndPassword: { enabled: true },
      rateLimit: { storage: "database" as const },
      secret,
    }))
    const address = nextAddress()
    for (let index = 0; index < 10; index++) await handleAuthRequest(dynamic, cloudflareGet(address, `/made-up-${index}`))
    expect(await storedKeys(dynamic, address)).toEqual([])
    expect(await statuses([1, 2, 3, 4].map(() => () => handleAuthRequest(dynamic, cloudflareRequest(address))))).toEqual([401, 401, 401, 429])
    expect(await storedKeys(dynamic, address)).toEqual([`${address}|/sign-in/email`])
  })

  it("counts requests to the endpoints of a dynamic base URL with an encoded base path", async () => {
    workerRuntime()
    const encoded = defineAuth(() => ({
      baseURL: { allowedHosts: ["app.example.com"], protocol: "https" as const },
      basePath: "/café/auth",
      database: "memory" as const,
      emailAndPassword: { enabled: true },
      rateLimit: { storage: "database" as const },
      secret,
    }))
    const address = nextAddress()
    const okRequest = () => {
      const request = new Request("https://app.example.com/caf%C3%A9/auth/ok", { headers: { "cf-connecting-ip": address } })
      Object.defineProperty(request, "ip", { get: () => address })
      return request
    }
    expect((await handleAuthRequest(encoded, okRequest())).status).toBe(200)
    expect(await storedKeys(encoded, address)).toEqual([`${address}|/ok`])
  })

  it("keeps counters of a wildcard rule for its whole window", async () => {
    workerRuntime()
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const ruled = defineAuth(() => ({
        database: "memory" as const,
        emailAndPassword: { enabled: true },
        rateLimit: { storage: "database" as const, customRules: { "/sign-in/*": { window: 900, max: 1 } } },
        secret,
      }))
      const address = nextAddress()
      expect((await handleAuthRequest(ruled, cloudflareGet(address, "/get-session"))).status).toBe(200)
      expect((await handleAuthRequest(ruled, cloudflareRequest(address))).status).toBe(401)
      vi.setSystemTime(Date.now() + 120_000)
      expect((await handleAuthRequest(ruled, cloudflareGet(address, "/get-session"))).status).toBe(200)
      expect((await handleAuthRequest(ruled, cloudflareRequest(address))).status).toBe(429)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("stores the counters in the app Database with authDatabase()", () => {
    const options = createBetterAuthOptions(defineAuth(() => ({ database: authDatabase(), secret })))
    expect(options.rateLimit?.storage).toBe("database")
  })

  it("keeps an explicit storage and a secondary storage", () => {
    expect(createBetterAuthOptions(defineAuth(() => ({ database: authDatabase(), rateLimit: { storage: "memory" }, secret }))).rateLimit?.storage).toBe("memory")
    const store: SecondaryStorage = { delete: async () => {}, get: async () => null, getAndDelete: async () => null, increment: async () => 1, set: async () => {} }
    expect(createBetterAuthOptions(defineAuth(() => ({ database: authDatabase(), secondaryStorage: store, secret }))).rateLimit?.storage).toBeUndefined()
  })

  it("reads only the host address unless the app names its own headers", () => {
    expect(createBetterAuthOptions(definition).advanced?.ipAddress?.ipAddressHeaders).toEqual(["x-vitehub-client-address"])
    expect(createBetterAuthOptions(defineAuth(() => ({ advanced: { trustedProxyHeaders: true }, secret }))).advanced?.ipAddress?.ipAddressHeaders).toEqual(["x-vitehub-client-address"])
    expect(createBetterAuthOptions(defineAuth(() => ({ advanced: { ipAddress: { ipAddressHeaders: ["x-real-ip"] } }, secret }))).advanced?.ipAddress?.ipAddressHeaders).toEqual(["x-real-ip"])
  })
})
