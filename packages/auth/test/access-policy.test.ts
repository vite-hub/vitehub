import { bearer } from "better-auth/plugins"
import { memoryAdapter } from "better-auth/adapters/memory"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createAccessPolicyPlugin } from "../src/access-policy.ts"
import { defineAuth } from "../src/index.ts"
import { createAuth, getAuthForDefinition, handleAuthRequest, withAuth } from "../src/internal/server.ts"
import { stateless } from "../src/presets.ts"
import { defineFixedAuth } from "./fixed-auth.ts"

import type { AuthAccessPolicy, AuthAccessPolicyContext, AuthDefinition } from "../src/index.ts"
import { authRequest, cookieHeader, memoryStorage, memoryTables, signUpRequest } from "./support/http.ts"

const origin = "http://localhost:3000"
const secret = "vitehub-access-policy-test-secret-4d1c9b7e2a"

function createPolicyAuth(allow: AuthAccessPolicy["allow"], recheck?: AuthAccessPolicy["recheck"], cookieCache = false, bearerAuth = false) {
  const db = memoryTables({ openSignUps: true })
  const definition = defineFixedAuth({
    access: { policy: { allow, ...(recheck === undefined ? {} : { recheck }) } },
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    secret,
    plugins: bearerAuth ? [bearer()] : [],
    ...(cookieCache ? { session: { cookieCache: { enabled: true, maxAge: 300 } } } : {}),
  })
  return { db, definition }
}

function signUp(definition: AuthDefinition, email = "ada@example.com"): Promise<Response> {
  return handleAuthRequest(definition, signUpRequest(origin, { email }))
}

function getSession(definition: AuthDefinition, cookie: string): Promise<Response> {
  return handleAuthRequest(definition, authRequest(origin, "get-session", undefined, { cookie }))
}

afterEach(() => {
  vi.useRealTimers()
})

describe("access.policy", () => {
  it("refuses a sign-in that `allow` refuses, and creates no session", async () => {
    const allow = vi.fn(({ user }: AuthAccessPolicyContext) => user.email !== "eve@example.com")
    const { db, definition } = createPolicyAuth(allow)

    expect((await signUp(definition)).status).toBe(200)
    const refused = await signUp(definition, "eve@example.com")

    expect(refused.ok).toBe(false)
    expect(cookieHeader(refused)).not.toContain("session_token")
    expect(db.session!.map(session => session.userId)).toEqual([db.user!.find(user => user.email === "ada@example.com")!.id])
    expect(allow).toHaveBeenCalledWith(expect.objectContaining({ user: expect.objectContaining({ email: "eve@example.com" }) }))
  })

  it.each([false, true])("ends the session when a recheck refuses the user (cookie cache: %s)", async (cookieCache) => {
    let member = true
    const { db, definition } = createPolicyAuth(() => member, "0s", cookieCache)
    const cookie = cookieHeader(await signUp(definition))
    expect(await (await getSession(definition, cookie)).json()).toMatchObject({ user: { email: "ada@example.com" } })

    member = false
    const response = await getSession(definition, cookie)

    expect(await response.json()).toBeNull()
    expect(response.headers.getSetCookie().some(value => /^better-auth\.session_token=;.*Max-Age=0/i.test(value))).toBe(true)
    expect(db.session).toHaveLength(0)
    member = true
    expect(await (await getSession(definition, cookie)).json()).toBeNull()
  })

  it("answers 401 from the ViteHub guards once the policy refuses the user", async () => {
    let member = true
    const { db, definition } = createPolicyAuth(() => member, "0s")
    const cookie = cookieHeader(await signUp(definition))
    const handler = vi.fn(() => new Response("ok"))
    const guarded = withAuth(handler, definition)
    const request = () => new Request(`${origin}/private`, { headers: { accept: "application/json", cookie } })
    expect((await guarded(request())).status).toBe(200)

    member = false

    expect((await guarded(request())).status).toBe(401)
    expect(handler).toHaveBeenCalledOnce()
    expect(db.session).toHaveLength(0)
  })

  it.each([
    ["session", true], ["guard", true], ["session", false], ["guard", false],
  ] as const)("revokes a refused bearer-only %s request (signed: %s)", async (kind, signed) => {
    let member = true
    const allow = vi.fn(() => member)
    const { db, definition } = createPolicyAuth(allow, "0s", true, true)
    const signup = await signUp(definition)
    const token = signed ? signup.headers.get("set-auth-token")! : String(db.session![0]!.token)
    expect(token).toBeTruthy()
    const headers = { authorization: `Bearer ${token}`, accept: "application/json" }
    const handler = vi.fn(() => new Response("protected"))
    const guarded = withAuth(handler, definition)
    const request = () => kind === "session"
      ? handleAuthRequest(definition, new Request(`${origin}/api/auth/get-session`, { headers }))
      : guarded(new Request(`${origin}/private`, { headers }))
    const allowed = await request()
    expect(allowed.status).toBe(200)
    if (kind === "session") expect(await allowed.json()).toMatchObject({ user: { email: "ada@example.com" } })
    else expect(await allowed.text()).toBe("protected")
    expect(allow).toHaveBeenCalledTimes(2)
    member = false
    const refused = await request()
    if (kind === "session") {
      expect(await refused.json()).toBeNull()
      expect(refused.headers.getSetCookie().some(value => /session_token=;.*Max-Age=0/i.test(value))).toBe(true)
    }
    else expect(refused.status).toBe(401)
    expect(allow.mock.calls.length).toBeGreaterThan(1)
    expect(db.session).toHaveLength(0)
    member = true
    const replay = await request()
    if (kind === "session") expect(await replay.json()).toBeNull()
    else expect(replay.status).toBe(401)
  })

  it("keeps an allowed answer for `recheck`", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const allow = vi.fn(() => true)
    const { definition } = createPolicyAuth(allow, "1m")
    const cookie = cookieHeader(await signUp(definition))
    expect(allow).toHaveBeenCalledOnce()

    await getSession(definition, cookie)
    await getSession(definition, cookie)
    expect(allow).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(60_001)
    await getSession(definition, cookie)
    expect(allow).toHaveBeenCalledTimes(2)
  })

  it("reads the session once in a request for a session allowed within `recheck`", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { db, definition } = createPolicyAuth(() => true, "1m")
    const cookie = cookieHeader(await signUp(definition))
    let reads = 0
    db.session = new Proxy(db.session!, { get: (rows, key, receiver) => {
      if (key === "filter" || key === "find") reads++
      return Reflect.get(rows, key, receiver)
    } })
    const readsOf = async () => {
      reads = 0
      expect((await getSession(definition, cookie)).status).toBe(200)
      return reads
    }
    const allowed = await readsOf()
    vi.advanceTimersByTime(60_001)
    expect([allowed, await readsOf(), await readsOf()]).toEqual([1, 2, 1])
  })

  it("ends a deleted session within `recheck` when the cookie cache is on", async () => {
    const { db, definition } = createPolicyAuth(() => true, "1m", true)
    const cookie = cookieHeader(await signUp(definition))
    expect(await (await getSession(definition, cookie)).json()).toMatchObject({ user: { email: "ada@example.com" } })
    db.session!.length = 0
    expect(await (await getSession(definition, cookie)).json()).toBeNull()
  })

  it("fails the request and keeps the session when `allow` throws", async () => {
    let fail = false
    const { db, definition } = createPolicyAuth(() => {
      if (fail) throw new Error("membership service is down")
      return true
    }, "0s")
    const cookie = cookieHeader(await signUp(definition))

    fail = true
    const response = await getSession(definition, cookie)

    expect(response.status).toBe(500)
    expect(db.session).toHaveLength(1)
    fail = false
    expect(await (await getSession(definition, cookie)).json()).toMatchObject({ user: { email: "ada@example.com" } })
  })

  it("gives `allow` the access token of a provider account", async () => {
    const tokens: Array<string | null> = []
    const { db, definition } = createPolicyAuth(async ({ accessToken }) => {
      tokens.push(await accessToken("github"))
      return true
    }, "0s")
    const cookie = cookieHeader(await signUp(definition))
    db.account!.push({ id: "github-account", accountId: "22072217", providerId: "github", userId: db.user![0]!.id, accessToken: "gho_member", createdAt: new Date(), updatedAt: new Date() })

    await getSession(definition, cookie)

    expect(tokens).toEqual([null, "gho_member"])
  })

  it("rejects a policy without an `allow` function or with a negative `recheck`", () => {
    // @ts-expect-error allow is required.
    expect(() => defineAuth({ access: { policy: {} } })).toThrow(expect.objectContaining({ code: "AUTH_C0065" }))
    expect(() => defineAuth({ access: { policy: { allow: () => true, recheck: "-1s" as never } } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
    expect(() => defineAuth({ access: { policy: { allow: () => true, recheck: 300_000 as never } } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID", fix: expect.stringContaining("\"5m\"") }))
    // @ts-expect-error public takes route strings.
    expect(() => defineAuth({ access: { public: ["/", 1] } })).toThrow(expect.objectContaining({ code: "AUTH_C0064" }))
    expect(() => defineAuth({ access: { public: ["login"] } })).toThrow(expect.objectContaining({ code: "AUTH_C0064" }))
  })

  it("needs a session store, because it cannot end a session that lives only in a cookie", () => {
    const definition = defineAuth(() => ({ access: { policy: { allow: () => true } }, preset: stateless(), secret }))

    expect(() => createAuth(definition)).toThrow(expect.objectContaining({ code: "AUTH_C0066" }))
  })

  it("reuses stored.user from findSession and avoids async WebCrypto hashing on recheck", async () => {
    const { definition } = createPolicyAuth(() => true, "0s")
    const auth = getAuthForDefinition(definition)
    const signup = await auth.handler(signUpRequest(origin, { email: "ada@example.com" }))
    const cookie = cookieHeader(signup)
    const ctx = await auth.$context
    const findUserById = vi.spyOn(ctx.internalAdapter, "findUserById")
    const digestSpy = vi.spyOn(crypto.subtle, "digest")

    const response = await auth.handler(authRequest(origin, "get-session", undefined, { cookie }))

    expect(response.status).toBe(200)
    expect(findUserById).not.toHaveBeenCalled()
    expect(digestSpy).not.toHaveBeenCalled()
    findUserById.mockRestore()
    digestSpy.mockRestore()
  })

  it("reads the database user on recheck when a user field has returned: false", async () => {
    const db = memoryTables({ openSignUps: true })
    const definition = defineFixedAuth({
      access: { policy: { allow: ({ user }) => user.suspended !== true, recheck: "0s" } },
      database: memoryAdapter(db),
      emailAndPassword: { enabled: true },
      secret,
      user: { additionalFields: { suspended: { type: "boolean", defaultValue: false, returned: false } } },
    })
    const auth = getAuthForDefinition(definition)
    const cookie = cookieHeader(await auth.handler(signUpRequest(origin, { email: "ada@example.com" })))
    const allowed = await (await auth.handler(authRequest(origin, "get-session", undefined, { cookie }))).json()
    expect(allowed).toMatchObject({ user: { email: "ada@example.com" } })
    expect((allowed as { user: Record<string, unknown> }).user).not.toHaveProperty("suspended")

    db.user![0]!.suspended = true

    const refused = await auth.handler(authRequest(origin, "get-session", undefined, { cookie }))
    expect(await refused.json()).toBeNull()
    expect(db.session).toHaveLength(0)
  })

  it("reads the fresh database user on recheck when secondaryStorage is enabled", async () => {
    const db = memoryTables({ openSignUps: true })
    const definition = defineFixedAuth({
      access: { policy: { allow: ({ user }) => user.name !== "Suspended", recheck: "0s" } },
      database: memoryAdapter(db),
      emailAndPassword: { enabled: true },
      secondaryStorage: memoryStorage().storage,
      secret,
    })
    const auth = getAuthForDefinition(definition)
    const cookie = cookieHeader(await auth.handler(signUpRequest(origin, { email: "ada@example.com" })))
    expect(await (await auth.handler(authRequest(origin, "get-session", undefined, { cookie }))).json()).toMatchObject({
      user: { email: "ada@example.com" },
    })

    db.user![0]!.name = "Suspended"

    const refused = await auth.handler(authRequest(origin, "get-session", undefined, { cookie }))
    expect(await refused.json()).toBeNull()
    db.user![0]!.name = "Ada"
    expect(await (await auth.handler(authRequest(origin, "get-session", undefined, { cookie }))).json()).toBeNull()
  })

  it("evicts least-recently-used entries when the cache exceeds its bound", async () => {
    const allow = vi.fn(() => true)
    const plugin = createAccessPolicyPlugin({ policy: { allow, recheck: "5m" } })
    plugin.init?.({} as never)
    const user = { id: "u1", email: "ada@example.com", name: "Ada", emailVerified: true, createdAt: new Date(), updatedAt: new Date() }

    await plugin.allows(user, "session:keep-hot")
    await plugin.allows(user, "session:evict-cold")
    for (let i = 0; i < 4094; i++) await plugin.allows(user, `session:fill-${i}`)
    expect(await plugin.allows(user, "session:keep-hot")).toBe(true)
    await plugin.allows(user, "session:overflow-1")
    await plugin.allows(user, "session:overflow-2")

    const callsBefore = allow.mock.calls.length
    expect(await plugin.allows(user, "session:keep-hot")).toBe(true)
    expect(allow).toHaveBeenCalledTimes(callsBefore)

    expect(await plugin.allows(user, "session:evict-cold")).toBe(true)
    expect(allow).toHaveBeenCalledTimes(callsBefore + 1)
  })

  it("evicts expired entries lazily on lookup and prevents key delimiter collisions", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const allow = vi.fn(({ user }: AuthAccessPolicyContext) => user.id !== "a")
    const plugin = createAccessPolicyPlugin({ policy: { allow, recheck: "1m" } })
    plugin.init?.({} as never)
    const baseUser = { email: "ada@example.com", name: "Ada", emailVerified: true, createdAt: new Date(), updatedAt: new Date() }

    expect(await plugin.allows({ ...baseUser, id: "a:b" }, "c")).toBe(true)
    expect(await plugin.allows({ ...baseUser, id: "a" }, "b:c")).toBe(false)
    expect(allow).toHaveBeenCalledTimes(2)

    expect(await plugin.allows({ ...baseUser, id: "a:b" }, "c")).toBe(true)
    expect(allow).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(60_001)
    expect(await plugin.allows({ ...baseUser, id: "a:b" }, "c")).toBe(true)
    expect(allow).toHaveBeenCalledTimes(3)
  })
})
