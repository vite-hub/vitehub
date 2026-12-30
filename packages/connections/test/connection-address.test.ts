import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, describe, expect, it } from "vitest"

import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { approvalIdOf } from "./helpers.ts"
import { rejection } from "./support/fs.ts"
import { openSqliteStore, TEST_KEY } from "./support/store.ts"

import type { ConnectionsRuntime } from "../src/runtime.ts"
import type { ConnectionStore } from "../src/store.ts"
import type { ConnectionDefinition } from "../src/types.ts"

const REDIRECT = "https://app.example.com/_vitehub/connections/callback"
const postgresUrl = process.env.VITEHUB_TEST_POSTGRES_URL
const owner = "user:owner"

interface Address { api?: string, auth?: string, issuer?: string, mcp?: string }
type Kind = "api-key" | "declared" | "discovered"

const access = { server: { mcpTools: { list: "allow", save: { approve: "version-1" } }, read: true } } as const

const definitions: Record<Kind, (address: Address) => ConnectionDefinition> = {
  "api-key": ({ api, mcp }) => defineConnection({ access: mcp ? access : { server: { read: true } }, provider: apiKey({ mcp, origins: [api!] }) }) as ConnectionDefinition,
  "declared": ({ api, auth, issuer }) => defineConnection({
    access: { server: { read: true, write: "approve" } },
    provider: {
      apis: { rest: { methods: { "items.add": ["POST", "items", true] }, rootUrl: `${api}/` } },
      authorizationEndpoint: `${auth}/authorize`,
      clientId: "client-id",
      id: "example",
      issuer,
      revocationEndpoint: `${auth}/revoke`,
      tokenEndpoint: `${auth}/token`,
    },
    scopes: [],
  }) as ConnectionDefinition,
  "discovered": ({ issuer, mcp }) => defineConnection({ access, provider: { id: "portal", issuer, mcp: mcp! }, scopes: [] }) as ConnectionDefinition,
}

const discovered = { mcp: "https://acme.example.com/mcp" }
const declared = { api: "https://api.example.com", auth: "https://auth.example.com/acme" }
const keyed = { api: "https://api.example.com", mcp: "https://api.example.com/mcp" }

const changes: Array<{ change: string, from: Address, kind: Kind, moved?: string, to: Address }> = [
  { change: "nothing", from: discovered, kind: "discovered", to: discovered },
  { change: "origin", from: discovered, kind: "discovered", moved: "https://other.example.net", to: { mcp: "https://other.example.net/mcp" } },
  { change: "path", from: discovered, kind: "discovered", moved: "https://acme.example.com/other/mcp", to: { mcp: "https://acme.example.com/other/mcp" } },
  { change: "issuer", from: { ...discovered, issuer: "https://login.example.org" }, kind: "discovered", moved: "https://login.example.net", to: { ...discovered, issuer: "https://login.example.net" } },
  { change: "nothing", from: declared, kind: "declared", to: declared },
  { change: "origin", from: declared, kind: "declared", moved: "https://other.example.net", to: { api: "https://other.example.net", auth: "https://other.example.net/acme" } },
  { change: "path", from: declared, kind: "declared", moved: "https://auth.example.com/other", to: { ...declared, auth: "https://auth.example.com/other" } },
  { change: "issuer", from: declared, kind: "declared", moved: "https://login.example.net", to: { ...declared, auth: "https://login.example.net/acme" } },
  { change: "nothing", from: keyed, kind: "api-key", to: keyed },
  { change: "origin", from: keyed, kind: "api-key", moved: "https://other.example.net", to: { api: "https://other.example.net", mcp: "https://other.example.net/mcp" } },
  { change: "path", from: keyed, kind: "api-key", moved: "https://api.example.com/other/mcp", to: { ...keyed, mcp: "https://api.example.com/other/mcp" } },
  { change: "only the port", from: discovered, kind: "discovered", to: { mcp: "https://acme.example.com:443/mcp" } },
  { change: "only the capitals", from: discovered, kind: "discovered", to: { mcp: "https://Acme.example.com/mcp" } },
  { change: "only an issuer added", from: discovered, kind: "discovered", to: { ...discovered, issuer: "https://acme.example.com" } },
  { change: "only the port", from: declared, kind: "declared", to: { api: "https://api.example.com:443", auth: "https://auth.example.com:443/acme" } },
  { change: "only the capitals", from: declared, kind: "declared", to: { api: "https://Api.example.com", auth: "https://Auth.example.com/acme" } },
  { change: "only an issuer added", from: declared, kind: "declared", to: { ...declared, issuer: "https://auth.example.com" } },
  { change: "only a slash after the issuer", from: { ...declared, issuer: "https://auth.example.com" }, kind: "declared", to: { ...declared, issuer: "https://auth.example.com/" } },
  { change: "only the port", from: keyed, kind: "api-key", to: { api: "https://api.example.com:443", mcp: "https://api.example.com:443/mcp" } },
  { change: "only the capitals", from: keyed, kind: "api-key", to: { api: "https://Api.example.com", mcp: "https://Api.example.com/mcp" } },
]

function services() {
  const sent: string[] = []
  const authorization = { issuer: undefined as string | undefined }
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    sent.push(`${init?.method ?? "GET"} ${url.href}`)
    const issuer = authorization.issuer ?? url.origin
    const metadata = "/.well-known/oauth-protected-resource"
    if (url.pathname.startsWith(`${metadata}/`)) return Response.json({ authorization_servers: [issuer], resource: url.origin + url.pathname.slice(metadata.length) })
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({ authorization_endpoint: `${url.origin}/authorize`, issuer: url.origin, registration_endpoint: `${url.origin}/register`, revocation_endpoint: `${url.origin}/revoke`, token_endpoint: `${url.origin}/token` })
    }
    if (url.pathname.endsWith("/register")) return Response.json({ client_id: `${url.hostname}-client`, client_secret: "client-secret" }, { status: 201 })
    if (url.pathname.endsWith("/token")) return Response.json({ access_token: `access-${sent.length}`, expires_in: 3600, refresh_token: `refresh-${sent.length}`, token_type: "Bearer" })
    if (url.pathname.endsWith("/revoke")) return new Response(null, { status: 200 })
    return Response.json({ id: 1, jsonrpc: "2.0", result: { content: [], tools: [] } })
  }
  return { authorization, fetch, sent }
}

const rpc = (method: string, params: object = {}) => ({ body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }), method: "POST" })

async function start(store: ConnectionStore, { from, kind, to }: { from: Address, kind: Kind, to: Address }) {
  const now = { value: Date.parse("2026-12-01T10:00:00.000Z") }
  const server = services()
  const open = (address: Address) => createConnectionsRuntime({ definitions: { portal: definitions[kind](address) }, fetch: server.fetch, now: () => now.value, store })
  const connect = async (runtime: ConnectionsRuntime) => {
    if (kind === "api-key") return await runtime.setKey({ actor: owner, key: "key-value", name: "portal" })
    const { state } = await runtime.authorize({ actor: owner, name: "portal", redirectUri: REDIRECT })
    return await runtime.complete({ actor: owner, code: "code-1", state })
  }
  server.authorization.issuer = from.issuer
  return {
    connect,
    from: open(from),
    origin: from,
    move() {
      server.authorization.issuer = to.issuer
      server.sent.length = 0
      return open(to)
    },
    now,
    sent: server.sent,
    to,
  }
}

type Started = Awaited<ReturnType<typeof start>>

async function ask(runtime: ConnectionsRuntime, { mcp }: Address): Promise<string> {
  const client = runtime.client("portal", {})
  const request = mcp ? client.fetch(mcp, rpc("tools/call", { arguments: {}, name: "save" })) : client.call("rest.items.add", { name: "item" })
  return approvalIdOf(await rejection(request))
}

interface Use {
  kinds: Kind[]
  outcome?: object
  prepare?: (test: Started) => Promise<string> | void
  run: (runtime: ConnectionsRuntime, test: Started, prepared: string) => Promise<unknown>
}

const message = (body: ReturnType<typeof rpc>) => async (runtime: ConnectionsRuntime, { to }: Started) => await runtime.client("portal", {}).fetch(to.mcp!, body)

const uses: Record<string, Use> = {
  "a session opened": { kinds: ["discovered"], run: message(rpc("initialize")) },
  "an API read": { kinds: ["declared", "api-key"], run: async (runtime, { to }) => await runtime.client("portal", {}).fetch(`${to.api}/items`) },
  "the tools listed": { kinds: ["discovered", "api-key"], run: message(rpc("tools/list")) },
  "a tool called": { kinds: ["discovered", "api-key"], run: message(rpc("tools/call", { arguments: {}, name: "list" })) },
  "an expired token refreshed": {
    kinds: ["discovered", "declared"],
    prepare: ({ now }) => { now.value += 3_600_000 },
    run: async (runtime, { to }) => await (to.mcp ? runtime.client("portal", {}).fetch(to.mcp, rpc("tools/list")) : runtime.client("portal", {}).fetch(`${to.api}/items`)),
  },
  "a started sign-in finished": {
    kinds: ["discovered", "declared"],
    outcome: { code: "CONNECTIONS_AUTHORIZATION_EXPIRED" },
    prepare: async ({ from }) => (await from.authorize({ actor: owner, name: "portal", redirectUri: REDIRECT })).state,
    run: async (runtime, _, state) => await runtime.complete({ actor: owner, code: "code-2", state }),
  },
  "a waiting request approved": {
    kinds: ["discovered", "declared", "api-key"],
    outcome: { code: expect.stringMatching(/^CONNECTIONS_(DENIED|NEEDS_RECONNECT|ORIGIN_NOT_ALLOWED)$/) },
    prepare: async ({ from, origin }) => await ask(from, origin),
    run: async (runtime, _, id) => await runtime.approve({ actor: owner, id }),
  },
  "the connection forgotten": {
    kinds: ["discovered", "declared"],
    outcome: { confirmed: false },
    run: async runtime => await runtime.forget({ actor: owner, name: "portal" }),
  },
  "the connection revoked": {
    kinds: ["discovered", "declared"],
    outcome: { code: "CONNECTIONS_PROVIDER_FAILED" },
    run: async runtime => await runtime.revoke({ actor: owner, name: "portal" }),
  },
}

const table = Object.entries(uses).flatMap(([use, { kinds }]) => changes.filter(({ kind }) => kinds.includes(kind)).map(change => ({ ...change, use })))

const client = postgresUrl ? postgres(postgresUrl, { connection: { search_path: "connection_address" }, max: 4, onnotice: () => {} }) : undefined
afterAll(async () => { await client?.end() })

const stores: Array<{ open: () => Promise<ConnectionStore>, skip?: boolean, store: string }> = [
  { open: async () => openSqliteStore().store, store: "SQLite" },
  {
    open: async () => {
      const db = drizzle({ client: client! })
      await db.execute(sql`DROP SCHEMA IF EXISTS connection_address CASCADE`)
      await db.execute(sql`CREATE SCHEMA connection_address`)
      return createDatabaseConnectionStore({ db, encryptionKeys: [TEST_KEY] })
    },
    skip: !postgresUrl,
    store: "Postgres",
  },
]

describe.each(stores)("a connection on $store", { timeout: 60_000 }, ({ open, skip }) => {
  it.skipIf(skip).each(table)("$kind: $use after a change of $change", async ({ use, ...change }) => {
    const { outcome = { code: "CONNECTIONS_NEEDS_RECONNECT" }, prepare, run } = uses[use]!
    const test = await start(await open(), change)
    await test.connect(test.from)
    const prepared = await prepare?.(test) ?? ""
    const runtime = test.move()
    const result = await run(runtime, test, prepared).catch((error: unknown) => error)
    if (!change.moved) {
      expect(result).not.toBeInstanceOf(Error)
      expect(test.sent).not.toEqual([])
      return
    }
    expect(test.sent.filter(line => line.includes(change.moved!)), "sent to the changed address").toEqual([])
    expect(test.sent, "sent anything").toEqual([])
    expect(result).toMatchObject(outcome)
  })
})

it("keeps a sign-in whose discovered issuer gains a slash", async () => {
  const from = { ...discovered, issuer: "https://login.example.org" }
  const test = await start(openSqliteStore().store, { from, kind: "discovered", to: { ...from, issuer: "https://login.example.org/" } })
  await test.connect(test.from)
  test.now.value += 3_600_000
  await expect(message(rpc("tools/list"))(test.move(), test)).resolves.toMatchObject({ status: 200 })
})

it("does not reuse a discovered OAuth token as an API key at the same endpoint", async () => {
  const { store } = openSqliteStore()
  const test = await start(store, { from: discovered, kind: "discovered", to: discovered })
  await test.connect(test.from)
  const portal = definitions["api-key"]({ ...discovered, api: new URL(discovered.mcp).origin })
  const runtime = createConnectionsRuntime({ definitions: { portal }, store, now: () => test.now.value, fetch: services().fetch })
  await expect(message(rpc("tools/list"))(runtime, test)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
})

it("requires a new key for an MCP endpoint added on the existing API origin", async () => {
  const test = await start(openSqliteStore().store, { from: { api: keyed.api }, kind: "api-key", to: keyed })
  await test.connect(test.from)
  const moved = test.move()
  await expect(message(rpc("tools/list"))(moved, test)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.sent).toEqual([])
  await expect(moved.client("portal", {}).fetch(`${keyed.api}/items`)).resolves.toMatchObject({ status: 200 })
})
