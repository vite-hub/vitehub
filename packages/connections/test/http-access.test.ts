import { ViteHubError } from "@vite-hub/runtime"
import { evlogBridge, setEvlogBridge } from "@vite-hub/internal/runtime/request-log"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createConnectionsHandler } from "../src/http.ts"
import { checkConnectionsAccess } from "../src/internal/http-access.ts"
import { connectionsRoutes } from "../src/internal/http-routes.ts"
import { ACCESS_TOKEN, createTestRuntime, REFRESH_TOKEN } from "./helpers.ts"
import { callbackRequest, connectRequest, createTestHandler, postAction, TEST_BASE_PATH, TEST_ORIGIN } from "./support/http.ts"
import { MAIL_REDIRECT_URI } from "./support/runtime.ts"

import type { ConnectionsHandler } from "../src/http.ts"
import type { ConnectionsAccess } from "../src/internal/http-access.ts"
import type { ConnectionsRoute } from "../src/internal/http-routes.ts"

const routeRequests: Record<ConnectionsRoute["id"], () => Request> = {
  action: () => postAction({ action: "list" }),
  callback: () => callbackRequest("state", { code: "code" }),
  connect: () => connectRequest(),
}

const tokenResponse = () => ({ body: { access_token: ACCESS_TOKEN, expires_in: 3600, id_token: "account-1", refresh_token: REFRESH_TOKEN, scope: "mail.modify" } })

async function start(handler: ConnectionsHandler): Promise<string> {
  const response = await handler.fetch(connectRequest())
  expect(response.status).toBe(302)
  return new URL(response.headers.get("location")!).searchParams.get("state")!
}

function fromPeer(request: Request, clientAddress: string): Request {
  Object.defineProperty(request, "~standard", { value: { req: request, res: { headers: new Headers() }, runtime: { clientAddress }, vendor: "test" } })
  return request
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("Connections route guard contract", () => {
  it("lists every Connections route", () => {
    expect(connectionsRoutes.map((route) => `${route.method} ${route.id}`).sort()).toEqual([
      "GET callback",
      "GET connect",
      "POST action",
    ])
    for (const route of connectionsRoutes) {
      expect(route.matches(new URL(routeRequests[route.id]().url).pathname, TEST_BASE_PATH)).toBe(true)
    }
  })

  it.each(connectionsRoutes.map((route) => [route.id, route] as const))("runs the %s route only behind the access check", async (_id, route) => {
    const runtime = vi.fn(() => createTestRuntime().runtime)
    const handler = createConnectionsHandler({ actor: () => undefined, runtime })
    const response = await handler.fetch(routeRequests[route.id]())
    expect(response.status).toBe(403)
    expect(runtime).not.toHaveBeenCalled()
  })

  it.each(connectionsRoutes.map((route) => [route.id, route] as const))("rejects a forged access in the %s route body", async (_id, route) => {
    const runtime = vi.fn(() => createTestRuntime().runtime)
    const request = routeRequests[route.id]()
    const check = await checkConnectionsAccess(() => "user:owner", request, runtime)
    if (!check.access) throw new Error("Expected access.")
    expect(Object.isFrozen(check.access)).toBe(true)
    const forged: ConnectionsAccess = { ...check.access }
    await expect(route.handle(forged, TEST_BASE_PATH, vi.fn())).rejects.toMatchObject({ code: "INTERNAL_INVARIANT_FAILED" })
    expect(runtime).not.toHaveBeenCalled()
  })

  it("adds the fix and docs of the code to a rejection", async () => {
    const runtime = vi.fn(() => createTestRuntime().runtime)
    const response = await createConnectionsHandler({ actor: () => undefined, runtime }).fetch(routeRequests.action())
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: {
        code: "CONNECTIONS_FORBIDDEN",
        docs: "https://vitehub.dev/docs/connections/diagnostics/connections_forbidden",
        fix: "Sign in again. A custom actor function must return user:<id> for an allowed manager.",
        message: "The management route found no signed-in manager for this request.",
      },
    })
  })

  it.each(connectionsRoutes.map((route) => [route.id] as const))("returns a Response from the actor unchanged in the %s route", async (id) => {
    const runtime = vi.fn(() => createTestRuntime().runtime)
    const rejection = Response.json({ code: "HOST_SIGN_IN", message: "Sign in at the host." }, { status: 401 })
    const response = await createConnectionsHandler({ actor: () => rejection, runtime }).fetch(routeRequests[id]())
    expect(response).toBe(rejection)
    expect(runtime).not.toHaveBeenCalled()
  })

  it("fails closed when a JavaScript caller omits the access policy", async () => {
    const runtime = vi.fn(() => createTestRuntime().runtime)
    // @ts-expect-error JavaScript callers can omit the required policy.
    const handler = createConnectionsHandler({ runtime })
    for (const request of Object.values(routeRequests)) {
      const response = await handler.fetch(request())
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({ error: { code: "CONNECTIONS_AUTH_REQUIRED" } })
    }
    expect(runtime).not.toHaveBeenCalled()
  })

  it.each(["production", "test", ""])("fails closed for the development policy when NODE_ENV is %j", async (environment) => {
    vi.stubEnv("NODE_ENV", environment)
    const runtime = vi.fn(() => createTestRuntime().runtime)
    const handler = createConnectionsHandler({ actor: "development", runtime })
    for (const request of Object.values(routeRequests)) {
      const response = await handler.fetch(request())
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({
        error: { code: "CONNECTIONS_AUTH_REQUIRED", message: expect.stringContaining("outside local development") },
      })
    }
    expect(runtime).not.toHaveBeenCalled()
  })

  it("allows the development policy on a development server as user:local", async () => {
    vi.stubEnv("NODE_ENV", "development")
    const { handler: development, test } = createTestHandler({ actor: "development" })
    const handler: ConnectionsHandler = { ...development, fetch: request => development.fetch(fromPeer(request, "127.0.0.1")) }
    expect((await handler.fetch(routeRequests.action())).status).toBe(200)
    const state = await start(handler)
    test.provider.tokenResponses.push(tokenResponse())
    expect((await handler.fetch(callbackRequest(state))).status).toBe(200)
    const activity = await test.runtime.activity({ name: "mail" })
    expect(activity.find((entry) => entry.action === "replace")).toMatchObject({ actor: { id: "local", kind: "user" } })
  })

  it.each([
    ["a LAN address", "192.168.1.20", {}],
    ["no reported address", undefined, {}],
    ["a forwarded loopback request", "127.0.0.1", { "x-forwarded-for": "203.0.113.9" }],
  ])("refuses the development policy for %s", async (_name, clientAddress, headers) => {
    vi.stubEnv("NODE_ENV", "development")
    const runtime = vi.fn(() => createTestRuntime().runtime)
    const handler = createConnectionsHandler({ actor: "development", runtime })
    const request = new Request(`${TEST_ORIGIN}${TEST_BASE_PATH}`, {
      body: JSON.stringify({ action: "set-key", key: "replacement", name: "mail" }),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    })
    const response = await handler.fetch(clientAddress ? fromPeer(request, clientAddress) : request)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: "CONNECTIONS_FORBIDDEN" } })
    expect(runtime).not.toHaveBeenCalled()
  })

  it("does not start a flow for a cross-site request", async () => {
    const { handler } = createTestHandler({ actor: () => "user:owner" })
    const response = await handler.fetch(connectRequest("mail", { headers: { "sec-fetch-site": "cross-site" } }))
    expect(response.status).toBe(403)
    expect(response.headers.get("set-cookie")).toBeNull()
  })
})

describe("Connections OAuth state binding", () => {
  it("rejects a reused state", async () => {
    const { handler, test } = createTestHandler({ actor: () => "user:owner" })
    const state = await start(handler)
    test.provider.tokenResponses.push(tokenResponse())
    expect((await handler.fetch(callbackRequest(state))).status).toBe(200)
    const exchanges = test.provider.calls.length

    test.provider.tokenResponses.push(tokenResponse())
    const reused = await handler.fetch(callbackRequest(state))
    expect(reused.status).toBe(400)
    expect(await reused.text()).toContain("CONNECTIONS_AUTHORIZATION_EXPIRED")
    expect(test.provider.calls).toHaveLength(exchanges)
  })

  it("rejects a state that another manager started, and consumes it", async () => {
    const { handler: owner, test } = createTestHandler({ actor: () => "user:owner" })
    const { handler: other } = createTestHandler({ actor: () => "user:other", test })
    const state = await start(owner)
    test.provider.tokenResponses.push(tokenResponse())

    const foreign = await other.fetch(callbackRequest(state))
    expect(foreign.status).toBe(403)
    expect(await foreign.text()).toContain("Another user started this authorization request")
    expect(test.provider.calls).toHaveLength(0)
    expect(await test.runtime.inspect("mail")).toMatchObject({ status: "disconnected" })

    expect((await owner.fetch(callbackRequest(state))).status).toBe(400)
  })

  it("rejects a foreign state in the JSON complete action", async () => {
    const { handler: owner, test } = createTestHandler({ actor: () => "user:owner" })
    const { handler: other } = createTestHandler({ actor: () => "user:other", test })
    const state = await start(owner)
    const response = await other.fetch(postAction({ action: "complete", code: "code-1", state }))
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: "CONNECTIONS_FORBIDDEN" } })
    expect(test.provider.calls).toHaveLength(0)
  })

  it("rejects a callback without the state cookie of the starting browser", async () => {
    const { handler, test } = createTestHandler({ actor: () => "user:owner" })
    const state = await start(handler)
    const response = await handler.fetch(callbackRequest(state, { cookie: "vitehub_connection_state=other" }))
    expect(response.status).toBe(400)
    expect(test.provider.calls).toHaveLength(0)
  })

  it("binds runtime completion to the actor that started the flow", async () => {
    const test = createTestRuntime()
    const { state } = await test.runtime.authorize({ actor: "user:owner", name: "mail", redirectUri: MAIL_REDIRECT_URI })
    await expect(test.runtime.complete({ actor: "user:other", code: "code-1", state })).rejects.toMatchObject({ code: "CONNECTIONS_FORBIDDEN" })
    await expect(test.runtime.complete({ actor: "user:owner", code: "code-1", state })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
  })
})

describe("Connections route failures", () => {
  it("shows a ViteHub error from the app, such as a missing Env value, on the action and connect routes", async () => {
    const test = createTestRuntime()
    const missing = new ViteHubError("ENV_REQUIRED_MISSING", "[vitehub] Required Env value google.clientId is missing. Set GOOGLE_CLIENT_ID.")
    const runtime = { ...test.runtime, authorize: vi.fn(() => Promise.reject(missing)), list: vi.fn(() => Promise.reject(missing)) }
    const { handler } = createTestHandler({ actor: () => "user:owner", runtime: () => runtime })
    const action = await handler.fetch(routeRequests.action())
    expect(action.status).toBe(500)
    expect(await action.json()).toEqual({ error: { code: "ENV_REQUIRED_MISSING", message: missing.message } })
    const connect = await (await handler.fetch(routeRequests.connect())).text()
    expect(connect).toContain("ENV_REQUIRED_MISSING")
    expect(connect).toContain("Set GOOGLE_CLIENT_ID.")
  })

  it.each(["console", "evlog"])("logs an authorization write failure safely with %s", async (sink) => {
    const { handler, test } = createTestHandler({ actor: () => "user:owner" })
    const put = vi.spyOn(test.store.authorizations, "put").mockImplementation(async ({ verifier }) => {
      throw Object.assign(new Error(`Write failed: ${verifier}`, { cause: new Error(verifier) }), { code: verifier, params: [verifier] })
    })
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const log = { error: vi.fn(), set: vi.fn(), warn: vi.fn() }
    const bridge = evlogBridge()
    setEvlogBridge(sink === "evlog" ? { createLogger: vi.fn() } : undefined)
    onTestFinished(() => {
      setEvlogBridge(bridge)
      consoleError.mockRestore()
    })
    const request = Object.assign(postAction({ action: "authorize", name: "mail", redirectUri: `${TEST_ORIGIN}/callback` }), { context: { log } })
    const response = await handler.fetch(request)
    expect(put).toHaveBeenCalledOnce()
    const verifier = put.mock.calls[0]![0].verifier
    const text = await response.text()
    expect(response.status).toBe(500)
    expect(text).not.toContain(verifier)
    expect(JSON.parse(text)).toMatchObject({ error: { code: "CONNECTIONS_REQUEST_FAILED", message: "The Connections request failed." } })
    const fields = { route: "action", action: "authorize", stage: "handler" }
    if (sink === "evlog") {
      expect(log.warn.mock.calls).toEqual([["The Connections request failed.", { connections: fields }]])
      expect(consoleError).not.toHaveBeenCalled()
    }
    else {
      expect(consoleError.mock.calls).toEqual([["[vitehub] The Connections request failed.", fields]])
      expect(log.warn).not.toHaveBeenCalled()
    }
  })
})
