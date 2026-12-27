import { apiKey } from "@better-auth/api-key"
import { memoryAdapter } from "better-auth/adapters/memory"
import { APIError, createAuthMiddleware } from "better-auth/api"
import { HTTPError } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { AuthAccessPolicy } from "../src/index.ts"
import { createAuthForRequest, getAuthForDefinition, handleAuthRequest, requireAuth, requireCaller, resetAuth, withAuth } from "../src/internal/server.ts"
import { defineFixedAuth } from "./fixed-auth.ts"
import { cookieHeader, memoryTables, serveH3, signUpRequest } from "./support/http.ts"

const origin = "http://localhost:3000"

afterEach(() => {
  resetAuth()
  vi.unstubAllEnvs()
})

function createApiKeyAuth(extra: { access?: { policy: AuthAccessPolicy } } = {}) {
  return defineFixedAuth({
    ...extra,
    databaseHooks: { user: { create: { before: async user => ({ data: { ...user, emailVerified: true } }) } } },
    database: memoryAdapter(memoryTables({ extra: { apikey: [] } })),
    emailAndPassword: { enabled: true },
    plugins: [apiKey({ enableSessionForAPIKeys: true })],
    session: { additionalFields: { region: { type: "string", required: true, defaultValue: "local" } } },
    secret: "vitehub-api-key-refusal-test-secret-8c2f4a1e9d",
  })
}

function apiRequest(key: string): Request {
  return new Request(`${origin}/api/jobs`, { headers: { "x-api-key": key } })
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(() => undefined, (error: unknown) => error)
}

describe("requireAuth() with the API Key plugin", () => {
  it("keeps the 401 of an unknown API key", async () => {
    const error = await rejection(requireAuth(apiRequest("x".repeat(64)), createApiKeyAuth()))

    expect(error).toBeInstanceOf(HTTPError)
    expect(error).toMatchObject({ data: { code: "INVALID_API_KEY" }, status: 401 })
  })

  it("keeps the 403 of an API key that is too short", async () => {
    const error = await rejection(requireAuth(apiRequest("short"), createApiKeyAuth()))

    expect(error).toBeInstanceOf(HTTPError)
    expect(error).toMatchObject({ data: { code: "INVALID_API_KEY" }, status: 403 })
  })

  it("answers a plain Fetch guard with the 403 of an API key that is too short", async () => {
    const response = await withAuth(() => new Response("ok"), createApiKeyAuth())(apiRequest("short"))

    expect(response).toBeInstanceOf(Response)
    expect((response as Response).status).toBe(403)
    await expect((response as Response).json()).resolves.toMatchObject({ data: { code: "INVALID_API_KEY" }, status: 403 })
  })

  it("sends the headers that a Better Auth hook gives its refusal", async () => {
    const definition = defineFixedAuth({
      database: memoryAdapter(memoryTables()),
      hooks: {
        before: createAuthMiddleware(async (ctx) => {
          if (ctx.path !== "/get-session") return
          throw new APIError("UNAUTHORIZED", { code: "TOKEN_REVOKED", message: "Token revoked." }, {
            "set-cookie": "legacy_token=; Max-Age=0; Path=/",
            "www-authenticate": "Bearer error=\"invalid_token\"",
          })
        }),
      },
      secret: "vitehub-api-key-refusal-test-secret-8c2f4a1e9d",
    })
    const fetchEvent = serveH3(async (event) => {
      const { user } = await requireAuth(event, definition)
      return { id: user.id }
    }, origin)

    const response = await fetchEvent("/api/jobs", { headers: { accept: "application/json" } })

    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe("Bearer error=\"invalid_token\"")
    expect(response.headers.getSetCookie()).toContain("legacy_token=; Max-Age=0; Path=/")
    await expect(response.json()).resolves.toMatchObject({ data: { code: "TOKEN_REVOKED" } })
  })

  it("accepts a valid API key without the additional fields of a stored session", async () => {
    const definition = createApiKeyAuth()
    const signUp = await handleAuthRequest(definition, signUpRequest(origin))
    const { user } = await signUp.json() as { user: { id: string } }
    const auth = getAuthForDefinition(definition) as unknown as { api: { createApiKey: (input: { body: { userId: string } }) => Promise<{ key: string }> } }
    const { key } = await auth.api.createApiKey({ body: { userId: user.id } })

    const cookie = cookieHeader(signUp)
    await expect(requireAuth(new Request(`${origin}/api/jobs`, { headers: { cookie } }), definition))
      .resolves.toMatchObject({ session: { region: "local", userId: user.id } })
    const authorization = await requireAuth(apiRequest(key), definition)
    expect(authorization.user.id).toBe(user.id)
    expect(authorization.session).not.toHaveProperty("region")
  })
})

describe("API keys and the access policy", () => {
  async function signUpWithKey(definition: ReturnType<typeof createApiKeyAuth>, email: string) {
    const signUp = await handleAuthRequest(definition, signUpRequest(origin, { email, name: email }))
    const { user } = await signUp.json() as { user: { id: string } }
    const auth = getAuthForDefinition(definition) as unknown as { api: { createApiKey: (input: { body: { userId: string } }) => Promise<{ key: string }> } }
    return (await auth.api.createApiKey({ body: { userId: user.id } })).key
  }

  async function expectRefused(key: string, definition: ReturnType<typeof createApiKeyAuth>) {
    expect(await rejection(requireAuth(apiRequest(key), definition))).toMatchObject({ status: 401 })
    const response = await withAuth(() => new Response("ok"), definition)(apiRequest(key))
    expect((response as Response).status).toBe(401)
    expect(await rejection(requireCaller(apiRequest(key), definition))).toMatchObject({ status: 401 })
    expect(await createAuthForRequest(definition, apiRequest(key)).api.getSession({ headers: apiRequest(key).headers })).toBeNull()
  }

  async function expectAllowed(key: string, definition: ReturnType<typeof createApiKeyAuth>, email: string) {
    await expect(requireAuth(apiRequest(key), definition)).resolves.toMatchObject({ user: { email } })
    const response = await withAuth(() => new Response("ok"), definition)(apiRequest(key))
    expect((response as Response).status).toBe(200)
    await expect(requireCaller(apiRequest(key), definition)).resolves.toBeDefined()
  }

  it("refuses the key of a person removed from VITEHUB_MEMBERS", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "ada@example.com,grace@example.com")
    const definition = createApiKeyAuth({ access: { policy: { allow: () => true, recheck: "0s" } } })
    const ada = await signUpWithKey(definition, "ada@example.com")
    const grace = await signUpWithKey(definition, "grace@example.com")
    await expectAllowed(ada, definition, "ada@example.com")

    vi.stubEnv("VITEHUB_MEMBERS", "grace@example.com")
    await expectRefused(ada, definition)
    await expectAllowed(grace, definition, "grace@example.com")
  })

  it("refuses the key of a person that access.policy refuses", async () => {
    let refused = ""
    const definition = createApiKeyAuth({ access: { policy: { allow: ({ user }) => user.email !== refused, recheck: "0s" } } })
    const ada = await signUpWithKey(definition, "ada@example.com")
    const grace = await signUpWithKey(definition, "grace@example.com")
    await expectAllowed(ada, definition, "ada@example.com")

    refused = "ada@example.com"
    await expectRefused(ada, definition)
    await expectAllowed(grace, definition, "grace@example.com")

    refused = ""
    await expectAllowed(ada, definition, "ada@example.com")
  })
})
