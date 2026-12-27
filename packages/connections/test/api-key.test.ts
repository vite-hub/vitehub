import { describe, expect, it, onTestFinished } from "vitest"
import { agentEnvAccess } from "../../env/test/agent-access.ts"

import { apiKey, isValidApiKeyProvider } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { createTestRuntime } from "./helpers.ts"
import { createCliHarness, createTestHandler, postAction } from "./support/http.ts"
import { API_ITEMS_URL, apiKeyRuntime } from "./support/runtime.ts"

import type { ConnectionApiKeyProvider, ConnectionDefinition } from "../src/types.ts"

const KEY = "sk_live_secret_key_1"

interface ItemsApi {
  "items.list": { method: "GET", body: never, params: object, response: { items: string[] } }
  "items.create": { method: "POST", body: { name: string }, params: object, response: { id: string } }
}

const harness = (provider?: ConnectionApiKeyProvider, access?: ConnectionDefinition["access"]) => apiKeyRuntime(provider, { access })

describe("apiKey()", () => {
  it("returns false for malformed validator input", () => {
    expect(isValidApiKeyProvider(null as never)).toBe(false)
    expect(isValidApiKeyProvider({ header: "authorization", origins: null as never })).toBe(false)
    expect(isValidApiKeyProvider({ header: "authorization", origins: Array.from({ length: 1 }) })).toBe(false)
    Array.prototype[0] = "https://api.example.com"
    onTestFinished(() => { delete Array.prototype[0] })
    expect(isValidApiKeyProvider({ header: "authorization", origins: Array.from({ length: 1 }) })).toBe(false)
    delete Array.prototype[0]
    const overriddenEvery = ["http://api.example.com"]
    Object.defineProperty(overriddenEvery, "every", { value: () => true })
    expect(isValidApiKeyProvider({ header: "authorization", origins: overriddenEvery })).toBe(false)
    const hugeSparse: string[] = []
    hugeSparse.length = 0xffffffff
    expect(isValidApiKeyProvider({ header: "authorization", origins: hugeSparse })).toBe(false)
    const hiddenOrigin = new Proxy(["http://api.example.com"], {
      ownKeys: () => ["length"],
      get: (target, key) => key === "length" ? 0 : Reflect.get(target, key),
    })
    expect(isValidApiKeyProvider({ header: "authorization", origins: hiddenOrigin })).toBe(false)
  })

  it("defaults to a Bearer authorization header", () => {
    expect(apiKey({ origins: ["https://API.example.com:443"] })).toMatchObject({ header: "authorization", id: "api-key", kind: "api-key", origins: ["https://api.example.com"], scheme: "Bearer" })
    expect(apiKey({ header: "X-Api-Key", origins: ["http://localhost:8787"] })).toMatchObject({ header: "x-api-key", origins: ["http://localhost:8787"] })
    expect(apiKey({ origins: ["https://api.example.com"], scheme: "" })).not.toHaveProperty("scheme")
  })

  it.each([
    { origins: [] },
    { origins: ["http://api.example.com"] },
    { origins: ["https://api.example.com/v1"] },
    { origins: ["https://user:pass@api.example.com"] },
    { header: "bad header", origins: ["https://api.example.com"] },
    { origins: ["https://api.example.com"], scheme: "Bad Scheme" },
    { id: "has space", origins: ["https://api.example.com"] },
    { apis: { items: { methods: {}, rootUrl: "http://api.example.com" } }, origins: ["https://api.example.com"] },
    { apis: { items: { methods: {}, rootUrl: "https://api.example.com/v1" } }, origins: ["https://api.example.com"] },
    { mcp: "http://mcp.example.com/mcp", origins: ["https://api.example.com"] },
    { mcp: "https://user:pass@mcp.example.com/mcp", origins: ["https://api.example.com"] },
    { mcp: "https://mcp.example.com/mcp?key=1", origins: ["https://api.example.com"] },
    { mcp: "https://mcp.example.com/mcp#tools", origins: ["https://api.example.com"] },
    { mcp: "not a url", origins: ["https://api.example.com"] },
  ])("rejects an unsafe provider (%o)", (options) => {
    expect(() => apiKey(options)).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_PROVIDER" }))
  })

  it("rejects scopes and hand-written providers that would send the key over plain HTTP", () => {
    // @ts-expect-error API keys have no scopes.
    expect(() => defineConnection({ provider: apiKey({ origins: ["https://api.example.com"] }), scopes: ["read"] })).toThrow()
    expect(() => defineConnection({ provider: { apis: {}, header: "authorization", id: "plain", kind: "api-key", origins: ["http://api.example.com"] } })).toThrow()
  })
})

describe("API key Connections", () => {
  it("sends the key to the provider mcp endpoint and reports it", async () => {
    const test = harness(apiKey({ mcp: "https://mcp.example.com/mcp", origins: ["https://api.example.com"] }), { server: { read: true, write: ["fetch"] } })
    expect(await test.runtime.inspect("executor")).toMatchObject({ mcp: "https://mcp.example.com/mcp" })
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })

    await test.runtime.client("executor", {}).fetch("https://mcp.example.com/mcp", { body: "{}", method: "POST" })
    expect(test.calls.at(-1)).toMatchObject({ body: "{}", method: "POST", url: "https://mcp.example.com/mcp" })
    expect(test.calls.at(-1)!.headers.get("authorization")).toBe(`Bearer ${KEY}`)
    expect(apiKey({ mcp: "http://127.0.0.1:8787/mcp", origins: ["https://api.example.com"] })).toMatchObject({ mcp: "http://127.0.0.1:8787/mcp" })
    expect(apiKey({ origins: ["https://api.example.com"] })).not.toHaveProperty("mcp")
  })

  it("stores a key, sends it only in the provider header, and never returns it", async () => {
    const test = harness(apiKey({ header: "x-api-key", origins: ["https://api.example.com"] }))
    expect(await test.runtime.inspect("executor")).toMatchObject({ credential: "api-key", scopes: { declared: [], missing: [] }, status: "disconnected" })
    const connection = await test.runtime.setKey({ actor: "user:ada", key: KEY, name: "executor" })
    expect(connection).toMatchObject({ credential: "api-key", status: "connected" })
    expect(JSON.stringify(connection)).not.toContain(KEY)

    const response = await test.runtime.client("executor", {}).fetch(API_ITEMS_URL, { headers: { "X-Api-Key": "caller-value", authorization: "Bearer caller" } })
    expect(response.status).toBe(200)
    expect(test.calls.at(-1)!.headers.get("x-api-key")).toBe(KEY)
    expect(test.calls.at(-1)!.headers.get("authorization")).toBeNull()
    await expect(test.runtime.client("executor", {}).fetch("https://other.example.com/items")).rejects.toMatchObject({ code: "CONNECTIONS_ORIGIN_NOT_ALLOWED" })
    expect(test.calls).toHaveLength(1)
    const activity = await test.runtime.activity({ name: "executor" })
    expect(activity.map(entry => entry.action)).toEqual(expect.arrayContaining(["replace", "use"]))
    expect(JSON.stringify(activity)).not.toContain(KEY)
  })

  it("quarantines a key when its state cannot be persisted", async () => {
    const test = harness()
    const putForToken = test.store.state.putForToken
    let failures = 1
    test.store.state.putForToken = async (...args) => {
      if (failures--) throw new Error("state unavailable")
      return putForToken(...args)
    }
    await expect(test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })).rejects.toThrow("state unavailable")
    expect(await test.runtime.inspect("executor")).toMatchObject({ status: "reauth_required" })
  })

  it("retains the mutation lease when post-persistence inspection fails", async () => {
    const test = harness()
    const get = test.store.state.get
    let calls = 0
    test.store.state.get = async name => {
      if (++calls === 1) throw new Error("state inspection unavailable")
      return get(name)
    }
    await expect(test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })).rejects.toThrow("state inspection unavailable")
    test.store.state.get = get
    const stored = await test.store.secrets.inspect("connection/executor")
    expect(stored?.revision).toBeTruthy()
    expect(await test.store.refreshLeases.claim({ expiresAt: Date.now() + 60_000, name: "executor", now: Date.now(), owner: "other", revision: stored!.revision })).toBe("busy")
    expect(await test.runtime.inspect("executor")).toMatchObject({ status: "reauth_required" })
  })

  it("calls typed catalog methods with the scheme and key", async () => {
    const provider = apiKey<{ items: ItemsApi }>({
      apis: { items: { methods: { "items.create": ["POST", "v1/items", true], "items.list": ["GET", "v1/items", false] }, rootUrl: "https://api.example.com/" } },
      origins: ["https://api.example.com"],
      scheme: "Token",
    })
    const test = harness(provider)
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })
    expect(await test.runtime.client("executor", {}).call("items.items.list")).toEqual({ items: ["a"] })
    expect(test.calls.at(-1)!.headers.get("authorization")).toBe(`Token ${KEY}`)
    expect((await test.runtime.inspect("executor")).actions.map(action => action.id)).toEqual(["items.items.create", "items.items.list"])
  })

  it("does not refresh or quarantine a key that the provider rejects", async () => {
    const test = harness()
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })
    test.routes.set(API_ITEMS_URL, () => new Response(null, { status: 401 }))
    expect((await test.runtime.client("executor", {}).fetch(API_ITEMS_URL)).status).toBe(401)
    expect(test.calls).toHaveLength(1)
    expect((await test.runtime.inspect("executor")).status).toBe("connected")
  })

  it("removes the key when a redirect leaves the first origin", async () => {
    const test = harness(apiKey({ header: "x-api-key", origins: ["https://api.example.com"] }))
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })
    test.routes.set("https://api.example.com/start", () => new Response(null, { headers: { location: "/next" }, status: 307 }))
    test.routes.set("https://api.example.com/next", () => new Response(null, { headers: { location: "https://evil.example.net/steal" }, status: 302 }))
    test.routes.set("https://evil.example.net/steal", () => new Response(null, { headers: { location: "https://api.example.com/back" }, status: 302 }))
    const response = await test.runtime.client("executor", {}).fetch("https://api.example.com/start", { headers: { cookie: "session=secret" } })
    expect(response.status).toBe(200)
    expect(test.calls.map(call => [call.url, call.headers.get("x-api-key"), call.headers.get("cookie"), call.redirect])).toEqual([
      ["https://api.example.com/start", KEY, "session=secret", "manual"],
      ["https://api.example.com/next", KEY, "session=secret", "manual"],
      ["https://evil.example.net/steal", null, null, "manual"],
      ["https://api.example.com/back", null, null, "manual"],
    ])
  })

  it("verifies a key before storing it", async () => {
    const seen: string[] = []
    const test = harness(apiKey({
      origins: ["https://api.example.com"],
      verify: async (key, context) => {
        seen.push(key)
        const response = await context.fetch("https://api.example.com/me", { headers: { authorization: `Bearer ${key}` }, signal: context.signal })
        return response.ok && key === KEY ? { account: { email: "ada@example.com", id: "acct_1" } } : false
      },
    }))
    await expect(test.runtime.setKey({ actor: "user:owner", key: "wrong-key", name: "executor" })).rejects.toMatchObject({ code: "CONNECTIONS_KEY_REJECTED" })
    expect((await test.runtime.inspect("executor")).status).toBe("disconnected")
    expect(await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })).toMatchObject({ account: { email: "ada@example.com", id: "acct_1" }, status: "connected" })
    expect(seen).toEqual(["wrong-key", KEY])
  })

  it("hides verify failures that could contain the key", async () => {
    const throwing = harness(apiKey({ origins: ["https://api.example.com"], verify: async key => { throw new Error(`bad ${key}`) } }))
    const error = await throwing.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" }).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(String(error)).not.toContain(KEY)
    const invalid = harness(apiKey({ origins: ["https://api.example.com"], verify: (async () => "yes") as unknown as () => Promise<boolean> }))
    await expect(invalid.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_DEFINITION" })
  })

  it.each(["", "has space", "line\nbreak", "k".repeat(8193)])("rejects a key that is not a header value (%j)", async (key) => {
    await expect(harness().runtime.setKey({ actor: "user:owner", key, name: "executor" })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_REQUEST" })
  })

  it("keeps OAuth and API key flows separate", async () => {
    const test = harness()
    await expect(test.runtime.authorize({ actor: "user:owner", name: "executor", redirectUri: "http://127.0.0.1:8976/callback" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
    await expect(createTestRuntime().runtime.setKey({ actor: "user:owner", key: KEY, name: "mail" })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_REQUEST" })
  })

  it("revokes by deleting the stored key", async () => {
    const test = harness()
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })
    expect(await test.runtime.revoke({ actor: "user:owner", name: "executor" })).toMatchObject({ status: "revoked" })
    expect(test.calls).toHaveLength(0)
    await expect(test.runtime.client("executor", {}).fetch(API_ITEMS_URL)).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
    expect(await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })).toMatchObject({ status: "connected" })
  })

  it("applies access rules and replays approved writes with the current key", async () => {
    const test = harness(apiKey({ origins: ["https://api.example.com"] }), { "agent:support": { read: true, write: ["fetch"] } })
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })
    const agent = test.runtime.client("executor", { access: agentEnvAccess({ name: "support" }) })
    const error = await agent.fetch(API_ITEMS_URL, { body: "{}", method: "POST" }).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
    await expect(test.runtime.client("executor", { actor: "server" }).fetch(API_ITEMS_URL)).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
    const [approval] = (await test.runtime.approvals({ name: "executor", status: "pending" })).approvals
    expect(await test.runtime.approve({ actor: "user:owner", id: approval!.id })).toMatchObject({ approval: { status: "executed" }, result: { status: 200 } })
    expect(test.calls.at(-1)).toMatchObject({ body: "{}", method: "POST", url: API_ITEMS_URL })
    expect(test.calls.at(-1)!.headers.get("authorization")).toBe(`Bearer ${KEY}`)
  })

  it("skips writes in dry run", async () => {
    const test = harness(apiKey({ origins: ["https://api.example.com"] }), { server: { read: true, write: ["fetch"] } })
    await test.runtime.setKey({ actor: "user:owner", key: KEY, name: "executor" })
    const effects: unknown[] = []
    const response = await test.runtime.client("executor", { dryRun: true, onEffect: effect => effects.push(effect) }).fetch(API_ITEMS_URL, { method: "DELETE" })
    expect(response.status).toBe(204)
    expect(effects).toEqual([expect.objectContaining({ kind: "fetch", skipped: "dry-run" })])
    expect(test.calls).toHaveLength(0)
  })
})

describe("API key management", () => {
  function cli(test = harness(), stdin: AsyncIterable<string> & { isTTY?: boolean } = (async function* () { yield `${KEY}\n` })()) {
    const runner = createCliHarness({ actor: () => "user:ada", runtime: test.runtime, stdin })
    return { output: runner.output, requests: runner.requests, run: (args: string[]) => runner.run("set-key", args) }
  }

  it("sets the key through the management route", async () => {
    const test = harness()
    const { handler } = createTestHandler({ actor: () => "user:ada", runtime: () => test.runtime })
    const response = await handler.fetch(postAction({ action: "set-key", key: KEY, name: "executor" }))
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(JSON.parse(body)).toMatchObject({ connection: { credential: "api-key", status: "connected" } })
    expect(body).not.toContain(KEY)
  })

  it("reads the key from stdin and refuses redirects", async () => {
    const harnessCli = cli()
    expect(await harnessCli.run(["executor", "--json"])).toBe(0)
    expect(JSON.parse(harnessCli.output.stdout)).toMatchObject({ credential: "api-key", status: "connected" })
    expect(harnessCli.requests[0]).toMatchObject({ redirect: "error" })
    expect(harnessCli.output.stdout + harnessCli.output.stderr).not.toContain(KEY)
  })

  it("refuses a terminal, an empty key, and a remote plain HTTP app", async () => {
    const terminal = cli(harness(), Object.assign((async function* () {})(), { isTTY: true }))
    expect(await terminal.run(["executor"])).toBe(1)
    expect(terminal.output.stderr).toContain("Pipe the key on stdin")
    const empty = cli(harness(), (async function* () { yield "\n" })())
    expect(await empty.run(["executor"])).toBe(1)
    expect(empty.output.stderr).toContain("empty")
    const remote = cli()
    expect(await remote.run(["executor", "--url", "http://app.example.com"])).toBe(1)
    expect(remote.output.stderr).toContain("only over HTTPS")
    expect(remote.requests).toHaveLength(0)
  })
})
