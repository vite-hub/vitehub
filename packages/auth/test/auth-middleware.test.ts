import { defineValidatedHandler, H3 } from "h3"
import * as v from "valibot"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { authMiddleware, requireAuth } from "../src/server.ts"
import { returnHeaders } from "./session-result.ts"

const providerMocks = vi.hoisted(() => ({
  betterAuth: vi.fn(),
  getSession: vi.fn(),
}))

vi.mock("better-auth", () => ({
  betterAuth: providerMocks.betterAuth,
}))

vi.mock("#vitehub/auth/definition", async () => {
  const { defineAuth } = await import("../src/index.ts")
  return { default: defineAuth({ appName: "ViteHub" }) }
})

const signedIn = { session: { id: "session-1" }, user: { id: "user-1", role: "member" } }
const query = v.object({ view: v.picklist(["open", "archived"]) })

function inboxApp(middleware: ReturnType<typeof authMiddleware>[]) {
  const listInbox = vi.fn()
  const app = new H3().get("/inbox", defineValidatedHandler({
    middleware,
    validate: { query },
    handler: async (event) => {
      const { user } = await requireAuth(event)
      listInbox(user.id)
      return { user: user.id, view: event.url.searchParams.get("view") }
    },
  }))
  return { app, listInbox }
}

describe("authMiddleware", () => {
  beforeEach(() => {
    providerMocks.betterAuth.mockReset()
    providerMocks.getSession.mockReset()
    providerMocks.betterAuth.mockReturnValue({ api: { getSession: returnHeaders(providerMocks.getSession) } })
  })

  it("answers 401 to a guest before H3 validates the query", async () => {
    const { app, listInbox } = inboxApp([authMiddleware()])
    providerMocks.getSession.mockResolvedValue(null)

    const response = await app.fetch(new Request("https://example.com/inbox?view=admin-escalations"))

    expect(response.status).toBe(401)
    const body = await response.text()
    expect(JSON.parse(body)).toMatchObject({ data: { code: "SIGNED_OUT" }, status: 401 })
    expect(body).not.toContain("archived")
    expect(listInbox).not.toHaveBeenCalled()
  })

  it("is needed because a guard in the handler runs after H3 validates the query", async () => {
    const { app } = inboxApp([])
    providerMocks.getSession.mockResolvedValue(null)

    const response = await app.fetch(new Request("https://example.com/inbox?view=admin-escalations"))

    expect(response.status).toBe(400)
    expect(providerMocks.getSession).not.toHaveBeenCalled()
  })

  it("lets a signed-in user reach the handler, with one session read", async () => {
    const { app, listInbox } = inboxApp([authMiddleware()])
    providerMocks.getSession.mockResolvedValue(signedIn)

    const response = await app.fetch(new Request("https://example.com/inbox?view=open", { headers: { cookie: "session=1" } }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ user: "user-1", view: "open" })
    expect(listInbox).toHaveBeenCalledWith("user-1")
    expect(providerMocks.getSession).toHaveBeenCalledTimes(1)
  })

  it("keeps the 400 of an invalid query for a signed-in user", async () => {
    const { app, listInbox } = inboxApp([authMiddleware()])
    providerMocks.getSession.mockResolvedValue(signedIn)

    const response = await app.fetch(new Request("https://example.com/inbox?view=nowhere", { headers: { cookie: "session=1" } }))

    expect(response.status).toBe(400)
    expect(listInbox).not.toHaveBeenCalled()
  })

  it("answers 403 before validation when authorize refuses", async () => {
    const authorize = vi.fn()
    const { app, listInbox } = inboxApp([authMiddleware(({ user }) => {
      authorize(user.id)
      return user.role === "admin"
    })])
    providerMocks.getSession.mockResolvedValue(signedIn)

    const response = await app.fetch(new Request("https://example.com/inbox?view=nowhere", { headers: { cookie: "session=1" } }))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ data: { code: "FORBIDDEN" } })
    expect(authorize).toHaveBeenCalledExactlyOnceWith("user-1")
    expect(listInbox).not.toHaveBeenCalled()
  })

  it("rejects an authorize value that is not true or a function", () => {
    // @ts-expect-error A string is not an authorize rule.
    expect(() => authMiddleware("admin")).toThrow(expect.objectContaining({ code: "AUTH_R0014" }))
  })
})
