import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { DatabaseSync } from "node:sqlite"

import { oauthProvider } from "@better-auth/oauth-provider"
import { admin, bearer, jwt } from "better-auth/plugins"
import { createRequestLogger, initLogger } from "evlog"
import { CompactSign, decodeJwt } from "jose"
import { HTTPError } from "nitro/h3"
import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/index.ts"
import { deleteUnusedMcpClients, mcpOAuth, mcpTokenInvalidReasons, serveMcpOAuthDiscovery, verifyMcpRequest } from "../src/mcp.ts"
import { checkCaller, createAuthForRequest, requireAuthAccessRoutes, requireCaller } from "../src/internal/server.ts"

import type { BetterAuthPlugin } from "better-auth"

import type { AuthAccessConfiguration, AuthAccessPolicy } from "../src/index.ts"
import type { McpOAuthAuth, McpOAuthOptions, McpTokenInvalidReason } from "../src/mcp.ts"
import { openSignUps } from "./open-sign-ups.ts"
import { authRequest, cookieHeader, managedSqlite } from "./support/http.ts"

const app = "https://app.example.com"
const resource = `${app}/mcp`
const redirect = "http://127.0.0.1:53682/callback"

afterEach(() => {
  vi.useRealTimers()
})

function createDpopHeader(htu = `${app}/api/auth/oauth2/token`): string {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const header = Buffer.from(JSON.stringify({ alg: "ES256", jwk: publicKey.export({ format: "jwk" }), typ: "dpop+jwt" })).toString("base64url")
  const payload = Buffer.from(JSON.stringify({ htm: "POST", htu, iat: Math.floor(Date.now() / 1000), jti: randomBytes(16).toString("base64url") })).toString("base64url")
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), { dsaEncoding: "ieee-p1363", key: privateKey }).toString("base64url")
  return `${header}.${payload}.${signature}`
}

async function setup(options: Partial<McpOAuthOptions> = {}, rateLimit = false, policy?: AuthAccessPolicy, trustedProxyHeaders = false, plugins: BetterAuthPlugin[] = mcpOAuth({ loginPage: "/oauth", resource, ...options, provider: { resourceSeedScope: "adapter", ...options.provider } }), routes?: AuthAccessConfiguration["routes"]) {
  const database = managedSqlite()
  const definition = defineAuth(() => ({
    advanced: { trustedProxyHeaders },
    baseURL: app,
    database,
    emailAndPassword: { enabled: true },
    plugins,
    ...(rateLimit ? { rateLimit: { enabled: true } } : {}),
    ...(policy || routes ? { access: { policy, routes } } : {}),
    secret: "test-secret-at-least-32-bytes-long",
    user: { additionalFields: {
      internalNote: { type: "string", defaultValue: "private", input: false, returned: false },
      nickname: { type: "string", defaultValue: "public", input: false },
    } },
  }))
  const instance = createAuthForRequest(definition, new Request(resource))
  const auth = instance as unknown as McpOAuthAuth
  await (await instance.$context).runMigrations()
  await openSignUps(instance)
  const call = (path: string, init: RequestInit = {}) => instance.handler(new Request(`${app}/api/auth${path}`, init))
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => instance.handler(authRequest(app, path, body, headers))
  return { auth, call, database, definition, post }
}

type Setup = Awaited<ReturnType<typeof setup>>

const Url = v.object({ url: v.string() })

async function signInAgent({ call, post }: Pick<Setup, "call" | "post">, email = "ada@example.com", tokenHeaders: Record<string, string> = {}, scope = "openid profile email offline_access", audience = resource, sharedClientId?: string) {
  const signedUp = await post("/sign-up/email", { email, name: "Ada", password: "test-password-123" })
  if (!sharedClientId) expect(signedUp.status).toBe(200)
  const registration = sharedClientId ? undefined : await post("/oauth2/register", { client_name: "Claude Code", redirect_uris: [redirect], token_endpoint_auth_method: "none" })
  if (registration) expect(registration.status, await registration.clone().text()).toBe(201)
  const client_id = registration ? v.parse(v.object({ client_id: v.string() }), await registration.json()).client_id : sharedClientId ?? ""
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const query = new URLSearchParams({ client_id, code_challenge: challenge, code_challenge_method: "S256", redirect_uri: redirect, resource: audience, response_type: "code", scope, state: "s" })
  const login = new URL((await call(`/oauth2/authorize?${query}`)).headers.get("location") ?? "", app)
  expect(login.pathname).toBe("/oauth")
  const signedIn = await post("/sign-in/email", { email, oauth_query: login.search.slice(1), password: "test-password-123" })
  expect(signedIn.status, await signedIn.clone().text()).toBe(200)
  const consent = new URL(v.parse(Url, await signedIn.json()).url, app)
  const cookie = cookieHeader(signedIn)
  const answer = await post("/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) }, { cookie })
  expect(answer.status, await answer.clone().text()).toBe(200)
  const code = new URL(v.parse(Url, await answer.json()).url).searchParams.get("code") ?? ""
  const token = await call("/oauth2/token", {
    body: new URLSearchParams({ client_id, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect, resource: audience }),
    headers: { "content-type": "application/x-www-form-urlencoded", ...tokenHeaders },
    method: "POST",
  })
  expect(token.status, await token.clone().text()).toBe(200)
  const tokens = v.parse(v.object({ access_token: v.string(), refresh_token: v.optional(v.string()) }), await token.json())
  return { accessToken: tokens.access_token, clientId: client_id, cookie, refreshToken: tokens.refresh_token }
}

const mcpRequest = (token?: string, url = resource) => new Request(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, method: "POST" })

describe("mcpOAuth", () => {
  it("signs a native MCP client in and verifies its JWT access token", async () => {
    const auth = await setup()
    const { accessToken, clientId } = await signInAgent(auth)
    const [error, caller] = await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth })
    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ clientId, clientName: "Claude Code", user: { email: "ada@example.com" } })
    expect(caller?.scopes).toEqual(expect.arrayContaining(["openid", "offline_access"]))
    const [row] = auth.database.prepare("select applicationType from oauthClient where clientId = ?").all(clientId) as Array<{ applicationType: string }>
    expect(row?.applicationType).toBe("native")
  })

  it("refuses the token of a person that `access.policy` no longer allows", async () => {
    let member = true
    const auth = await setup({}, false, { allow: () => member, recheck: "0s" })
    const { accessToken } = await signInAgent(auth)
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]).toBeUndefined()

    member = false
    const [error] = await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth })

    expect(error).toMatchObject({ code: "AUTH_MCP_TOKEN_INVALID" })
    expect(error?.message).toContain("access.policy")
  })

  it("verifies a request that has only a URL and headers, such as H3's event.req", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const request = mcpRequest(accessToken)
    const [error, caller] = await verifyMcpRequest({ headers: request.headers, url: request.url }, { auth: auth.auth })
    expect(error).toBeUndefined()
    expect(caller?.user).toMatchObject({ email: "ada@example.com" })
  })

  it.each([true, false])("verifies an HTTP request behind a proxy by its forwarded origin only with trustedProxyHeaders=%s", async (trusted) => {
    const auth = await setup({}, false, undefined, trusted)
    const { accessToken } = await signInAgent(auth)
    const request = new Request("http://internal.example.com/mcp", { headers: {
      authorization: `Bearer ${accessToken}`,
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
    }, method: "POST" })
    const [error, caller] = await verifyMcpRequest(request, { auth: auth.auth })
    expect(error?.code).toBe(trusted ? undefined : "AUTH_MCP_TOKEN_INVALID")
    expect(caller?.user.email).toBe(trusted ? "ada@example.com" : undefined)
  })

  it("rejects a missing, tampered, or foreign-resource token, and a deleted user's", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    expect((await verifyMcpRequest(mcpRequest(), { auth: auth.auth }))[0]?.code).toBe("AUTH_MCP_TOKEN_MISSING")
    const tampered = `${accessToken.slice(0, -4)}AAAA`
    expect((await verifyMcpRequest(mcpRequest(tampered), { auth: auth.auth }))[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
    const [other] = await verifyMcpRequest(mcpRequest(accessToken, `${app}/api/drops`), { auth: auth.auth })
    expect(other?.code).toBe("AUTH_MCP_TOKEN_INVALID")
    expect((await verifyMcpRequest(mcpRequest(accessToken, `${app}/api/drops`), { auth: auth.auth, resource: `${app}/other` }))[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
    expect((await verifyMcpRequest(mcpRequest(accessToken, `${app}/api/drops`), { auth: auth.auth, resource }))[0]).toBeUndefined()
    expect((await verifyMcpRequest(mcpRequest(accessToken, `${app}/api/drops`), { auth: auth.auth, resource: [`${app}/other`, resource] }))[0]).toBeUndefined()
    auth.database.prepare("delete from session").run()
    auth.database.prepare("delete from account").run()
    auth.database.prepare("delete from user").run()
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
  })

  it("bounds open client registration", async () => {
    const { post } = await setup()
    const problem = async (response: Response) => [response.status, v.parse(v.object({ error: v.string() }), await response.json()).error]
    expect(await problem(await post("/oauth2/register", { redirect_uris: Array.from({ length: 6 }, (_, index) => `http://127.0.0.1:${5000 + index}/cb`) }))).toEqual([400, "invalid_client_metadata"])
    expect(await problem(await post("/oauth2/register", { client_name: "x".repeat(161), redirect_uris: [redirect] }))).toEqual([400, "invalid_client_metadata"])
    expect(await problem(await post("/oauth2/register", { contacts: Array.from({ length: 11 }, () => "a@example.com"), redirect_uris: [redirect] }))).toEqual([400, "invalid_client_metadata"])
    expect(await problem(await post("/oauth2/register", { client_name: "big", logo_uri: "x".repeat(20_000), redirect_uris: [redirect] }))).toEqual([413, "invalid_client_metadata"])
    expect((await post("/oauth2/register", { client_name: "Cursor", redirect_uris: ["cursor://anysphere.cursor-mcp/oauth/callback"] })).status).toBe(201)
  })

  it("rejects DPoP registration while allowing bearer clients", async () => {
    const { post } = await setup()
    const registration = await post("/oauth2/register", { dpop_bound_access_tokens: true, redirect_uris: [redirect] })
    expect(registration.status).toBe(400)
    expect(await registration.json()).toMatchObject({ error: "invalid_client_metadata" })
    expect((await post("/oauth2/register", { dpop_bound_access_tokens: false, redirect_uris: [redirect] })).status).toBe(201)
  })

  it("rejects a DPoP-bound access token presented as a bearer token", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth, "ada@example.com", { DPoP: createDpopHeader() })
    const claims: unknown = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString())
    expect(claims).toMatchObject({ cnf: { jkt: expect.any(String) } })
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
  })

  it.each(["signed out", "expired session", "disabled client", "deleted client"])("rejects a token after %s", async (reason) => {
    const auth = await setup()
    const { accessToken, clientId, cookie } = await signInAgent(auth, "ada@example.com", {}, "openid profile email")
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    if (reason === "signed out") {
      expect((await auth.post("/sign-out", {}, { cookie })).status).toBe(200)
    }
    else if (reason === "expired session") {
      auth.database.prepare("update session set expiresAt = ?").run(new Date(Date.now() - 60_000).toISOString())
    }
    else if (reason === "disabled client") {
      auth.database.prepare("update oauthClient set disabled = 1 where clientId = ?").run(clientId)
    }
    else {
      for (const table of ["oauthConsent", "oauthAccessToken", "oauthRefreshToken", "oauthClientResource", "oauthClient"]) {
        auth.database.prepare(`delete from ${table} where clientId = ?`).run(clientId)
      }
    }
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
  })

  it.each(["signed out", "expired session"])("keeps an offline_access grant after %s, refreshed tokens included, without the ended session", async (reason) => {
    const auth = await setup()
    const { accessToken, clientId, cookie, refreshToken } = await signInAgent(auth)
    if (reason === "signed out") expect((await auth.post("/sign-out", {}, { cookie })).status).toBe(200)
    else auth.database.prepare("update session set expiresAt = ?").run(new Date(Date.now() - 60_000).toISOString())
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    const refreshed = await auth.call("/oauth2/token", {
      body: new URLSearchParams({ client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken ?? "" }),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      method: "POST",
    })
    expect(refreshed.status, await refreshed.clone().text()).toBe(200)
    const { access_token } = v.parse(v.object({ access_token: v.string() }), await refreshed.json())
    const { sid } = v.parse(v.object({ sid: v.nullish(v.string()) }), JSON.parse(Buffer.from(access_token.split(".")[1] ?? "", "base64url").toString()))
    expect(sid).toBeUndefined()
    const [error, caller] = await verifyMcpRequest(mcpRequest(access_token), { auth: auth.auth })
    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ clientId, user: { email: "ada@example.com" } })
  })

  it("keeps the registration rate limit of Better Auth when its limiter is on", async () => {
    const { post } = await setup({}, true)
    const statuses: number[] = []
    for (let attempt = 0; attempt < 6; attempt++) statuses.push((await post("/oauth2/register", { redirect_uris: [redirect] }, { "x-forwarded-for": "203.0.113.7" })).status)
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429])
  })

  it("defaults resourceSeedScope to process and cachedResources to all configured resources", () => {
    const [, singleProvider] = mcpOAuth({ loginPage: "/oauth", resource })
    expect(singleProvider.options.resourceSeedScope).toBe("process")
    expect(singleProvider.options.cachedResources).toEqual(new Set([resource]))

    const resources = [resource, `${app}/api/notes`]
    const [, multiProvider] = mcpOAuth({ loginPage: "/oauth", resource: resources })
    expect(multiProvider.options.resourceSeedScope).toBe("process")
    expect(multiProvider.options.cachedResources).toEqual(new Set(resources))
  })

  it("lets provider options override resourceSeedScope and cachedResources", () => {
    const customCache = new Set([`${app}/custom`])
    const [, overridden] = mcpOAuth({
      loginPage: "/oauth",
      provider: { cachedResources: customCache, resourceSeedScope: "adapter" },
      resource,
    })
    expect(overridden.options.resourceSeedScope).toBe("adapter")
    expect(overridden.options.cachedResources).toBe(customCache)

    const [, disabled] = mcpOAuth({
      loginPage: "/oauth",
      provider: { cachedResources: undefined },
      resource,
    })
    expect(disabled.options.resourceSeedScope).toBe("process")
    expect(disabled.options.cachedResources).toBeUndefined()
  })

  it("avoids oauthResource database reads on repeated token checks and per-request auth builds", async () => {
    const countReads = async (origin: string, provider?: McpOAuthOptions["provider"]) => {
      const database = managedSqlite()
      const resourcePath = `${origin}/mcp`
      const extraResource = `${origin}/api/notes`
      const definition = defineAuth(({ requestOrigin }) => ({
        baseURL: requestOrigin,
        database,
        emailAndPassword: { enabled: true },
        plugins: mcpOAuth({ loginPage: "/oauth", provider, resource: [`${requestOrigin}/mcp`, `${requestOrigin}/api/notes`] }),
        secret: "test-secret-at-least-32-bytes-long",
      }))
      const bootstrap = createAuthForRequest(definition, new Request(resourcePath))
      await (await bootstrap.$context).runMigrations()
      const call = (path: string, init: RequestInit = {}) => createAuthForRequest(definition, new Request(resourcePath)).handler(new Request(`${origin}/api/auth${path}`, init))
      const post = (path: string, body: unknown, headers: Record<string, string> = {}) => call(path, { body: JSON.stringify(body), headers: { "content-type": "application/json", origin, ...headers }, method: "POST" })
      const { accessToken, clientId, refreshToken } = await signInAgent({ call, post }, "ada@example.com", {}, "openid profile email offline_access", resourcePath)

      let resourceReads = 0
      const prepareSpy = vi.spyOn(database, "prepare").mockImplementation(((...args: Parameters<DatabaseSync["prepare"]>) => {
        if (/from\s+"?oauthResource"?/i.test(args[0])) resourceReads++
        return DatabaseSync.prototype.prepare.apply(database, args)
      }) as DatabaseSync["prepare"])

      try {
        const firstCheck = await checkCaller(new Request(resourcePath, { headers: { authorization: `Bearer ${accessToken}` }, method: "POST" }), definition)
        expect(firstCheck[0]).toBeUndefined()
        const secondCheck = await checkCaller(new Request(extraResource, { headers: { authorization: `Bearer ${accessToken}` }, method: "POST" }), definition)
        expect(secondCheck[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
        const refreshed = await call("/oauth2/token", {
          body: new URLSearchParams({ client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken ?? "", resource: resourcePath }),
          headers: { "content-type": "application/x-www-form-urlencoded" },
          method: "POST",
        })
        expect(refreshed.status, await refreshed.clone().text()).toBe(200)
        return resourceReads
      }
      finally {
        prepareSpy.mockRestore()
      }
    }

    expect(await countReads("https://cached-resources.example.com")).toBe(0)
    expect(await countReads("https://uncached-resources.example.com", { cachedResources: undefined, resourceSeedScope: "adapter" })).toBeGreaterThan(0)
  })
})

describe("AUTH_MCP_TOKEN_INVALID reasons", () => {
  const refusal = async (auth: Setup, token: string, options: { auth?: McpOAuthAuth, resource?: string, url?: string } = {}) => {
    const [error] = await verifyMcpRequest(mcpRequest(token, options.url), { auth: options.auth ?? auth.auth, ...(options.resource ? { resource: options.resource } : {}) })
    expect(error?.code).toBe("AUTH_MCP_TOKEN_INVALID")
    return error?.data
  }

  it("names an expired token", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60 * 1000, toFake: ["Date"] })
    expect(await refusal(auth, accessToken)).toEqual({ clientId: undefined, reason: "expired" })
  })

  it("names a malformed or tampered token", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    expect(await refusal(auth, `${accessToken.slice(0, -4)}AAAA`)).toEqual({ clientId: undefined, reason: "malformed" })
    expect(await refusal(auth, "not-a-jwt")).toEqual({ clientId: undefined, reason: "malformed" })
  })

  it("names a token for another resource and a path that is no resource", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    expect(await refusal(auth, accessToken, { url: `${app}/api/drops` })).toEqual({ clientId: undefined, reason: "wrong_resource" })
    expect(await refusal(auth, accessToken, { resource: `${app}/other` })).toEqual({ clientId: undefined, reason: "wrong_resource" })
  })

  it("names an Auth without signing keys", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const keyless: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks: async () => ({ keys: [] }) } }
    expect(await refusal(auth, accessToken, { auth: keyless })).toEqual({ clientId: undefined, reason: "no_keys" })
  })

  it("names a sender-constrained token with its client", async () => {
    const auth = await setup()
    const { accessToken, clientId } = await signInAgent(auth, "ada@example.com", { DPoP: createDpopHeader() })
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "sender_constrained" })
  })

  it("names a deleted user with the client", async () => {
    const auth = await setup()
    const { accessToken, clientId } = await signInAgent(auth)
    for (const table of ["session", "account", "user"]) auth.database.prepare(`delete from ${table}`).run()
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "user_gone" })
  })

  it("names a user that access.policy no longer allows, with the client", async () => {
    let member = true
    const auth = await setup({}, false, { allow: () => member, recheck: "0s" })
    const { accessToken, clientId } = await signInAgent(auth)
    member = false
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "not_allowed" })
  })

  it.each(["disabled", "deleted"])("names a %s client with its id", async (state) => {
    const auth = await setup()
    const { accessToken, clientId } = await signInAgent(auth)
    if (state === "disabled") auth.database.prepare("update oauthClient set disabled = 1 where clientId = ?").run(clientId)
    else for (const table of ["oauthConsent", "oauthAccessToken", "oauthRefreshToken", "oauthClientResource", "oauthClient"]) auth.database.prepare(`delete from ${table} where clientId = ?`).run(clientId)
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "client_disabled" })
  })

  it("names a revoked grant, for the old tokens of one person only, even after they reconnect", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] })
    const auth = await setup()
    const ada = await signInAgent(auth)
    const bob = await signInAgent(auth, "bob@example.com", {}, undefined, undefined, ada.clientId)
    expect((await verifyMcpRequest(mcpRequest(ada.accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    expect((await verifyMcpRequest(mcpRequest(bob.accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    const adaId = (auth.database.prepare("select id from user where email = ?").get("ada@example.com") as { id: string }).id
    for (const table of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) auth.database.prepare(`delete from ${table} where clientId = ? and userId = ?`).run(ada.clientId, adaId)
    expect(await refusal(auth, ada.accessToken)).toEqual({ clientId: ada.clientId, reason: "grant_revoked" })
    expect((await verifyMcpRequest(mcpRequest(bob.accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    const again = await signInAgent(auth, "ada@example.com", {}, undefined, undefined, ada.clientId)
    expect((await verifyMcpRequest(mcpRequest(again.accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    expect(await refusal(auth, ada.accessToken)).toEqual({ clientId: ada.clientId, reason: "grant_revoked" })
    expect((await verifyMcpRequest(mcpRequest(bob.accessToken), { auth: auth.auth }))[0]).toBeUndefined()
  })

  it("names an ended session with the client", async () => {
    const auth = await setup()
    const { accessToken, clientId, cookie } = await signInAgent(auth, "ada@example.com", {}, "openid profile email")
    expect((await auth.post("/sign-out", {}, { cookie })).status).toBe(200)
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "session_ended" })
  })

  it("keeps the message and the reason in the exported set", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const [error] = await verifyMcpRequest(mcpRequest(accessToken, `${app}/api/drops`), { auth: auth.auth })
    expect(error?.message).toBe("The access token is not valid: /api/drops is not a resource of `mcpOAuth()`.")
    expect(mcpTokenInvalidReasons).toContain<McpTokenInvalidReason>("wrong_resource")
  })

  it("preserves refusal-code precedence when multiple checks fail in parallel", async () => {
    let allowed = true
    const auth = await setup({}, false, { allow: () => allowed, recheck: "0s" })
    const { accessToken, clientId, cookie } = await signInAgent(auth, "ada@example.com", {}, "openid profile email")
    expect((await auth.post("/sign-out", {}, { cookie })).status).toBe(200)
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "session_ended" })

    auth.database.prepare("delete from oauthConsent where clientId = ?").run(clientId)
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "grant_revoked" })

    auth.database.prepare("update oauthClient set disabled = 1 where clientId = ?").run(clientId)
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "client_disabled" })

    allowed = false
    const ctx = await auth.auth.$context
    const failingAuth: McpOAuthAuth = {
      ...auth.auth,
      $context: Promise.resolve({
        ...ctx,
        adapter: { ...ctx.adapter, findOne: async () => { throw new Error("Client lookup failed") } },
      }),
    }
    expect(await refusal(auth, accessToken, { auth: failingAuth })).toEqual({ clientId, reason: "not_allowed" })

    for (const table of ["session", "account", "user"]) auth.database.prepare(`delete from ${table}`).run()
    expect(await refusal(auth, accessToken)).toEqual({ clientId, reason: "user_gone" })
  })

  it("caches JWKS across requests and invalidates on unknown kid or key rotation", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const originalGetJwks = auth.auth.api.getJwks.bind(auth.auth.api)
    const getJwks = vi.fn(() => originalGetJwks())
    const cachedAuth: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks } }

    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: cachedAuth }))[0]).toBeUndefined()
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: cachedAuth }))[0]).toBeUndefined()
    expect(getJwks).toHaveBeenCalledTimes(1)

    const realJwks = await originalGetJwks() as { keys: Array<Record<string, string>> }
    const rotatedKey = { ...realJwks.keys[0]!, kid: "other-kid" }
    let served: { keys: Array<Record<string, string>> } = { keys: [rotatedKey] }
    const rotatingGetJwks = vi.fn(async () => served)
    const rotatingAuth: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks: rotatingGetJwks } }

    const firstResult = await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth })
    expect(firstResult[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
    expect(rotatingGetJwks).toHaveBeenCalledTimes(1)

    served = realJwks
    const [afterRotationError, caller] = await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth })
    expect(afterRotationError).toBeUndefined()
    expect(caller?.user.email).toBe("ada@example.com")
    expect(rotatingGetJwks).toHaveBeenCalledTimes(2)

    const { publicKey } = generateKeyPairSync("ed25519")
    const mismatchedKey = { ...publicKey.export({ format: "jwk" }), alg: "EdDSA", kid: realJwks.keys[0]!.kid } as Record<string, string>
    let sameKidCalls = 0
    const sameKidGetJwks = vi.fn(async () => {
      sameKidCalls++
      return sameKidCalls === 1 ? { keys: [mismatchedKey] } : realJwks
    })
    const sameKidAuth: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks: sameKidGetJwks } }

    const [warmError] = await verifyMcpRequest(mcpRequest("not-a-jwt"), { auth: sameKidAuth })
    expect(warmError?.data?.reason).toBe("malformed")
    expect(sameKidGetJwks).toHaveBeenCalledTimes(1)

    const [retryError, retryCaller] = await verifyMcpRequest(mcpRequest(accessToken), { auth: sameKidAuth })
    expect(retryError).toBeUndefined()
    expect(retryCaller?.user.email).toBe("ada@example.com")
    expect(sameKidGetJwks).toHaveBeenCalledTimes(2)
  })
})

describe("serveMcpOAuthDiscovery", () => {
  it("skips URL parsing and headers outside the root discovery path", async ({ onTestFinished }) => {
    const request = new Request(`${app}/api?next=/.well-known/oauth-protected-resource`)
    const headers = vi.spyOn(request, "headers", "get")
    const parse = vi.spyOn(globalThis, "URL")
    onTestFinished(() => {
      vi.restoreAllMocks()
    })

    expect(await serveMcpOAuthDiscovery(request)).toBeUndefined()
    expect(parse).not.toHaveBeenCalled()
    expect(headers).not.toHaveBeenCalled()
  })

  it("selects resources by origin when their paths match", async () => {
    const resources = [resource, "https://second.example.com/mcp"]
    const { auth } = await setup({ resource: resources })
    for (const endpoint of resources) {
      for (const suffix of ["", "/mcp"]) {
        const response = await serveMcpOAuthDiscovery(new Request(`${new URL(endpoint).origin}/.well-known/oauth-protected-resource${suffix}`), { auth })
        expect(await response?.json()).toMatchObject({ resource: endpoint })
      }
    }
    expect(await serveMcpOAuthDiscovery(new Request("https://other.example.com/.well-known/oauth-protected-resource/mcp"), { auth })).toBeUndefined()
  })

  it("answers the root well-known documents for the resource and the issuer", async () => {
    const { auth } = await setup()
    const get = async (path: string) => serveMcpOAuthDiscovery(new Request(`${app}${path}`), { auth, resourceDocumentation: `${app}/docs/agents`, resourceName: "Drop" })
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      expect(await (await get(path))?.json()).toEqual({
        authorization_servers: [`${app}/api/auth`],
        bearer_methods_supported: ["header"],
        resource,
        resource_documentation: `${app}/docs/agents`,
        resource_name: "Drop",
        scopes_supported: ["openid", "profile", "email", "offline_access"],
      })
    }
    for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth", "/.well-known/openid-configuration/api/auth"]) {
      const metadata = v.parse(v.object({ issuer: v.string(), registration_endpoint: v.string() }), await (await get(path))?.json())
      expect(metadata).toMatchObject({ issuer: `${app}/api/auth`, registration_endpoint: `${app}/api/auth/oauth2/register` })
    }
    for (const path of ["/.well-known/oauth-protected-resource/_vitehub/mcp", "/.well-known/oauth-authorization-server/other", "/.well-known/skills/index.json", "/mcp"]) {
      expect(await get(path), path).toBeUndefined()
    }
    expect(await serveMcpOAuthDiscovery(new Request(`${app}/.well-known/oauth-protected-resource`, { method: "POST" }), { auth })).toBeUndefined()
  })

  it("lets MCP clients in a browser read the documents from another origin", async () => {
    const { auth } = await setup()
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server/api/auth", "/.well-known/openid-configuration"]) {
      const response = await serveMcpOAuthDiscovery(new Request(`${app}${path}`, { headers: { origin: "https://inspector.example.com" } }), { auth })
      expect(response?.status, path).toBe(200)
      expect(response?.headers.get("access-control-allow-origin"), path).toBe("*")
      const preflight = await serveMcpOAuthDiscovery(new Request(`${app}${path}`, { headers: { "access-control-request-headers": "mcp-protocol-version", "access-control-request-method": "GET", "origin": "https://inspector.example.com" }, method: "OPTIONS" }), { auth })
      expect(preflight?.status, path).toBe(204)
      expect(Object.fromEntries(preflight?.headers ?? []), path).toMatchObject({ "access-control-allow-headers": "*", "access-control-allow-methods": "GET, HEAD, OPTIONS", "access-control-allow-origin": "*" })
    }
  })

  it.each([true, false])("answers an HTTP request behind a proxy for the forwarded origin only with trustedProxyHeaders=%s", async (trusted) => {
    const { auth } = await setup({}, false, undefined, trusted)
    const request = new Request("http://internal.example.com/.well-known/oauth-protected-resource/mcp", { headers: {
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
    } })
    const response = await serveMcpOAuthDiscovery(request, { auth })
    expect(response?.status).toBe(trusted ? 200 : undefined)
    if (trusted) expect(await response?.json()).toMatchObject({ resource })
  })

  it("throws AUTH_MCP_OAUTH_MISSING for an Auth without mcpOAuth()", async () => {
    const database = managedSqlite()
    const auth = createAuthForRequest(defineAuth(() => ({ baseURL: app, database, secret: "test-secret-at-least-32-bytes-long" })), new Request(app)) as unknown as McpOAuthAuth
    await expect(serveMcpOAuthDiscovery(new Request(`${app}/.well-known/oauth-protected-resource`), { auth })).rejects.toMatchObject({ code: "AUTH_MCP_OAUTH_MISSING" })
  })
})

describe("deleteUnusedMcpClients", () => {
  it("deletes old clients that never got a consent or a token, and keeps the others", async () => {
    const auth = await setup()
    const { clientId: used } = await signInAgent(auth)
    const unused = await auth.post("/oauth2/register", { client_name: "Abandoned", redirect_uris: [redirect] })
    const fresh = await auth.post("/oauth2/register", { client_name: "Fresh", redirect_uris: [redirect] })
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
    const ids = [used, v.parse(v.object({ client_id: v.string() }), await unused.json()).client_id]
    for (const id of ids) auth.database.prepare("update oauthClient set createdAt = ? where clientId = ?").run(old, id)
    expect(fresh.status).toBe(201)

    expect(await deleteUnusedMcpClients({ auth: auth.auth })).toEqual([undefined, { deleted: 1 }])
    const names = auth.database.prepare("select name from oauthClient order by name").all() as Array<{ name: string }>
    expect(names.map(row => row.name)).toEqual(["Claude Code", "Fresh"])
  })

  it("pages past clients in use and limits the number deleted on each call", async () => {
    const auth = await setup()
    const old = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const insert = auth.database.prepare("insert into oauthClient (id, clientId, redirectUris, createdAt) values (?, ?, ?, ?)")
    const active = Array.from({ length: 500 }, (_, i) => String(i).padStart(3, "0"))
    for (const id of [...active, "c", "d", "e", "f"]) insert.run(id, id, JSON.stringify([redirect]), old)
    const token = auth.database.prepare("insert into oauthAccessToken (id, token, clientId, scopes, createdAt, expiresAt) values (?, ?, ?, ?, ?, ?)")
    for (const id of active) token.run(id, id, id, "openid", old, new Date(Date.now() + 86_400_000).toISOString())

    const { adapter } = await auth.auth.$context
    const reads = vi.spyOn(adapter, "findMany")
    expect(await deleteUnusedMcpClients({ auth: auth.auth, maxPages: 1 })).toEqual([undefined, { deleted: 0, cursor: "449" }])
    expect(await deleteUnusedMcpClients({ auth: auth.auth, cursor: "449", limit: 1 })).toEqual([undefined, { deleted: 1 }])

    for (const deleted of [2, 1, 0]) {
      reads.mockClear()
      expect(await deleteUnusedMcpClients({ auth: auth.auth, limit: 2 })).toEqual([undefined, { deleted }])
      expect(reads.mock.calls.length).toBeLessThanOrEqual(20)
    }
    expect(auth.database.prepare("select clientId from oauthClient order by clientId").all()).toEqual(active.map(clientId => ({ clientId })))
  })

  it("batches >100 clients within D1 parameter limits without deleting used clients", async () => {
    const auth = await setup()
    const ctx = await auth.auth.$context
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
    const insertClient = auth.database.prepare("insert into oauthClient (id, clientId, name, redirectUris, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?)")
    const insertResource = auth.database.prepare("insert into oauthClientResource (id, clientId, resourceId, createdAt) values (?, ?, ?, ?)")
    const insertConsent = auth.database.prepare("insert into oauthConsent (id, clientId, userId, scopes, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?)")
    const insertAccess = auth.database.prepare("insert into oauthAccessToken (id, token, clientId, scopes, createdAt, expiresAt) values (?, ?, ?, ?, ?, ?)")
    const insertRefresh = auth.database.prepare("insert into oauthRefreshToken (id, token, clientId, userId, scopes, createdAt, expiresAt) values (?, ?, ?, ?, ?, ?, ?)")
    const future = new Date(Date.now() + 86_400_000).toISOString()
    const signedUp = await auth.post("/sign-up/email", { email: "ada-batch@example.com", name: "Ada", password: "test-password-123" })
    expect(signedUp.status).toBe(200)
    const userId = v.parse(v.object({ user: v.object({ id: v.string() }) }), await signedUp.json()).user.id
    const seededResource = auth.database.prepare("select identifier from oauthResource where identifier = ?").get(resource) as { identifier: string } | undefined
    if (!seededResource) auth.database.prepare("insert into oauthResource (id, identifier, name, createdAt, updatedAt) values (?, ?, ?, ?, ?)").run("res-default", resource, "MCP", old, old)
    for (let i = 0; i < 120; i++) {
      const clientId = `batch-client-${String(i).padStart(3, "0")}`
      insertClient.run(`id-${i}`, clientId, `Batch ${i}`, JSON.stringify([redirect]), old, old)
      insertResource.run(`res-${i}`, clientId, resource, old)
      if (i === 5) insertConsent.run("con-5", clientId, userId, "openid", old, old)
      if (i === 55) insertAccess.run("at-55", "tok-55", clientId, "openid", old, future)
      if (i === 105) insertRefresh.run("rt-105", "ref-105", clientId, userId, "openid", old, future)
    }

    let queries = 0
    let maxInParams = 0
    const inspectWhere = (where: ReadonlyArray<{ operator?: string, value?: unknown }> | undefined) => {
      for (const clause of where ?? []) {
        if (clause.operator === "in" && Array.isArray(clause.value)) maxInParams = Math.max(maxInParams, clause.value.length)
      }
    }
    const wrappedAuth: McpOAuthAuth = {
      ...auth.auth,
      $context: Promise.resolve({
        ...ctx,
        adapter: {
          ...ctx.adapter,
          count: (input) => {
            queries++
            return ctx.adapter.count(input)
          },
          deleteMany: (input) => {
            queries++
            inspectWhere(input.where)
            return ctx.adapter.deleteMany(input)
          },
          findMany: (input) => {
            queries++
            inspectWhere(input.where)
            return ctx.adapter.findMany(input)
          },
        },
      }),
    }

    expect(await deleteUnusedMcpClients({ auth: wrappedAuth, limit: 200 })).toEqual([undefined, { deleted: 117 }])
    expect(maxInParams).toBeLessThanOrEqual(90)
    expect(queries).toBeLessThanOrEqual(15)
    const remaining = auth.database.prepare("select clientId from oauthClient order by clientId").all() as Array<{ clientId: string }>
    expect(remaining.map(row => row.clientId)).toEqual(["batch-client-005", "batch-client-055", "batch-client-105"])
    const remainingResources = auth.database.prepare("select clientId from oauthClientResource order by clientId").all() as Array<{ clientId: string }>
    expect(remainingResources.map(row => row.clientId)).toEqual(["batch-client-005", "batch-client-055", "batch-client-105"])
  })

  it("processes clients with bounded concurrency and parallel usage queries", async () => {
    const auth = await setup()
    const { clientId: used } = await signInAgent(auth)
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
    const templateRow = auth.database.prepare("select * from oauthClient where clientId = ?").get(used) as Record<string, unknown>
    const columns = Object.keys(templateRow)
    const insert = auth.database.prepare(`insert into oauthClient (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})`)
    auth.database.prepare("update oauthClient set createdAt = ? where clientId = ?").run(old, used)
    for (let i = 0; i < 360; i++) {
      const row: Record<string, unknown> = { ...templateRow, clientId: `unused-client-${i}`, id: `unused-id-${i}`, name: `Unused-${i}`, createdAt: old }
      insert.run(...columns.map(column => row[column] as string | number | null))
    }

    const context = await auth.auth.$context
    const originalFindMany = context.adapter.findMany.bind(context.adapter)
    let inFlight = 0
    let maxInFlight = 0
    context.adapter.findMany = async (input) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await Promise.resolve()
      try {
        return await originalFindMany(input)
      }
      finally {
        inFlight--
      }
    }

    const [error, result] = await deleteUnusedMcpClients({ auth: auth.auth })
    expect(error).toBeUndefined()
    expect(result).toEqual({ deleted: 360 })
    expect(maxInFlight).toBe(10)
    const remaining = auth.database.prepare("select clientId from oauthClient").all() as Array<{ clientId: string }>
    expect(remaining).toEqual([{ clientId: used }])
  })
})

describe("MCP verification caching and parallel DB checks", () => {
  it("caches getJwks() across verifications, refreshes after TTL, and skips cache-bust on non-key failures", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] })
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const getJwksSpy = vi.spyOn(auth.auth.api, "getJwks")

    for (let i = 0; i < 5; i++) {
      const [error, caller] = await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth })
      expect(error).toBeUndefined()
      expect(caller?.user.email).toBe("ada@example.com")
    }
    expect(getJwksSpy).toHaveBeenCalledTimes(1)

    expect((await verifyMcpRequest(mcpRequest(accessToken, `${app}/other`), { auth: auth.auth }))[0]).toMatchObject({ code: "AUTH_MCP_TOKEN_INVALID", data: { reason: "wrong_resource" } })
    expect((await verifyMcpRequest(mcpRequest("not-a-jwt"), { auth: auth.auth }))[0]).toMatchObject({ code: "AUTH_MCP_TOKEN_INVALID", data: { reason: "malformed" } })
    expect(getJwksSpy).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1)
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]).toBeUndefined()
    expect(getJwksSpy).toHaveBeenCalledTimes(2)
  })

  it("invalidates the cached JWKS and retries once immediately on key rotation (kid miss)", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const realJwks = await auth.auth.api.getJwks() as { keys: Array<Record<string, unknown>> }

    const { publicKey } = generateKeyPairSync("ed25519")
    const staleKey = { ...publicKey.export({ format: "jwk" }), alg: "EdDSA", kid: "stale-rotated-out-kid", use: "sig" }
    let rotated = false
    const getJwks = vi.fn(async () => rotated ? realJwks : { keys: [staleKey] })
    const rotatingAuth: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks } }

    const [firstError] = await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth })
    expect(firstError).toMatchObject({ code: "AUTH_MCP_TOKEN_INVALID", data: { reason: "malformed" } })
    expect(getJwks).toHaveBeenCalledTimes(1)

    rotated = true
    const [secondError, caller] = await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth })
    expect(secondError).toBeUndefined()
    expect(caller?.user.email).toBe("ada@example.com")
    expect(getJwks).toHaveBeenCalledTimes(2)

    const [thirdError] = await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth })
    expect(thirdError).toBeUndefined()
    expect(getJwks).toHaveBeenCalledTimes(2)
  })

  it("rejects a signed access token with a nonnumeric issued-at claim", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const key = { ...publicKey.export({ format: "jwk" }), alg: "EdDSA", kid: "test", use: "sig" }
    const verifier: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks: async () => ({ keys: [key] }) } }
    const claims = decodeJwt(accessToken)
    const issue = (iat: unknown) => new CompactSign(Buffer.from(JSON.stringify({ ...claims, iat })))
      .setProtectedHeader({ alg: key.alg, kid: key.kid }).sign(privateKey)
    expect((await verifyMcpRequest(mcpRequest(await issue(claims.iat)), { auth: verifier }))[0]).toBeUndefined()
    expect((await verifyMcpRequest(mcpRequest(await issue("invalid")), { auth: verifier }))[0]).toMatchObject({ data: { reason: "malformed" } })
  })

  it("caches imported CryptoKeys across verifications and re-imports after kid rotation", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const realJwks = await auth.auth.api.getJwks() as { keys: Array<Record<string, unknown>> }
    const importSpy = vi.spyOn(crypto.subtle, "importKey")
    try {
      for (let i = 0; i < 10; i++) {
        const [error] = await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth })
        expect(error).toBeUndefined()
      }
      expect(importSpy).toHaveBeenCalledTimes(1)

      importSpy.mockClear()
      const { publicKey } = generateKeyPairSync("ed25519")
      const staleKey = { ...publicKey.export({ format: "jwk" }), alg: "EdDSA", kid: "rotated-old-kid", use: "sig" }
      let rotated = false
      const rotatingAuth: McpOAuthAuth = { ...auth.auth, api: { ...auth.auth.api, getJwks: async () => rotated ? realJwks : { keys: [staleKey] } } }
      expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth }))[0]).toMatchObject({ code: "AUTH_MCP_TOKEN_INVALID" })
      rotated = true
      expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth }))[0]).toBeUndefined()
      expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: rotatingAuth }))[0]).toBeUndefined()
      expect(importSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      importSpy.mockRestore()
    }
  })

  it("runs post-JWT DB checks in parallel while preserving exact error precedence", async () => {
    let allowed = true
    const auth = await setup({}, false, { allow: () => allowed, recheck: "0s" })
    const { accessToken, clientId, cookie } = await signInAgent(auth, "ada@example.com", {}, "openid profile email")
    const context = await auth.auth.$context

    const originalFindOne = context.adapter.findOne.bind(context.adapter)
    let inFlight = 0
    let maxInFlight = 0
    context.adapter.findOne = async (input) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 15))
      try {
        return await originalFindOne(input)
      }
      finally {
        inFlight--
      }
    }
    const [okError] = await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth })
    expect(okError).toBeUndefined()
    expect(maxInFlight).toBeGreaterThanOrEqual(4)
    context.adapter.findOne = originalFindOne

    expect((await auth.post("/sign-out", {}, { cookie })).status).toBe(200)
    auth.database.prepare("delete from oauthConsent where clientId = ?").run(clientId)
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.data).toEqual({ clientId, reason: "grant_revoked" })

    auth.database.prepare("update oauthClient set disabled = 1 where clientId = ?").run(clientId)
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.data).toEqual({ clientId, reason: "client_disabled" })

    allowed = false
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.data).toEqual({ clientId, reason: "not_allowed" })

    for (const table of ["session", "account", "user"]) auth.database.prepare(`delete from ${table}`).run()
    context.adapter.findOne = async (input) => {
      if (input.model === "oauthConsent") throw new Error("consent read failed")
      return await originalFindOne(input)
    }
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]?.data).toEqual({ clientId, reason: "user_gone" })
  })
})

describe("checkCaller", () => {
  const apiRequest = (headers: Record<string, string>) => new Request(`${app}/api/notes`, { headers, method: "DELETE" })

  it("returns a person with a session as a browser caller", async () => {
    const auth = await setup()
    const { cookie } = await signInAgent(auth)

    const [error, caller] = await checkCaller(apiRequest({ cookie }), auth.definition)

    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ kind: "browser", session: { userId: caller?.user.id }, user: { email: "ada@example.com", nickname: "public" } })
    expect(caller?.user).not.toHaveProperty("internalNote")
    expect(Object.isFrozen(caller)).toBe(true)
  })

  it("returns an MCP access token as an agent caller on any route of the app", async () => {
    const auth = await setup()
    const { accessToken, clientId } = await signInAgent(auth)

    const [error, caller] = await checkCaller(apiRequest({ authorization: `Bearer ${accessToken}` }), auth.definition)

    expect(error).toBeUndefined()
    expect(caller).toEqual({
      client: { id: clientId, name: "Claude Code" },
      kind: "agent",
      scopes: ["openid", "profile", "email", "offline_access"],
      user: expect.objectContaining({ email: "ada@example.com", nickname: "public" }),
    })
    expect(caller?.user).not.toHaveProperty("internalNote")
  })

  it("names the user of an MCP access token on the request's wide event", async () => {
    const auth = await setup()
    const { accessToken } = await signInAgent(auth)
    const request = apiRequest({ authorization: `Bearer ${accessToken}` })
    const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
    Object.assign(request, { context: { log } })

    const [, caller] = await checkCaller(request, auth.definition)
    await checkCaller(request, auth.definition)

    expect(caller?.kind).toBe("agent")
    expect(log.set.mock.calls).toEqual([[{ user: { id: caller?.user.id } }]])
  })

  it.each([false, true])("keeps role-checked session attribution with an Agent token (Agent first: %s)", async (agentFirst) => {
    const auth = await setup({}, false, undefined, false, [admin(), ...mcpOAuth({ loginPage: "/oauth", provider: { resourceSeedScope: "adapter" }, resource })], [{ route: "/api/notes", role: "admin" }])
    const { accessToken } = await signInAgent(auth)
    const browser = await auth.post("/sign-up/email", { email: "browser@example.com", name: "Browser", password: "test-password-123" })
    expect(browser.status).toBe(200)
    const { user } = v.parse(v.object({ user: v.object({ id: v.string() }) }), await browser.json())
    auth.database.prepare("UPDATE user SET role = 'admin' WHERE id = ?").run(user.id)
    auth.database.prepare("UPDATE session SET impersonatedBy = 'operator' WHERE userId = ?").run(user.id)
    const cookie = cookieHeader(browser)
    initLogger({ silent: true })
    const log = createRequestLogger()
    const request = Object.assign(apiRequest({ authorization: `Bearer ${accessToken}`, cookie }), { context: { log } })
    const checkRole = () => requireAuthAccessRoutes(request, [0], auth.definition)
    if (!agentFirst) await expect(checkRole()).resolves.toBeUndefined()
    const [error, caller] = await checkCaller(request, auth.definition)
    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ kind: "agent", user: { email: "ada@example.com" } })
    expect(caller?.user.id).not.toBe(user.id)
    if (agentFirst) await expect(checkRole()).resolves.toBeUndefined()
    expect(log.emit()).toMatchObject({ user: { id: user.id, role: "admin" }, session: { impersonatedBy: "operator" } })
  })

  it.each([true, false])("uses the forwarded origin only with trustedProxyHeaders=%s", async (trusted) => {
    const auth = await setup({}, false, undefined, trusted)
    const { accessToken } = await signInAgent(auth)
    const request = new Request("http://internal.example.com/api/notes", { headers: {
      authorization: `Bearer ${accessToken}`,
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
    } })
    const [error, caller] = await checkCaller(request, auth.definition)
    expect(error?.code).toBe(trusted ? undefined : "AUTH_MCP_TOKEN_INVALID")
    expect(caller?.kind).toBe(trusted ? "agent" : undefined)
  })

  it("returns AUTH_SIGNED_OUT without a session or a token, and AUTH_MCP_TOKEN_INVALID for a bad token", async () => {
    const auth = await setup()
    const { accessToken, cookie } = await signInAgent(auth)

    expect((await checkCaller(apiRequest({}), auth.definition))[0]?.code).toBe("AUTH_SIGNED_OUT")
    const [invalid] = await checkCaller(apiRequest({ authorization: `Bearer ${accessToken.slice(0, -4)}AAAA`, cookie }), auth.definition)
    expect(invalid?.code).toBe("AUTH_MCP_TOKEN_INVALID")
    const other = new Request("https://other.example.com/api/notes", { headers: { authorization: `Bearer ${accessToken}` } })
    expect((await checkCaller(other, auth.definition))[0]?.code).toBe("AUTH_MCP_TOKEN_INVALID")
  })

  it("requireCaller() returns the caller or throws a 401 HTTPError with the code", async () => {
    const auth = await setup()
    const { accessToken, cookie } = await signInAgent(auth)

    expect((await requireCaller(apiRequest({ authorization: `Bearer ${accessToken}` }), auth.definition)).kind).toBe("agent")
    await expect(requireCaller(apiRequest({}), auth.definition)).rejects.toMatchObject({ data: { code: "AUTH_SIGNED_OUT" }, status: 401 })
    const invalid = requireCaller(apiRequest({ authorization: `Bearer ${accessToken.slice(0, -4)}AAAA`, cookie }), auth.definition)
    await expect(invalid).rejects.toMatchObject({ data: { code: "AUTH_MCP_TOKEN_INVALID" }, status: 401 })
    const thrown: unknown = await invalid.catch((error: unknown) => error)
    expect(thrown instanceof HTTPError && thrown.headers?.get("www-authenticate")).toBe("Bearer error=\"invalid_token\"")
  })

  const notes = `${app}/api/review/notes`
  const callerAt = async (auth: Setup, path: string, token: string) => {
    const [error] = await checkCaller(new Request(`${app}${path}`, { headers: { authorization: `Bearer ${token}` } }), auth.definition)
    if (!error) return "agent"
    return error.code === "AUTH_MCP_TOKEN_INVALID" ? error.data.reason : error.code
  }
  const signInToBoth = async (resources: string[]) => {
    const auth = await setup({ resource: resources })
    const mcp = await signInAgent(auth, "ada@example.com", {}, undefined, resource)
    const notesAgent = await signInAgent(auth, "grace@example.com", {}, undefined, notes)
    return { auth, mcpToken: mcp.accessToken, notesToken: notesAgent.accessToken }
  }

  it("with several resources, accepts on a resource path only the tokens of that resource", async () => {
    const { auth, mcpToken, notesToken } = await signInToBoth([resource, notes])

    for (const path of ["/api/review/notes", "/api/review/notes/", "/api/review/notes/n1/replies"]) {
      expect(await callerAt(auth, path, notesToken)).toBe("agent")
      expect(await callerAt(auth, path, mcpToken)).toBe("wrong_resource")
    }
    for (const path of ["/mcp", "/mcp/sessions", "/mcp?trace=on"]) {
      expect(await callerAt(auth, path, mcpToken)).toBe("agent")
      expect(await callerAt(auth, path, notesToken)).toBe("wrong_resource")
    }
  })

  it("selects the audience by query when resources share a path", async () => {
    const design = "/mcp?workspace=design"
    const engineering = "/mcp?workspace=engineering"
    const auth = await setup({ resource: [`${app}${design}`, `${app}${engineering}`] })
    const designAgent = await signInAgent(auth, "ada@example.com", {}, undefined, `${app}${design}`)
    const engineeringAgent = await signInAgent(auth, "grace@example.com", {}, undefined, `${app}${engineering}`)

    expect(await callerAt(auth, design, designAgent.accessToken)).toBe("agent")
    expect(await callerAt(auth, engineering, engineeringAgent.accessToken)).toBe("agent")
    expect(await callerAt(auth, engineering, designAgent.accessToken)).toBe("wrong_resource")
    expect(await callerAt(auth, design, engineeringAgent.accessToken)).toBe("wrong_resource")
    expect(await callerAt(auth, "/mcp", designAgent.accessToken)).toBe("wrong_resource")
    expect(await callerAt(auth, "/mcp?workspace=other", designAgent.accessToken)).toBe("wrong_resource")
    expect(await callerAt(auth, "/api/drops", designAgent.accessToken)).toBe("agent")
    expect(await callerAt(auth, "/api/drops", engineeringAgent.accessToken)).toBe("wrong_resource")
  })

  it("with several resources, accepts on a path outside every resource only the tokens of the first resource", async () => {
    const { auth, mcpToken, notesToken } = await signInToBoth([resource, notes])

    for (const path of ["/api/drops", "/api/review", "/api/review/notesx", "/mcpx"]) {
      expect(await callerAt(auth, path, mcpToken)).toBe("agent")
      expect(await callerAt(auth, path, notesToken)).toBe("wrong_resource")
    }

    const reversed = await signInToBoth([notes, resource])
    expect(await callerAt(reversed.auth, "/api/drops", reversed.notesToken)).toBe("agent")
    expect(await callerAt(reversed.auth, "/api/drops", reversed.mcpToken)).toBe("wrong_resource")
  })

  it("with one resource, accepts its token on every path of the origin", async () => {
    const audience = `${resource}?workspace=design`
    const auth = await setup({ resource: audience })
    const { accessToken } = await signInAgent(auth, "ada@example.com", {}, undefined, audience)

    for (const path of ["/mcp", "/mcp/sessions", "/api/drops", "/api/review/notes", "/"]) expect(await callerAt(auth, path, accessToken)).toBe("agent")
  })

  it("reads each request once", async () => {
    const auth = await setup()
    const request = apiRequest({})
    expect(checkCaller(request, auth.definition)).toBe(checkCaller(request, auth.definition))
  })

  it("reads only the session when the Auth has no mcpOAuth()", async () => {
    const database = managedSqlite()
    const definition = defineAuth(() => ({ baseURL: app, database, secret: "test-secret-at-least-32-bytes-long" }))
    await (await createAuthForRequest(definition, new Request(app)).$context).runMigrations()

    const [error] = await checkCaller(apiRequest({ authorization: "Bearer not-an-mcp-token" }), definition)

    expect(error?.code).toBe("AUTH_SIGNED_OUT")
  })

  const plainProvider = (options: { disableJwtPlugin?: boolean } = {}) => [
    ...(options.disableJwtPlugin ? [] : [jwt()]),
    oauthProvider({
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
      clientRegistrationDefaultResources: [resource],
      consentPage: "/oauth",
      loginPage: "/oauth",
      resources: [resource],
      ...options,
    }),
    bearer(),
  ]

  async function sessionBearer({ post }: Setup) {
    const signup = await post("/sign-up/email", { email: "grace@example.com", name: "Grace", password: "test-password-123" })
    expect(signup.status).toBe(200)
    return signup.headers.get("set-auth-token") ?? ""
  }

  it("returns an agent caller for jwt() and a plain oauthProvider() with resources, as verifyMcpRequest() does", async () => {
    const auth = await setup({}, false, undefined, false, plainProvider())
    const { accessToken, clientId } = await signInAgent(auth)
    expect((await verifyMcpRequest(mcpRequest(accessToken), { auth: auth.auth }))[0]).toBeUndefined()

    const [error, caller] = await checkCaller(apiRequest({ authorization: `Bearer ${accessToken}` }), auth.definition)

    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ client: { id: clientId, name: "Claude Code" }, kind: "agent", user: { email: "ada@example.com" } })
    const { cookie } = await signInAgent(auth, "bob@example.com")
    const [invalid] = await checkCaller(apiRequest({ authorization: `Bearer ${accessToken.slice(0, -4)}AAAA`, cookie }), auth.definition)
    expect(invalid?.code).toBe("AUTH_MCP_TOKEN_INVALID")
  })

  it("reads a session bearer of bearer() as a session next to a plain oauthProvider() with resources", async () => {
    const auth = await setup({}, false, undefined, false, plainProvider())
    const token = await sessionBearer(auth)

    const [error, caller] = await checkCaller(apiRequest({ authorization: `Bearer ${token}` }), auth.definition)

    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ kind: "browser", user: { email: "grace@example.com" } })
  })

  it("has no MCP OAuth with opaque access tokens (disableJwtPlugin), in verifyMcpRequest() and checkCaller()", async () => {
    const auth = await setup({}, false, undefined, false, plainProvider({ disableJwtPlugin: true }))
    const token = await sessionBearer(auth)

    await expect(verifyMcpRequest(mcpRequest("a.b.c"), { auth: auth.auth })).rejects.toMatchObject({ code: "AUTH_MCP_OAUTH_MISSING" })
    const [error, caller] = await checkCaller(apiRequest({ authorization: `Bearer ${token}` }), auth.definition)
    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ kind: "browser", user: { email: "grace@example.com" } })
    expect((await checkCaller(apiRequest({ authorization: "Bearer a.b.c" }), auth.definition))[0]?.code).toBe("AUTH_SIGNED_OUT")
  })

  it("accepts a session bearer when the OAuth provider is not configured by mcpOAuth()", async () => {
    const database = managedSqlite()
    const definition = defineAuth(() => ({
      baseURL: app,
      database,
      emailAndPassword: { enabled: true },
      plugins: [jwt(), oauthProvider({ loginPage: "/login", consentPage: "/consent" }), bearer()],
      secret: "test-secret-at-least-32-bytes-long",
    }))
    const instance = createAuthForRequest(definition, new Request(app))
    await (await instance.$context).runMigrations()
    const signup = await instance.handler(new Request(`${app}/api/auth/sign-up/email`, {
      body: JSON.stringify({ email: "ada@example.com", name: "Ada", password: "test-password-123" }),
      headers: { "content-type": "application/json", origin: app },
      method: "POST",
    }))
    expect(signup.status).toBe(200)
    const token = signup.headers.get("set-auth-token")
    expect(token).toBeTruthy()
    const [error, caller] = await checkCaller(apiRequest({ authorization: `Bearer ${token}` }), definition)
    expect(error).toBeUndefined()
    expect(caller).toMatchObject({ kind: "browser", user: { email: "ada@example.com" } })
  })
})
