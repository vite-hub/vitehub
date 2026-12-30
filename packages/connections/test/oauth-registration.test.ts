import { describe, expect, it } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { isConnectionError } from "../src/errors.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { createStore } from "./helpers.ts"
import { openSqliteStore, TEST_KEY } from "./support/store.ts"

import type { ConnectionStore } from "../src/store.ts"

const REDIRECT = "https://app.example.com/_vitehub/connections/callback"

function authorizationServer(options: { challengeOnly?: boolean, separateOrigin?: string, issuer?: string, resource?: string, now?: () => number, registration?: boolean, secretTtl?: number } = {}) {
  const log: string[] = []
  const registrations: Array<Record<string, unknown>> = []
  const tokenRequests: URLSearchParams[] = []
  const revocations: URLSearchParams[] = []
  const tokenResponses: Array<{ body: Record<string, unknown>, status?: number }> = []
  let registered = 0
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const method = init?.method ?? "GET"
    log.push(`${method} ${url.href}`)
    const issuer = options.issuer ?? `${url.origin}/api/auth`
    if (options.challengeOnly && url.pathname === "/mcp") {
      return new Response(null, { headers: { "www-authenticate": `Bearer resource_metadata="${url.origin}/auth/metadata"` }, status: 401 })
    }
    if (url.pathname === (options.challengeOnly ? "/auth/metadata" : "/.well-known/oauth-protected-resource/mcp")) {
      return Response.json({ resource: options.resource ?? `${url.origin}/mcp`, authorization_servers: [options.separateOrigin === "issuer" ? "https://login.example.org/api/auth" : issuer] })
    }
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth") {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/oauth2/authorize`,
        token_endpoint: `${issuer}/oauth2/token`,
        revocation_endpoint: `${issuer}/oauth2/revoke`,
        ...(options.registration === false ? {} : { registration_endpoint: `${issuer}/oauth2/register` }),
        ...(options.separateOrigin && { [options.separateOrigin]: "https://login.example.org/oauth2" }),
      })
    }
    if (url.pathname.replace("//", "/") === "/api/auth/oauth2/register" && method === "POST") {
      registrations.push(JSON.parse(String(init?.body)))
      await new Promise(resolve => setTimeout(resolve, 5))
      const id = `${url.hostname}-client-${++registered}`
      const secret = options.secretTtl ? { client_secret: `${id}-secret`, client_secret_expires_at: Math.floor((options.now?.() ?? Date.now()) / 1000) + options.secretTtl } : {}
      return Response.json({ client_id: id, client_id_issued_at: 1, ...secret }, { status: 201 })
    }
    if (url.pathname === "/api/auth/oauth2/token") {
      const form = new URLSearchParams(String(init?.body))
      tokenRequests.push(form)
      if (form.get("resource") !== (options.resource ?? `${url.origin}/mcp`)) return Response.json({ error: "invalid_target" }, { status: 400 })
      const next = tokenResponses.shift() ?? { body: { access_token: "access-1", expires_in: 3600, refresh_token: "refresh-1", token_type: "Bearer" } }
      return Response.json(next.body, { status: next.status ?? 200 })
    }
    if (url.pathname === "/api/auth/oauth2/revoke") {
      revocations.push(new URLSearchParams(String(init?.body)))
      return new Response(null, { status: 200 })
    }
    return new Response("Not found", { status: 404 })
  }
  return { fetch, log, registrations, revocations, tokenRequests, tokenResponses }
}

const portal = defineConnection({
  instances: ["acme", "globex"],
  definition: tenant => ({
    provider: { id: "portal", mcp: `https://${tenant}.example.com/mcp`, account: () => ({ id: tenant }) },
    scopes: ["openid", "offline_access"],
  }),
})

function runtimeOf(server: ReturnType<typeof authorizationServer>, store: ConnectionStore, now = { value: Date.parse("2026-11-14T10:00:00.000Z") }) {
  return createConnectionsRuntime({ definitions: { portal }, fetch: server.fetch, now: () => now.value, store })
}

async function connect(runtime: ReturnType<typeof runtimeOf>, name: string): Promise<URL> {
  const { state, url } = await runtime.authorize({ actor: "user:owner", name, redirectUri: REDIRECT })
  await runtime.complete({ actor: "user:owner", code: "code-1", state })
  return new URL(url)
}

describe("client registration", () => {
  it("forgets a connection and keeps registrations until their last user leaves", async () => {
    const { db, client } = openSqliteStore()
    const server = authorizationServer()
    const definition = defineConnection({ provider: { id: "portal", mcp: "https://acme.example.com/mcp" }, scopes: [] })
    const open = (owner: string) => createConnectionsRuntime({
      definitions: { first: definition, second: definition },
      fetch: server.fetch,
      store: createDatabaseConnectionStore({ db, owner, encryptionKeys: [TEST_KEY] }),
    })
    const actor = "user:owner"
    const runtime = open("one")
    await connect(runtime, "first")
    await connect(runtime, "second")
    await connect(open("two"), "first")
    await client.execute("DELETE FROM vitehub_connection_oauth_refs WHERE namespace = 'connections:one'")
    const keys = async () => (await client.execute("SELECT key FROM vitehub_env_secrets WHERE namespace = 'connections:one' ORDER BY key")).rows.map(row => String(row.key).split("/")[0])
    expect(await keys()).toEqual(["connection", "connection", "connections-client", "connections-server"])
    expect(await open("one").forget({ actor, name: "first" })).toEqual({ confirmed: true })
    expect(await keys()).toEqual(["connection", "connections-client", "connections-server"])
    expect((await runtime.status("second")).status).toBe("connected")
    expect((await open("two").status("first")).status).toBe("connected")
    const pending = await runtime.authorize({ actor, name: "second", redirectUri: REDIRECT + "/other" })
    expect(await runtime.forget({ actor, name: "second" })).toEqual({ confirmed: true })
    expect(await keys()).toEqual([])
    await expect(runtime.complete({ actor, code: "code-2", state: pending.state })).rejects.toBeDefined()
    await connect(runtime, "second")
    expect(await keys()).toEqual(["connection", "connections-client", "connections-server"])
  })

  it("restores shared client references from pending sign-ins and tokens after an upgrade", async () => {
    const { store, client } = openSqliteStore()
    const server = authorizationServer({ secretTtl: 3600 })
    const definition = defineConnection({ provider: { id: "portal", mcp: "https://acme.example.com/mcp" }, scopes: [] })
    const runtime = createConnectionsRuntime({ definitions: { first: definition, second: definition }, fetch: server.fetch, store })
    const actor = "user:owner"
    const pending = await runtime.authorize({ actor, name: "first", redirectUri: REDIRECT })
    await client.execute("DELETE FROM vitehub_connection_oauth_refs")
    await connect(runtime, "second")
    await runtime.forget({ actor, name: "second" })
    await runtime.complete({ actor, code: "code-1", state: pending.state })
    expect(server.tokenRequests.at(-1)?.get("client_secret")).toBe("acme.example.com-client-1-secret")
    await client.execute("DELETE FROM vitehub_connection_oauth_refs")
    await runtime.revoke({ actor, name: "first" })
    await client.execute("DELETE FROM vitehub_connection_oauth_refs")
    await runtime.forget({ actor, name: "first" })
    expect((await client.execute("SELECT key FROM vitehub_env_secrets")).rows).toEqual([])
  })

  it("releases a shared registration after an abandoned sign-in expires", async () => {
    const { store, client } = openSqliteStore()
    const definition = defineConnection({ provider: { id: "portal", mcp: "https://acme.example.com/mcp" }, scopes: [] })
    let now = Date.now()
    const runtime = createConnectionsRuntime({ definitions: { first: definition, second: definition }, fetch: authorizationServer().fetch, now: () => now, store })
    const actor = "user:owner"
    await connect(runtime, "first")
    const pending = await runtime.authorize({ actor, name: "second", redirectUri: REDIRECT })
    now = Date.parse(pending.expiresAt)
    await runtime.forget({ actor, name: "first" })
    expect((await client.execute("SELECT key FROM vitehub_env_secrets")).rows).toEqual([])
  })

  it("keeps a registration reused after the pending sign-in scan", async () => {
    const { store } = openSqliteStore()
    const definition = defineConnection({ provider: { id: "portal", mcp: "https://acme.example.com/mcp" }, scopes: [] })
    let now = Date.now()
    const server = authorizationServer({ secretTtl: 86400 })
    const runtime = createConnectionsRuntime({ definitions: { first: definition, second: definition }, fetch: server.fetch, now: () => now, store })
    const actor = "user:owner"
    await connect(runtime, "first")
    const input = { actor, name: "second", redirectUri: REDIRECT }
    const expired = await runtime.authorize(input)
    now = Date.parse(expired.expiresAt)
    const removal = store.removal!
    const reconcile = removal.reconcile
    let state = ""
    removal.reconcile = (target, time, serverKey) => reconcile(target, time, async (name) => {
      if (!state) state = (await runtime.authorize(input)).state
      return await serverKey(name)
    })
    await runtime.forget({ actor, name: "first" })
    await runtime.complete({ actor, code: "code-2", state })
    expect(server.tokenRequests.at(-1)?.get("client_secret")).toBe("acme.example.com-client-1-secret")
  })

  it("finishes sign-in with a pinned issuer when the client ID resolver returns no ID", async () => {
    const issuer = "https://acme.example.com/api/auth"
    const server = authorizationServer({ issuer })
    const definition = (pinned: string) => defineConnection({
      provider: {
        id: "portal", issuer: pinned, mcp: "https://acme.example.com/mcp", clientId: () => undefined,
        authorizationEndpoint: `${issuer}/oauth2/authorize`, tokenEndpoint: `${issuer}/oauth2/token`,
      },
      scopes: [],
    })
    const store = createStore()
    const runtime = createConnectionsRuntime({ definitions: { portal: definition(issuer) }, fetch: server.fetch, store })
    await connect(runtime, "portal")
    expect(server.tokenRequests[0]?.get("client_id")).toBe("acme.example.com-client-1")
    const input = { actor: "user:owner", name: "portal", redirectUri: REDIRECT, via: "console" } as const
    const { state } = await runtime.authorize(input)
    const moved = createConnectionsRuntime({
      definitions: { portal: definition("https://login.example.org") },
      fetch: server.fetch, store,
    })
    server.log.length = 0
    expect(await moved.pendingSignIn(input)).toBeUndefined()
    await expect(moved.complete({ actor: input.actor, state, code: "code" })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
    expect(server.log).toEqual([])
  })

  it("restores discovery for configured clients without dynamic registrations", async () => {
    const { store, client } = openSqliteStore()
    const definition = defineConnection({ provider: { id: "portal", clientId: "configured", mcp: "https://acme.example.com/mcp" }, scopes: [] })
    const runtime = createConnectionsRuntime({ definitions: { first: definition, second: definition }, fetch: authorizationServer().fetch, store })
    const actor = "user:owner"
    await connect(runtime, "first")
    await runtime.authorize({ actor, name: "second", redirectUri: REDIRECT })
    await client.execute("DELETE FROM vitehub_connection_oauth_refs")
    await runtime.forget({ actor, name: "first" })
    expect((await client.execute("SELECT key FROM vitehub_env_secrets")).rows).toHaveLength(1)
    await client.execute("DELETE FROM vitehub_connection_oauth_refs")
    await runtime.forget({ actor, name: "second" })
    expect((await client.execute("SELECT key FROM vitehub_env_secrets")).rows).toEqual([])
    expect(await runtime.activity({ name: "second" })).toContainEqual(expect.objectContaining({ actor: { kind: "user", id: "owner" }, operation: "forget" }))
  })

  it.each([true, false])("keeps pinned discovery when another runtime omits a live definition (upgrade %s)", async (upgrade) => {
    const { store, client } = openSqliteStore()
    const definition = defineConnection({ provider: { id: "portal", mcp: "https://acme.example.com/mcp" }, scopes: [] })
    const { fetch } = authorizationServer()
    const runtime = createConnectionsRuntime({ definitions: { first: definition, second: definition }, fetch, store })
    await connect(runtime, "first")
    await connect(runtime, "second")
    if (upgrade) await client.execute("DELETE FROM vitehub_connection_oauth_refs")
    const partial = createConnectionsRuntime({ definitions: { first: definition }, fetch, store })
    await partial.forget({ actor: "user:owner", name: "first" })
    expect((await client.execute("SELECT key FROM vitehub_env_secrets WHERE key LIKE 'connections-server/%'")).rows).toHaveLength(1)
    expect(await partial.activity({ name: "first" })).toContainEqual(expect.objectContaining({ operation: "forget", outcome: "succeeded" }))
  })

  it("keeps the active lease through cleanup and reports failed removal", async () => {
    const { store } = openSqliteStore()
    const clock = { value: Date.now() }
    const runtime = runtimeOf(authorizationServer(), store, clock)
    const input = { actor: "user:owner", name: "portal:acme" }
    await connect(runtime, input.name)
    const removal = store.removal!
    let acquired = false
    removal.forget = async (name, revision) => {
      const now = clock.value
      await removal.recoverRevocation(name, now)
      acquired = await store.refreshLeases.claim({ name, owner: "other", revision: revision!, now, expiresAt: now + 1000 }) === "acquired"
      throw new Error("Cleanup failed")
    }
    await expect(runtime.forget(input)).rejects.toBeDefined()
    expect(acquired).toBe(false)
    expect(await runtime.activity({ name: input.name })).not.toContainEqual(expect.objectContaining({ operation: "forget", outcome: "succeeded" }))
  })

  it("forgets an unfinished registration without reporting a remote revocation", async () => {
    const { store, client } = openSqliteStore()
    const runtime = runtimeOf(authorizationServer(), store)
    const input = { actor: "user:owner", name: "portal:acme" }
    await runtime.authorize({ ...input, redirectUri: REDIRECT })
    expect(await runtime.forget(input)).toEqual({ confirmed: false })
    expect((await client.execute("SELECT key FROM vitehub_env_secrets")).rows).toEqual([])
  })

  it("keeps client registrations separate when an issuer path gains a slash", async () => {
    const store = createStore()
    for (const issuer of ["https://acme.example.com/api/auth", "https://acme.example.com/api/auth/"]) {
      const server = authorizationServer({ issuer })
      const runtime = createConnectionsRuntime({
        definitions: { portal: defineConnection({ provider: { id: "portal", issuer, mcp: "https://acme.example.com/mcp" }, scopes: [] }) },
        fetch: server.fetch,
        store,
      })
      await runtime.authorize({ actor: "user:owner", name: "portal", redirectUri: REDIRECT })
      expect(server.registrations).toHaveLength(1)
    }
  })

  it("discards a pending path issuer before discovery when the root is pinned", async () => {
    const server = authorizationServer()
    const store = createStore()
    const open = (issuer?: string) => createConnectionsRuntime({
      definitions: { portal: defineConnection({ provider: { id: "portal", issuer, mcp: "https://acme.example.com/mcp" }, scopes: [] }) },
      fetch: server.fetch, store,
    })
    const input = { actor: "user:owner", name: "portal", redirectUri: REDIRECT, via: "console" } as const
    const { state } = await open().authorize(input)
    server.log.length = 0
    const declared = createConnectionsRuntime({
      definitions: { portal: defineConnection({ provider: { id: "portal", clientId: "portal", authorizationEndpoint: "https://acme.example.com/authorize", tokenEndpoint: "https://acme.example.com/token" }, scopes: [] }) },
      fetch: server.fetch, store,
    })
    expect(await declared.pendingSignIn(input)).toBeUndefined()
    const pinned = open("https://acme.example.com")
    expect(await pinned.pendingSignIn(input)).toBeUndefined()
    await expect(pinned.complete({ actor: input.actor, state, code: "code" })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
    expect(server.log).toEqual([])
    const replacement = await open().authorize(input)
    server.log.length = 0
    await expect(declared.complete({ actor: input.actor, state: replacement.state, code: "code" })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
    expect(server.log).toEqual([])
  })

  it("drops the old refresh token when registration changes", async () => {
    const server = authorizationServer({ secretTtl: 120 })
    const now = { value: Date.now() }
    const store = createStore()
    const runtime = runtimeOf(server, store, now)
    await connect(runtime, "portal:acme")
    now.value += 61_000
    server.tokenResponses.push({ body: { access_token: "next", token_type: "Bearer" } })
    await connect(runtime, "portal:acme")
    expect(server.registrations).toHaveLength(2)
    const stored = await store.secrets.read("connection/portal:acme")
    expect(JSON.parse(stored!.value)).not.toHaveProperty("refreshToken")
  })

  it("does not refresh a discovered path issuer at the origin root", async () => {
    const server = authorizationServer()
    const store = createStore()
    const clock = { value: Date.now() }
    const open = (issuer?: string) => createConnectionsRuntime({
      definitions: { portal: defineConnection({ provider: { id: "portal", issuer, mcp: "https://acme.example.com/mcp" }, scopes: [] }) },
      fetch: server.fetch, now: () => clock.value, store,
    })
    await connect(open(), "portal")
    clock.value += 2 * 3600_000
    server.log.length = 0
    await expect(open("https://acme.example.com").client("portal", { actor: "server" }).fetch("https://acme.example.com/mcp")).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
    expect(server.log).toEqual([])
  })

  it("skips remote revocation when removing an override changes the origin", async () => {
    const server = authorizationServer()
    const store = createStore()
    const open = (revocationEndpoint?: string) => createConnectionsRuntime({
      definitions: { portal: defineConnection({ provider: { id: "portal", mcp: "https://acme.example.com/mcp", revocationEndpoint }, scopes: [] }) },
      fetch: server.fetch, store,
    })
    await connect(open("https://login.example.org/revoke"), "portal")
    await expect(open().revoke({ actor: "user:owner", name: "portal" })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(server.revocations).toEqual([])
  })

  it("registers on the declared issuer for a resource shared by several routes", async () => {
    const issuer = "https://login.example.org/api/auth"
    const resource = "https://acme.example.com"
    const server = authorizationServer({ issuer, resource })
    const store = createStore()
    const open = (expected: string) => createConnectionsRuntime({
      definitions: { portal: defineConnection({ provider: { id: "portal", issuer: expected, mcp: `${resource}/mcp` }, scopes: [] }) },
      fetch: server.fetch,
      store,
    })
    expect((await connect(open(issuer), "portal")).origin).toBe("https://login.example.org")
    expect(server.tokenRequests[0]?.get("resource")).toBe(resource)
    await expect(open(issuer + "/").authorize({ actor: "user:owner", name: "portal", redirectUri: REDIRECT })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(server.registrations).toHaveLength(1)
  })

  it.each(["https://acme.example.com/m", "https://acme.example.com/mcp/sub", "https://other.example.com"])("requires a matching resource path for %s", async (resource) => {
    const server = authorizationServer({ resource })
    await expect(runtimeOf(server, createStore()).authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(server.registrations).toHaveLength(0)
  })

  it("uses the same server after a restart during sign-in", async () => {
    const server = authorizationServer()
    const store = createStore()
    const name = "portal:acme"
    const { state } = await runtimeOf(server, store).authorize({ actor: "user:owner", name, redirectUri: REDIRECT })
    server.log.length = 0
    await runtimeOf(server, store).complete({ actor: "user:owner", code: "code-1", state })
    expect(server.log).toEqual(["POST https://acme.example.com/api/auth/oauth2/token"])
  })

  it.each(["issuer", "token_endpoint", "registration_endpoint", "authorization_endpoint", "revocation_endpoint"])("requires an explicit configuration for a separate %s origin", async (field) => {
    const server = authorizationServer({ separateOrigin: field })
    const runtime = runtimeOf(server, createStore())
    await expect(runtime.authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(server.registrations).toHaveLength(0)
  })

  it("limits the MCP response stream and supplies a deadline", async () => {
    const server = authorizationServer()
    const runtimeStore = createStore()
    const runtime = runtimeOf(server, runtimeStore)
    await connect(runtime, "portal:acme")
    const original = server.fetch
    let deadline: AbortSignal | undefined
    server.fetch = async (input, init) => {
      if (String(input) !== "https://acme.example.com/mcp") return original(input, init)
      deadline = init?.signal ?? undefined
      return new Response(new Uint8Array(8 * 1024 * 1024 + 1))
    }
    const client = runtimeOf(server, runtimeStore).client("portal:acme", {})
    const response = await client.fetch("https://acme.example.com/mcp")
    expect(deadline).toBeDefined()
    await expect(response.arrayBuffer()).rejects.toBeDefined()
  })

  it("replaces a pending Console link when its registered client expires", async () => {
    const now = { value: Date.now() }
    const server = authorizationServer({ now: () => now.value, secretTtl: 120 })
    const runtime = runtimeOf(server, createStore(), now)
    const input = { actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT, via: "console" } as const
    const first = await runtime.authorize(input)
    expect(await runtime.authorize(input)).toEqual(first)

    now.value += 120_000
    expect(await runtime.pendingSignIn(input)).toBeUndefined()
    expect(server.registrations).toHaveLength(1)
    const replacement = await runtime.authorize(input)
    expect(new URL(replacement.url).searchParams.get("client_id")).toBe("acme.example.com-client-2")
    expect(await runtime.authorize(input)).toEqual(replacement)
  })

  it("registers a public client on the first Connect, stores it, and reuses it after a restart", async () => {
    const server = authorizationServer()
    const store = createStore()
    const url = await connect(runtimeOf(server, store), "portal:acme")

    expect(url.origin + url.pathname).toBe("https://acme.example.com/api/auth/oauth2/authorize")
    expect(url.searchParams.get("client_id")).toBe("acme.example.com-client-1")
    expect(url.searchParams.get("resource")).toBe("https://acme.example.com/mcp")
    expect(server.registrations).toEqual([{
      application_type: "web",
      client_name: "app.example.com",
      grant_types: ["authorization_code", "refresh_token"],
      redirect_uris: [REDIRECT],
      response_types: ["code"],
      scope: "openid offline_access",
      token_endpoint_auth_method: "none",
    }])
    expect(server.tokenRequests[0]?.get("client_id")).toBe("acme.example.com-client-1")

    const restarted = await connect(runtimeOf(server, store), "portal:acme")
    expect(restarted.searchParams.get("client_id")).toBe("acme.example.com-client-1")
    expect(server.registrations).toHaveLength(1)
  })

  it("registers one client per authorization server for keyed Connections", async () => {
    const server = authorizationServer()
    const runtime = runtimeOf(server, createStore())
    const acme = await connect(runtime, "portal:acme")
    const globex = await connect(runtime, "portal:globex")

    expect(acme.searchParams.get("client_id")).toBe("acme.example.com-client-1")
    expect(globex.searchParams.get("client_id")).toBe("globex.example.com-client-2")
    expect(server.registrations).toHaveLength(2)
  })

  it("gives concurrent first Connects the same client", async () => {
    const server = authorizationServer()
    const runtime = runtimeOf(server, createStore())
    const [first, second] = await Promise.all([
      runtime.authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT }),
      runtime.authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT }),
    ])
    expect(new URL(first.url).searchParams.get("client_id")).toBe(new URL(second.url).searchParams.get("client_id"))
  })

  it("refreshes and revokes with the client of the grant", async () => {
    const server = authorizationServer()
    const now = { value: Date.parse("2026-11-14T10:00:00.000Z") }
    const runtime = runtimeOf(server, createStore(), now)
    await connect(runtime, "portal:acme")
    now.value += 2 * 3600_000
    server.tokenResponses.push({ body: { access_token: "access-2", expires_in: 3600, token_type: "Bearer" } })

    const response = await runtime.client("portal:acme", { actor: "server" }).fetch("https://acme.example.com/mcp")
    expect(response.status).toBe(404)
    expect(Object.fromEntries(server.tokenRequests[0]!)).toMatchObject({ client_id: "acme.example.com-client-1", grant_type: "authorization_code", resource: "https://acme.example.com/mcp" })
    expect(Object.fromEntries(server.tokenRequests[1]!)).toEqual({ client_id: "acme.example.com-client-1", grant_type: "refresh_token", refresh_token: "refresh-1", resource: "https://acme.example.com/mcp" })
    now.value += 2 * 3600_000
    server.tokenResponses.push({ body: { access_token: "access-3", expires_in: 3600, token_type: "Bearer" } })
    await runtime.client("portal:acme", { actor: "server" }).fetch("https://acme.example.com/mcp")
    expect(server.tokenRequests[2]?.get("client_id")).toBe("acme.example.com-client-1")

    await runtime.revoke({ actor: "user:owner", name: "portal:acme" })
    expect(Object.fromEntries(server.revocations[0]!)).toEqual({ client_id: "acme.example.com-client-1", token: "refresh-1" })
  })

  it("registers again after the authorization server rejects the client", async () => {
    const server = authorizationServer()
    const now = { value: Date.parse("2026-11-14T10:00:00.000Z") }
    const runtime = runtimeOf(server, createStore(), now)
    await connect(runtime, "portal:acme")
    now.value += 2 * 3600_000
    server.tokenResponses.push({ body: { error: "invalid_client" }, status: 401 })

    const error = await runtime.client("portal:acme", { actor: "server" }).fetch("https://acme.example.com/mcp").catch((error: unknown) => error)
    expect(isConnectionError(error, ["CONNECTIONS_NEEDS_RECONNECT"])).toBe(true)
    expect((await runtime.inspect("portal:acme")).status).toBe("reauth_required")

    const reconnected = await connect(runtime, "portal:acme")
    expect(reconnected.searchParams.get("client_id")).toBe("acme.example.com-client-2")
    expect((await runtime.inspect("portal:acme")).status).toBe("connected")
  })

  it("finds the metadata that the MCP endpoint names in its 401 challenge", async () => {
    const server = authorizationServer({ challengeOnly: true })
    const url = await connect(runtimeOf(server, createStore()), "portal:acme")
    expect(url.searchParams.get("client_id")).toBe("acme.example.com-client-1")
    expect(server.log.slice(0, 3)).toEqual(["GET https://acme.example.com/mcp", "GET https://acme.example.com/auth/metadata", "GET https://acme.example.com/.well-known/oauth-authorization-server/api/auth"])
  })

  it("exchanges the code with the client that built the authorization URL, after the registration changed", async () => {
    const server = authorizationServer({ secretTtl: 120 })
    const now = { value: Date.now() }
    const store = createStore()
    const first = await runtimeOf(server, store, now).authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT })
    now.value += 61_000
    const second = await runtimeOf(server, store, now).authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT })
    expect(new URL(second.url).searchParams.get("client_id")).toBe("acme.example.com-client-2")
    await runtimeOf(server, store, now).complete({ actor: "user:owner", code: "code-1", state: first.state })
    expect(server.tokenRequests[0]?.get("client_id")).toBe("acme.example.com-client-1")
  })

  it("fails with a fix when the authorization server does not register clients", async () => {
    const server = authorizationServer({ registration: false })
    const runtime = runtimeOf(server, createStore())
    const error = await runtime.authorize({ actor: "user:owner", name: "portal:acme", redirectUri: REDIRECT }).catch((error: unknown) => error)
    expect(isConnectionError(error, ["CONNECTIONS_INVALID_DEFINITION"])).toBe(true)
    expect(String(error)).toContain("does not offer client registration")
  })

  it("keeps a declared client id and endpoints without discovery", async () => {
    const server = authorizationServer()
    const runtime = createConnectionsRuntime({
      definitions: {
        crm: defineConnection({
          provider: {
            id: "crm",
            authorizationEndpoint: "https://acme.example.com/authorize",
            tokenEndpoint: "https://acme.example.com/token",
            clientId: "static-client",
            mcp: "https://acme.example.com/mcp",
          },
          scopes: [],
        }),
      },
      fetch: server.fetch,
      store: createStore(),
    })
    const { url } = await runtime.authorize({ actor: "user:owner", name: "crm", redirectUri: REDIRECT })
    expect(new URL(url).searchParams.get("client_id")).toBe("static-client")
    expect(new URL(url).searchParams.has("resource")).toBe(false)
    expect(server.log).toEqual([])
  })
})
