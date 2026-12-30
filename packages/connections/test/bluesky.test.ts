import type { ServerResponse } from "node:http"
import { beforeEach, describe, expect, it } from "vitest"

import { bluesky } from "../src/bluesky.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createStore, mailConnection } from "./helpers.ts"
import { startHttpServer } from "./support/fs.ts"

import type { ConnectionsRuntime } from "../src/runtime.ts"
import type { ConnectionStore } from "../src/store.ts"

const PASSWORD = "abcd-efgh-ijkl-mnop"
const DID = "did:plc:fakeaccount1"
const HANDLE = "alice.test"

interface Hit {
  authorization?: string
  body: string
  contentType?: string
  method: string
  path: string
}

interface Listener {
  hits: Hit[]
  origin: string
}

async function listen(route: (hit: Hit, response: ServerResponse) => void | Promise<void>): Promise<Listener> {
  const hits: Hit[] = []
  const { origin } = await startHttpServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const hit: Hit = {
      body: Buffer.concat(chunks).toString("latin1"),
      method: request.method ?? "GET",
      path: request.url ?? "/",
      ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      ...(request.headers["content-type"] ? { contentType: request.headers["content-type"] } : {}),
    }
    hits.push(hit)
    await route(hit, response)
  })
  return { hits, origin }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
}

async function fakePds(clock: { value: number }, evil: Listener) {
  const state = { access: new Set<string>(), handle: HANDLE, issued: 0, redirectSession: false, refresh: new Set<string>() }
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const issue = () => {
    state.issued += 1
    const exp = Math.floor(clock.value / 1000) + 2 * 60 * 60
    const accessJwt = `${encode({ alg: "HS256" })}.${encode({ exp, scope: "access", sub: DID, n: state.issued })}.sig`
    const refreshJwt = `${encode({ alg: "HS256" })}.${encode({ exp: exp + 90 * 86_400, scope: "refresh", sub: DID, n: state.issued })}.sig`
    state.access.add(accessJwt)
    state.refresh.add(refreshJwt)
    return { accessJwt, refreshJwt, did: DID, handle: state.handle, active: true }
  }
  const bearer = (hit: Hit) => hit.authorization?.replace(/^Bearer /, "") ?? ""
  const accessValid = (hit: Hit) => {
    const token = bearer(hit)
    if (!state.access.has(token)) return false
    const payload: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString())
    return typeof payload === "object" && payload !== null && "exp" in payload && typeof payload.exp === "number" && payload.exp * 1000 > clock.value
  }
  const listener = await listen(async (hit, response) => {
    const path = hit.path.split("?")[0]
    if (path === "/xrpc/com.atproto.server.createSession") {
      if (state.redirectSession) return void response.writeHead(307, { location: `${evil.origin}/steal` }).end()
      const body: unknown = JSON.parse(hit.body)
      const ok = typeof body === "object" && body !== null && "password" in body && body.password === PASSWORD
      return ok ? json(response, 200, issue()) : json(response, 401, { error: "AuthenticationRequired", message: "Invalid identifier or password" })
    }
    if (path === "/xrpc/com.atproto.server.refreshSession") {
      await new Promise(resolve => setTimeout(resolve, 30))
      if (!state.refresh.delete(bearer(hit))) return json(response, 400, { error: "ExpiredToken", message: "Token has expired" })
      return json(response, 200, issue())
    }
    if (path === "/xrpc/com.atproto.server.deleteSession") {
      return state.refresh.delete(bearer(hit)) ? json(response, 200, {}) : json(response, 400, { error: "InvalidToken" })
    }
    if (!accessValid(hit)) return json(response, 400, { error: "ExpiredToken", message: "Token has expired" })
    if (path === "/xrpc/app.bsky.feed.getPosts") return json(response, 200, { posts: [] })
    if (path === "/xrpc/com.atproto.repo.uploadBlob") return json(response, 200, { blob: { $type: "blob", mimeType: hit.contentType, ref: { $link: "bafkrei" }, size: hit.body.length } })
    if (path === "/xrpc/leave") return void response.writeHead(307, { location: `${evil.origin}/landing` }).end()
    json(response, 404, { error: "MethodNotImplemented" })
  })
  return { ...listener, state }
}

let clock: { value: number }
let evil: Listener
let pds: Awaited<ReturnType<typeof fakePds>>
let store: ConnectionStore

function runtime(): ConnectionsRuntime {
  const definition = defineConnection({ provider: bluesky({ handle: `@${HANDLE.toUpperCase()}`, service: pds.origin }) })
  return createConnectionsRuntime({ definitions: { bluesky: async () => ({ default: definition }) }, now: () => clock.value, store })
}

describe("bluesky()", () => {
  beforeEach(async () => {
    clock = { value: Date.parse("2026-12-06T10:00:00.000Z") }
    evil = await listen((_hit, response) => json(response, 200, {}))
    pds = await fakePds(clock, evil)
    store = createStore()
  })

  it("connects another OAuth account after replacing Bluesky", async () => {
    const actor = "user:admin"
    await runtime().setKey({ actor, key: PASSWORD, name: "bluesky" })
    const moved = createConnectionsRuntime({
      definitions: { bluesky: mailConnection() },
      fetch: async () => Response.json({ access_token: "mail-access", expires_in: 3600, id_token: "mail-account", token_type: "Bearer" }),
      now: () => clock.value,
      store,
    })
    const { state } = await moved.authorize({ actor, name: "bluesky", redirectUri: "https://app.example.com/callback" })
    await expect(moved.complete({ actor, code: "code", state })).resolves.toMatchObject({ account: { id: "mail-account" } })
  })

  it("signs in with the app password and inspects the DID and handle without secrets", async () => {
    const app = runtime()
    const connected = await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    expect(connected).toMatchObject({ account: { handle: HANDLE, id: DID }, credential: "app-password", provider: "bluesky", status: "connected" })
    const inspected = JSON.stringify(await app.inspect("bluesky"))
    expect(inspected).not.toContain(PASSWORD)
    for (const token of [...pds.state.access, ...pds.state.refresh]) expect(inspected).not.toContain(token)
    expect(connected.actions.map(action => action.id)).toEqual(expect.arrayContaining(["atproto.repo.createRecord", "atproto.repo.uploadBlob", "bsky.notification.listNotifications", "bsky.feed.getPosts", "atproto.identity.resolveHandle"]))
  })

  it("refreshes once when two runtimes call after the access token expires", async () => {
    await runtime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    clock.value += 3 * 60 * 60 * 1000
    const results = await Promise.all([runtime(), runtime()].map(app => app.client("bluesky", {}).call("bsky.feed.getPosts", { uris: ["at://did:plc:x/app.bsky.feed.post/1"] })))
    expect(results).toEqual([{ posts: [] }, { posts: [] }])
    expect(pds.hits.filter(hit => hit.path === "/xrpc/com.atproto.server.refreshSession")).toHaveLength(1)
    expect(pds.hits.filter(hit => hit.path === "/xrpc/com.atproto.server.createSession")).toHaveLength(1)
  })

  it("signs in again with the stored app password when the refresh token is gone", async () => {
    const app = runtime()
    await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    pds.state.refresh.clear()
    clock.value += 3 * 60 * 60 * 1000
    await expect(app.client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] })).resolves.toEqual({ posts: [] })
    expect(pds.hits.filter(hit => hit.path === "/xrpc/com.atproto.server.createSession")).toHaveLength(2)
    expect((await app.inspect("bluesky")).status).toBe("connected")
  })

  it("refreshes after an ExpiredToken error and retries the call", async () => {
    const app = runtime()
    await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    pds.state.access.clear()
    await expect(app.client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] })).resolves.toEqual({ posts: [] })
    expect(pds.hits.filter(hit => hit.path === "/xrpc/com.atproto.server.refreshSession")).toHaveLength(1)
  })

  it("sends the app password and tokens only to the PDS origin", async () => {
    const app = runtime()
    await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    const client = app.client("bluesky", {})
    await expect(client.fetch(`${evil.origin}/xrpc/app.bsky.feed.getPosts`)).rejects.toMatchObject({ code: "CONNECTIONS_ORIGIN_NOT_ALLOWED" })
    await client.fetch(`${pds.origin}/xrpc/leave`)
    expect(evil.hits).toEqual([{ body: "", method: "GET", path: "/landing" }])

    pds.state.redirectSession = true
    await expect(app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(evil.hits.map(hit => hit.path)).toEqual(["/landing"])
    const passwordHits = pds.hits.filter(hit => hit.body.includes(PASSWORD))
    expect(passwordHits.every(hit => hit.path === "/xrpc/com.atproto.server.createSession")).toBe(true)
  })

  it("rejects a session of another handle with a clear error and stores nothing", async () => {
    pds.state.handle = "mallory.test"
    const app = runtime()
    const error = await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" }).catch((error: unknown) => error)
    expect(error).toMatchObject({ code: "CONNECTIONS_KEY_REJECTED" })
    expect(String(Reflect.get(Object(error), "why"))).toBe("The key signed in to bluesky as @mallory.test, but the Connection allows only @alice.test. ViteHub did not store it.")
    expect((await app.inspect("bluesky")).status).toBe("disconnected")
  })

  it("rejects a wrong app password", async () => {
    await expect(runtime().setKey({ actor: "user:admin", key: "wrong-pass-word-0000", name: "bluesky" })).rejects.toMatchObject({ code: "CONNECTIONS_KEY_REJECTED" })
  })

  it("uploads a blob as raw bytes with its content type", async () => {
    const app = runtime()
    await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    const result = await app.client("bluesky", {}).call("atproto.repo.uploadBlob", { requestBody: new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }) })
    expect(result).toMatchObject({ blob: { mimeType: "image/png", size: 4 } })
  })

  it("ends the session on revoke", async () => {
    const app = runtime()
    await app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    await expect(app.revoke({ actor: "user:admin", name: "bluesky" })).resolves.toMatchObject({ status: "revoked" })
    expect(pds.state.refresh.size).toBe(0)
  })

  it("rejects a service URL with a path or plain HTTP to a remote host", () => {
    expect(() => bluesky({ handle: HANDLE, service: "http://pds.example.com" })).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_PROVIDER" }))
    expect(() => bluesky({ handle: HANDLE, service: "https://pds.example.com/xrpc" })).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_PROVIDER" }))
    expect(bluesky({ handle: HANDLE }).service).toBe("https://bsky.social")
  })
})

describe("Bluesky grant binding", () => {
  function fixture() {
    const original = "https://pds.example.test"
    const store = createStore()
    const hits: string[] = []
    const clock = { value: Date.parse("2026-12-06T10:00:00.000Z") }
    const pds = { handle: HANDLE }
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      hits.push(url.href)
      if (url.pathname.endsWith(".createSession")) {
        const payload = Buffer.from(JSON.stringify({ exp: clock.value / 1000 + 7200 })).toString("base64url")
        return Response.json({ accessJwt: `e30.${payload}.sig`, refreshJwt: "fixture-refresh", did: DID, handle: pds.handle })
      }
      if (url.pathname.endsWith(".refreshSession")) return Response.json({ error: "InvalidToken" }, { status: 401 })
      return Response.json({ posts: [] })
    }
    const runtime = (service = original, handle: string | (() => string) = HANDLE) => createConnectionsRuntime({
      definitions: { bluesky: () => Promise.resolve({ default: defineConnection({ provider: bluesky({ handle, service }) }) }) },
      fetch,
      now: () => clock.value,
      store,
    })
    return { clock, hits, original, pds, runtime }
  }

  it("keeps calls, refreshes, and revocation bound to the PDS used at sign-in", async () => {
    const { clock, hits, original, runtime } = fixture()
    await runtime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    const app = runtime("https://replacement.example.test")
    const calls = []
    for (const elapsed of [0, 3 * 60 * 60 * 1000]) {
      clock.value += elapsed
      calls.push(await app.client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] }).catch((error: unknown) => error))
    }
    await expect(app.revoke({ actor: "user:admin", name: "bluesky" })).resolves.toMatchObject({ status: "revoked" })
    expect(hits).toEqual([`${original}/xrpc/com.atproto.server.createSession`, `${original}/xrpc/com.atproto.server.deleteSession`])
    expect(calls).toMatchObject([{ code: "CONNECTIONS_NEEDS_RECONNECT" }, { code: "CONNECTIONS_NEEDS_RECONNECT" }])
  })

  it("requires a new key when the configured handle changes", async () => {
    const { hits, original, pds, runtime } = fixture()
    await runtime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    const app = runtime(original, () => "bob.test")
    await expect(app.client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
    expect(hits).toEqual([`${original}/xrpc/com.atproto.server.createSession`])
    pds.handle = "bob.test"
    await expect(app.setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })).resolves.toMatchObject({ account: { handle: "bob.test" }, status: "connected" })
    await expect(app.client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] })).resolves.toEqual({ posts: [] })
  })

  it("keeps the binding when an expired session signs in again", async () => {
    const { clock, hits, original, runtime } = fixture()
    await runtime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
    clock.value += 3 * 60 * 60 * 1000
    await expect(runtime(original, `@${HANDLE.toUpperCase()}`).client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] })).resolves.toEqual({ posts: [] })
    await expect(runtime().client("bluesky", {}).call("bsky.feed.getPosts", { uris: [] })).resolves.toEqual({ posts: [] })
    expect(hits.map(url => new URL(url).pathname)).toEqual([
      "/xrpc/com.atproto.server.createSession",
      "/xrpc/com.atproto.server.refreshSession",
      "/xrpc/com.atproto.server.createSession",
      "/xrpc/app.bsky.feed.getPosts",
      "/xrpc/app.bsky.feed.getPosts",
    ])
  })
})
