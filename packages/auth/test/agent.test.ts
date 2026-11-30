import { beforeEach, describe, expect, it, vi } from "vitest"

import { ViteHubError } from "@vite-hub/runtime"
import { getStandardContext } from "@vite-hub/runtime/internal/h3"
import { agentAuth, authenticated } from "../src/agent.ts"

import type { AgentInvokerOptions, AgentInvokerResolveContext } from "@vite-hub/agent"
import { returnHeaders } from "./session-result.ts"

const serverMocks = vi.hoisted(() => ({
  findUserById: vi.fn(),
  useAuth: vi.fn(),
  getSession: vi.fn(),
}))

vi.mock("../src/internal/server.ts", () => ({
  getAuth: () => ({
    $context: Promise.resolve({ internalAdapter: { findUserById: serverMocks.findUserById } }),
    api: {
      getSession: serverMocks.getSession,
    },
  }),
  useAuth: serverMocks.useAuth,
}))

const defaultInvoker = {
  id: "anonymous:test",
  kind: "anonymous",
}

function createContext(
  overrides: Partial<AgentInvokerResolveContext> = {},
): AgentInvokerResolveContext {
  const store = new Map<string, unknown>()
  const context: AgentInvokerResolveContext["context"] = {
    entries: () => store.entries(),
    get<T = unknown>(id: string): T | undefined {
      return store.get(id) as T | undefined
    },
    has(id: string) {
      return store.has(id)
    },
    set(id: string, value: unknown) {
      store.set(id, value)
    },
    toJSON: () => Object.fromEntries(store),
  }
  return {
    context,
    defaultInvoker,
    input: {},
    profiles: [],
    runtime: "unknown",
    ...overrides,
  } as AgentInvokerResolveContext
}

async function resolve(options: AgentInvokerOptions, context = createContext()) {
  expect(options.resolve).toBeTypeOf("function")
  return options.resolve!(context)
}

describe("authenticated", () => {
  beforeEach(() => {
    serverMocks.getSession.mockReset()
    serverMocks.useAuth.mockReset()
    serverMocks.useAuth.mockReturnValue({
      api: {
        getSession: returnHeaders(serverMocks.getSession),
      },
    })
  })

  it("reads Better Auth sessions authoritatively without refreshing cookies", async () => {
    const request = new Request("https://example.com/api/agent", {
      headers: { cookie: "better-auth.session_token=token_1" },
    })
    serverMocks.getSession.mockResolvedValue({
      session: { id: "session_0" },
      user: { email: "auth@example.com", id: "user_0" },
    })

    const invoker = await resolve(authenticated(), createContext({ request }))

    expect(serverMocks.getSession).toHaveBeenCalledWith({
      headers: request.headers,
      query: {
        disableCookieCache: true,
        disableRefresh: true,
      },
      returnHeaders: true,
    })
    expect(invoker).toMatchObject({
      id: "user_0",
      kind: "authUser",
      label: "auth@example.com",
    })
  })

  it("sends the cookie deletions of an ended session with the response of the Agent route", async () => {
    const request = new Request("https://example.com/api/agent", {
      headers: { cookie: "better-auth.session_token=ended" },
    })
    const headers = new Headers({ "set-cookie": "better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax" })
    // Like Better Auth: the cookies of the read come back only with `returnHeaders`.
    serverMocks.useAuth.mockReturnValue({
      api: {
        getSession: async ({ returnHeaders }: { returnHeaders?: boolean }) => returnHeaders ? { headers, response: null } : null,
      },
    })

    await expect(resolve(authenticated({ required: false }), createContext({ request }))).resolves.toBeUndefined()

    const response = getStandardContext(request).res
    expect(response.headers?.getSetCookie()).toEqual(["better-auth.session_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"])
    expect(response.headers?.get("cache-control")).toBe("no-store")
  })

  it("maps an authenticated Better Auth session to an Agent Invoker by default", async () => {
    const invoker = await resolve(authenticated({
      source: () => ({
        session: { id: "session_1" },
        user: { email: "maxi@example.com", id: "user_1", name: "Maxi" },
      }),
    }))

    expect(invoker).toEqual({
      id: "user_1",
      kind: "authUser",
      label: "maxi@example.com",
      meta: {
        authSessionId: "session_1",
        authUserId: "user_1",
      },
    })
  })

  it("supports common identity overrides without a custom mapper", async () => {
    const invoker = await resolve(authenticated({
      id: ({ user }) => user.email,
      kind: "customer",
      label: ({ user }) => user.name,
      meta: ({ session, user }) => ({
        audience: user.email,
        authSessionId: "custom_session",
        authUserId: "custom_user",
        token: session.token,
      }),
      source: () => ({
        session: { id: "session_2", token: "token_2" },
        user: { email: "support@example.com", id: "user_2", name: "Support" },
      }),
    }))

    expect(invoker).toEqual({
      id: "support@example.com",
      kind: "customer",
      label: "Support",
      meta: {
        audience: "support@example.com",
        authSessionId: "session_2",
        authUserId: "user_2",
        token: "token_2",
      },
    })
  })

  it("allows full Agent Invoker mapping when the app has product-specific identity", async () => {
    const invoker = await resolve(authenticated({
      map: ({ user }) => ({
        id: String(user.organizationId),
        kind: "organization",
        label: String(user.email),
        meta: {
          authUserId: user.id,
        },
      }),
      source: () => ({
        session: { id: "session_3" },
        user: {
          email: "owner@example.com",
          id: "user_3",
          organizationId: "org_1",
        },
      }),
    }))

    expect(invoker).toEqual({
      id: "org_1",
      kind: "organization",
      label: "owner@example.com",
      meta: {
        authUserId: "user_3",
      },
    })
  })

  it("throws an HTTP-shaped auth error when auth is required", async () => {
    await expect(resolve(authenticated({
      source: () => undefined,
    }))).rejects.toMatchObject({
      code: "AUTHENTICATION_REQUIRED",
      message: "[vitehub] Authentication required.",
      name: "ViteHubError",
    })
  })

  it.each([
    new Error("secret session failure"),
    new TypeError("fetch failed"),
  ])("normalizes Better Auth session failures, including %s", async (cause) => {
    const request = new Request("https://example.com/api/agent")
    serverMocks.getSession.mockRejectedValueOnce(cause)

    const error = await resolve(authenticated(), createContext({ request })).catch(error => error)

    expect(error).toBeInstanceOf(ViteHubError)
    expect(error).toMatchObject({
      code: "AUTH_PROVIDER_OPERATION_FAILED",
      details: { operation: "get-session", provider: "better-auth" },
      message: "[vitehub] Authentication provider operation failed.",
      name: "ViteHubError",
    })
    expect(error.cause).toBe(cause)
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: "AUTH_PROVIDER_OPERATION_FAILED",
      details: { operation: "get-session", provider: "better-auth" },
      message: "[vitehub] Authentication provider operation failed.",
      name: "ViteHubError",
    })
    expect(JSON.stringify(error)).not.toContain("secret")
  })

  it("normalizes provider failures with hostile prototypes", async () => {
    const request = new Request("https://example.com/api/agent")
    const cause = new Proxy({}, {
      getPrototypeOf() {
        throw new Error("private prototype trap")
      },
    })
    serverMocks.getSession.mockRejectedValueOnce(cause)

    const error = await resolve(authenticated(), createContext({ request })).catch(error => error)

    expect(error).toBeInstanceOf(ViteHubError)
    expect(error).toMatchObject({ code: "AUTH_PROVIDER_OPERATION_FAILED" })
    expect(error.cause).toBe(cause)
  })

  it("normalizes default label getter failures from Better Auth", async () => {
    const request = new Request("https://example.com/api/agent")
    const cause = new Error("protected email getter failure")
    serverMocks.getSession.mockResolvedValueOnce({
      session: {},
      user: {
        get email() {
          throw cause
        },
        id: "user_1",
      },
    })

    const error = await resolve(authenticated(), createContext({ request })).catch(error => error)

    expect(error).toBeInstanceOf(ViteHubError)
    expect(error).toMatchObject({
      details: { operation: "get-session", provider: "better-auth" },
    })
    expect(error.cause).toBe(cause)
  })

  it("uses the snapshotted provider user id for the default label fallback", async () => {
    const request = new Request("https://example.com/api/agent")
    let reads = 0
    serverMocks.getSession.mockResolvedValueOnce({
      session: {},
      user: {
        get id() {
          reads++
          if (reads > 1) throw new Error("provider user id changed")
          return "user_1"
        },
      },
    })

    await expect(resolve(authenticated(), createContext({ request }))).resolves.toMatchObject({
      id: "user_1",
      label: "user_1",
    })
  })

  it("does not read default label fields when a mapper provides the invoker", async () => {
    const request = new Request("https://example.com/api/agent")
    serverMocks.getSession.mockResolvedValueOnce({
      session: {},
      user: {
        get email() {
          throw new Error("unused email getter")
        },
        id: "user_1",
      },
    })

    await expect(resolve(authenticated({
      map: () => ({ id: "mapped", kind: "custom" }),
    }), createContext({ request }))).resolves.toEqual({ id: "mapped", kind: "custom" })
  })

  it("snapshots the provider response wrapper before leaving the boundary", async () => {
    const request = new Request("https://example.com/api/agent")
    const session = { id: "session_1" }
    const user = { email: "auth@example.com", id: "user_1" }
    let userReads = 0
    serverMocks.getSession.mockResolvedValueOnce({
      session,
      get user() {
        userReads++
        if (userReads > 1) throw new Error("outer user getter reread")
        return user
      },
    })

    await expect(resolve(authenticated(), createContext({ request }))).resolves.toMatchObject({
      id: "user_1",
      label: "auth@example.com",
    })
    expect(userReads).toBe(1)
  })

  it("keeps default identity snapshots local when a provider reuses one response", async () => {
    const request = new Request("https://example.com/api/agent")
    let userReads = 0
    const authSession = {
      session: {},
      get user() {
        userReads++
        return { email: `user-${userReads}@example.com`, id: `user_${userReads}` }
      },
    }
    serverMocks.getSession.mockResolvedValue(authSession)

    const [first, second] = await Promise.all([
      resolve(authenticated(), createContext({ request })),
      resolve(authenticated(), createContext({ request })),
    ])

    expect(first).toMatchObject({ id: "user_1", label: "user-1@example.com" })
    expect(second).toMatchObject({ id: "user_2", label: "user-2@example.com" })
  })

  it("distinguishes invalid Better Auth responses from missing sessions", async () => {
    const request = new Request("https://example.com/api/agent")
    serverMocks.getSession.mockResolvedValueOnce(null)
    await expect(resolve(authenticated({ required: false }), createContext({ request }))).resolves.toBeUndefined()

    serverMocks.getSession.mockResolvedValueOnce({ session: {}, user: {} })
    await expect(resolve(authenticated(), createContext({ request }))).rejects.toMatchObject({
      code: "AUTH_R0012",
      message: "Better Auth returned an invalid session response.",
    })

    serverMocks.useAuth.mockReturnValueOnce({ api: {} })
    await expect(resolve(authenticated(), createContext({ request }))).rejects.toMatchObject({
      code: "AUTH_R0011",
      message: "Better Auth did not expose api.getSession().",
    })
  })

  it("preserves the exact Better Auth session objects for custom mapping", async () => {
    const request = new Request("https://example.com/api/agent")
    const session = { id: "session_identity" }
    const user = { id: "user_identity", organization: { id: "org_identity" } }
    const authSession = { session, user }
    serverMocks.getSession.mockResolvedValue(authSession)

    await resolve(authenticated({
      map: (context) => {
        expect(context.auth).toBe(authSession)
        expect(context.session).toBe(session)
        expect(context.user).toBe(user)
        return { id: user.organization.id, kind: "organization" }
      },
    }), createContext({ request }))
  })

  it("preserves exact abort and custom extension failures", async () => {
    const request = new Request("https://example.com/api/agent")
    const abort = new DOMException("cancelled", "AbortError")
    serverMocks.getSession.mockRejectedValue(abort)
    await expect(resolve(authenticated(), createContext({ request }))).rejects.toBe(abort)

    const providerError = new ViteHubError("AUTH_PROVIDER_OPERATION_FAILED", "Custom provider failure.")
    serverMocks.getSession.mockRejectedValue(providerError)
    await expect(resolve(authenticated(), createContext({ request }))).rejects.toBe(providerError)

    const sourceError = new Error("custom source failed")
    await expect(resolve(authenticated({ source: () => { throw sourceError } }))).rejects.toBe(sourceError)

    const mapError = new Error("custom map failed")
    await expect(resolve(authenticated({
      map: () => { throw mapError },
      source: () => ({ session: {}, user: { id: "user_1" } }),
    }))).rejects.toBe(mapError)

    const valueError = new Error("custom value failed")
    await expect(resolve(authenticated({
      id: () => { throw valueError },
      source: () => ({ session: {}, user: { id: "user_1" } }),
    }))).rejects.toBe(valueError)
  })

  it("preserves normal Agent Invoker resolution when auth is optional", async () => {
    await expect(resolve(authenticated({
      required: false,
      source: () => undefined,
    }))).resolves.toBeUndefined()
  })

  it("preserves normal Agent Invoker resolution for optional non-HTTP invocations", async () => {
    await expect(resolve(authenticated({
      required: false,
    }))).resolves.toBeUndefined()
    expect(serverMocks.getSession).not.toHaveBeenCalled()
  })

  it("runs as the Auth user that server code names when the run has no request, such as a Schedule run", async () => {
    const named = { id: "user_9", kind: "authUser" }
    await expect(resolve(authenticated(), createContext({ defaultInvoker: named, input: { context: { invoker: named } } })))
      .resolves.toEqual({ id: "user_9", kind: "authUser", meta: { authUserId: "user_9" } })
    const withMeta = { id: "user_9", kind: "authUser", label: "Owner", meta: { authUserId: "user_10", team: "core" } }
    await expect(resolve(authenticated(), createContext({ defaultInvoker: withMeta, input: { context: { invoker: withMeta } } })))
      .resolves.toEqual({ ...withMeta, meta: { ...withMeta.meta, authUserId: "user_9" } })
    expect(serverMocks.getSession).not.toHaveBeenCalled()
  })

  it("still refuses a run without a request that names no Auth user", async () => {
    await expect(resolve(authenticated())).rejects.toMatchObject({ code: "AUTHENTICATION_REQUIRED" })
    const chat = { id: "discord:123", kind: "chat" }
    await expect(resolve(authenticated(), createContext({ defaultInvoker: chat, input: { context: { invoker: chat } } })))
      .rejects.toMatchObject({ code: "AUTHENTICATION_REQUIRED" })
  })

  it("reads the session of a request, not an Invoker named in the input", async () => {
    serverMocks.getSession.mockResolvedValueOnce(null)
    const named = { id: "user_9", kind: "authUser" }
    const request = new Request("https://example.com/api/agent")
    await expect(resolve(authenticated(), createContext({ defaultInvoker: named, input: { context: { invoker: named } }, request })))
      .rejects.toMatchObject({ code: "AUTHENTICATION_REQUIRED" })
  })

  it("requires custom mappers to return an Agent Invoker", async () => {
    await expect(resolve(authenticated({
      map: () => undefined as never,
      source: () => ({
        session: { id: "session_4" },
        user: { id: "user_4" },
      }),
    }))).rejects.toThrow("[vitehub] authenticated({ map }) must return an Agent Invoker.")
  })
})

describe("agentAuth", () => {
  beforeEach(() => {
    serverMocks.findUserById.mockReset()
  })

  it("reads the Auth user an Actor stands for by its authUserId", async () => {
    serverMocks.findUserById.mockResolvedValue({ email: "editor@example.com", id: "user_1", role: "editor" })

    await expect(agentAuth.user({ id: "user_1", kind: "authUser", meta: { authUserId: "user_1" } }))
      .resolves.toEqual({ email: "editor@example.com", id: "user_1", role: "editor" })
    expect(serverMocks.findUserById).toHaveBeenCalledWith("user_1")
  })

  it("reads the Auth user of an authUser Invoker by its id when it has no authUserId", async () => {
    serverMocks.findUserById.mockResolvedValue({ id: "user_1", role: "editor" })
    await expect(agentAuth.user({ id: "user_1", kind: "authUser" })).resolves.toEqual({ id: "user_1", role: "editor" })
    expect(serverMocks.findUserById).toHaveBeenCalledWith("user_1")
  })

  it("returns null for Actors without an Auth user and for deleted users", async () => {
    await expect(agentAuth.user(undefined)).resolves.toBeNull()
    await expect(agentAuth.user({ id: "anonymous:1", kind: "anonymous" })).resolves.toBeNull()
    await expect(agentAuth.user({ id: "bot", meta: { authUserId: 42 } })).resolves.toBeNull()
    expect(serverMocks.findUserById).not.toHaveBeenCalled()

    serverMocks.findUserById.mockResolvedValue(null)
    await expect(agentAuth.user({ id: "user_2", meta: { authUserId: "user_2" } })).resolves.toBeNull()
  })

  it("follows authenticated() from the chat request to the Auth user, and gives anonymous and Channel Actors null", async () => {
    serverMocks.useAuth.mockReturnValue({ api: { getSession: returnHeaders(serverMocks.getSession) } })
    serverMocks.findUserById.mockImplementation(async (id: string) => id === "user_1" ? { email: "editor@example.com", id, role: "editor" } : null)

    // A signed-in chat request: the session becomes the Actor, and agentAuth reads its user again from the database.
    serverMocks.getSession.mockResolvedValueOnce({ session: { id: "session_1" }, user: { email: "editor@example.com", id: "user_1" } })
    const chat = new Request("https://example.com/_vitehub/agents/editor/chat", { headers: { cookie: "better-auth.session_token=token_1" } })
    const actor = await resolve(authenticated({ required: false }), createContext({ request: chat }))
    await expect(agentAuth.user(actor)).resolves.toEqual({ email: "editor@example.com", id: "user_1", role: "editor" })

    // An anonymous chat request keeps the default Actor, which stands for no Auth user.
    serverMocks.getSession.mockResolvedValueOnce(null)
    const anonymous = new Request("https://example.com/_vitehub/agents/editor/chat")
    await expect(resolve(authenticated({ required: false }), createContext({ request: anonymous }))).resolves.toBeUndefined()
    await expect(agentAuth.user(defaultInvoker)).resolves.toBeNull()

    // A Channel Actor names the platform user, not an Auth user, until the application maps it.
    serverMocks.findUserById.mockClear()
    await expect(agentAuth.user({ id: "discord:123", kind: "chat", meta: { id: "123", name: "Ana" } })).resolves.toBeNull()
    expect(serverMocks.findUserById).not.toHaveBeenCalled()
    await expect(agentAuth.user({ id: "discord:123", kind: "chat", meta: { authUserId: "user_1", id: "123" } }))
      .resolves.toMatchObject({ id: "user_1" })
  })

  it("reports Auth database failures as provider errors", async () => {
    const cause = new Error("database offline")
    serverMocks.findUserById.mockRejectedValue(cause)

    await expect(agentAuth.user({ id: "user_3", meta: { authUserId: "user_3" } })).rejects.toMatchObject({
      cause,
      code: "AUTH_PROVIDER_OPERATION_FAILED",
      details: { operation: "get-user", provider: "better-auth" },
    })
  })
})
