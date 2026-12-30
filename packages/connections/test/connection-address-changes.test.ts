import { expect, it } from "vitest"

import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { mailConnection, testProvider } from "./helpers.ts"
import { apiKeyRuntime, connectMail, MAIL_LABELS_URL, runtimeWith } from "./support/runtime.ts"

import type { TestProvider, TestRuntime } from "./helpers.ts"

const actor = "user:owner"
const redirectUri = "https://app.example.com/_vitehub/connections/callback"
const movedToken = "https://login.example.net/token"

function open(test: TestRuntime, provider: Partial<TestProvider> = {}) {
  return runtimeWith(test, { definition: { ...mailConnection(), provider: { ...testProvider(), ...provider } as TestProvider } })
}

const read = (runtime: ReturnType<typeof open>, url = MAIL_LABELS_URL) => runtime.client("mail", {}).fetch(url)

async function storedToken(test: Pick<TestRuntime, "store">, name = "mail") {
  const stored = await test.store.secrets.read(`connection/${name}`)
  return { revision: stored!.revision!, token: JSON.parse(stored!.value) }
}

async function dropAddress(test: Pick<TestRuntime, "store">, name = "mail") {
  const { revision, token: { address: _, ...token } } = await storedToken(test, name)
  await test.store.secrets.replace({ expectedRevision: revision, key: `connection/${name}`, value: JSON.stringify(token) })
}

it("connects at the new address with another account and keeps nothing of the earlier sign-in", async () => {
  const test = await connectMail()
  const fetch: typeof globalThis.fetch = async (input, init) => String(input) === movedToken
    ? Response.json({ access_token: "moved-access", expires_in: 3600, id_token: "account-2", token_type: "Bearer" })
    : await test.provider.fetch(input, init)
  const moved = runtimeWith(test, { definition: { ...mailConnection(), provider: { ...testProvider(), tokenEndpoint: movedToken } }, fetch })
  await expect(read(moved)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT", why: expect.stringContaining("address of Connection \"mail\" changed") })
  const { state } = await moved.authorize({ actor, name: "mail", redirectUri })
  await expect(moved.complete({ actor, code: "code-2", state })).resolves.toMatchObject({ account: { id: "account-2" }, status: "connected" })
  test.provider.valid.add("moved-access")
  await expect(read(moved)).resolves.toMatchObject({ status: 200 })
  expect((await storedToken(test)).token).not.toHaveProperty("refreshToken")
})

it("does not refresh or inherit a grant from another declared client", async () => {
  const test = await connectMail()
  const changed = open(test, { clientId: "another-client" })
  test.now.value += 3_600_000
  const before = test.provider.calls.length
  await expect(read(changed)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
  const { state } = await changed.authorize({ actor, name: "mail", redirectUri })
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, token_type: "Bearer" } })
  await changed.complete({ actor, code: "code-2", state })
  expect((await storedToken(test)).token).not.toHaveProperty("refreshToken")
})

it("does not inherit the previous account or refresh token after adding an API origin", async () => {
  const test = await connectMail()
  const { apis } = testProvider()
  const files = { methods: {}, rootUrl: "https://files.example.com/" }
  const grown = open(test, { apis: { ...apis, files } as TestProvider["apis"] })
  const { state } = await grown.authorize({ actor, name: "mail", redirectUri })
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, id_token: "account-2", token_type: "Bearer" } })
  await expect(grown.complete({ actor, code: "code-2", state })).resolves.toMatchObject({ account: { id: "account-2" } })
  expect((await storedToken(test)).token).not.toHaveProperty("refreshToken")
})

it("works again without a new sign-in when the earlier address returns", async () => {
  const test = await connectMail()
  await expect(read(open(test, { tokenEndpoint: movedToken }))).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  await expect(read(open(test))).resolves.toMatchObject({ status: 200 })
})

it("keeps the earlier addresses working when the definition gains one", async () => {
  const test = await connectMail()
  const provider = testProvider()
  const grown = open(test, { apis: { ...provider.apis, files: { methods: {}, rootUrl: "https://files.example.com/" } } as TestProvider["apis"], mcp: "https://tools.example.com/mcp" })
  await expect(read(grown)).resolves.toMatchObject({ status: 200 })
  const before = test.provider.calls.length
  await expect(read(grown, "https://files.example.com/items")).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})

it.each(["https://auth.example.com", "https://files.example.com"])("rejects a new API origin %s before refreshing", async (origin) => {
  const test = await connectMail()
  const provider = testProvider()
  const grown = open(test, { apis: { ...provider.apis, files: { methods: {}, rootUrl: origin } } as TestProvider["apis"] })
  test.now.value += 3_600_000
  const before = test.provider.calls.length
  await expect(read(grown, `${origin}/items`)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})

it("asks to connect again when the definition starts to find its sign-in server through mcp", async () => {
  const test = await connectMail()
  const server = "https://tools.example.com"
  const calls: string[] = []
  const fetch: typeof globalThis.fetch = async (input) => {
    calls.push(String(input))
    return String(input) === `${server}/.well-known/oauth-authorization-server`
      ? Response.json({ authorization_endpoint: `${server}/authorize`, issuer: server, revocation_endpoint: `${server}/revoke`, token_endpoint: `${server}/token` })
      : new Response(null, { status: String(input) === `${server}/revoke` ? 200 : 404 })
  }
  const { clientId: _, clientSecret: __, revocationEndpoint: ___, ...provider } = testProvider()
  const moved = runtimeWith(test, { definition: { ...mailConnection(), provider: { ...provider, mcp: `${server}/mcp` } }, fetch })
  await expect(read(moved)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  await expect(moved.revoke({ actor, name: "mail" })).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
  expect(await moved.inspect("mail")).toMatchObject({ status: "revoked" })
  expect(calls).toEqual([])
})

it("reloads the address before a callback and revocation in the same runtime", async () => {
  let definition = mailConnection()
  const test = await connectMail(async () => definition)
  const input = { actor, name: "mail", redirectUri, via: "console" } as const
  const { state } = await test.runtime.authorize(input)
  definition = { ...definition, provider: { ...testProvider(), tokenEndpoint: movedToken } }
  test.provider.calls.length = 0
  await expect(test.runtime.complete({ actor, state, code: "code-2" })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
  await expect(test.runtime.revoke(input)).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
  expect(test.provider.calls).toEqual([])
})

it("does not follow an API redirect to a new MCP endpoint on the same origin", async () => {
  const test = await connectMail()
  const mcp = "https://mail.example.com/mcp"
  const calls: string[] = []
  const runtime = runtimeWith(test, {
    definition: { ...mailConnection(), provider: { ...testProvider(), mcp } },
    fetch: async (input) => {
      calls.push(String(input))
      return Response.redirect(mcp)
    },
  })
  await expect(read(runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(calls).toEqual([MAIL_LABELS_URL])
})

it("starts a new Console sign-in after the address changes", async () => {
  const test = await connectMail()
  const input = { actor, name: "mail", redirectUri, via: "console" } as const
  const first = await test.runtime.authorize(input)
  const moved = open(test, { authorizationEndpoint: "https://login.example.net/authorize", tokenEndpoint: movedToken })
  expect(await test.runtime.pendingSignIn(input)).toMatchObject({ state: first.state })
  expect(await moved.pendingSignIn(input)).toBeUndefined()
  expect(new URL((await moved.authorize(input)).url).origin).toBe("https://login.example.net")
})

it("replaces a pending Console sign-in when the declared client changes", async () => {
  const test = await connectMail()
  const input = { actor, name: "mail", redirectUri, via: "console" } as const
  const first = await test.runtime.authorize(input)
  const changed = open(test, { clientId: () => "another-client" })
  expect(await changed.pendingSignIn(input)).toBeUndefined()
  const { state, url } = await changed.authorize(input)
  expect(state).not.toBe(first.state)
  expect(new URL(url).searchParams.get("client_id")).toBe("another-client")
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, id_token: "account-1", token_type: "Bearer" } })
  await expect(changed.complete({ actor, code: "code-2", state })).resolves.toMatchObject({ status: "connected" })
})

it("finishes a sign-in when only the order of the APIs changed", async () => {
  const test = await connectMail()
  const { apis } = testProvider()
  const files = { methods: {}, rootUrl: "https://files.example.com/" }
  const { state } = await open(test, { apis: { ...apis, files } as TestProvider["apis"] }).authorize({ actor, name: "mail", redirectUri })
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, id_token: "account-1", token_type: "Bearer" } })
  await expect(open(test, { apis: { files, ...apis } as TestProvider["apis"] }).complete({ actor, code: "code-2", state })).resolves.toMatchObject({ status: "connected" })
})

it("reads with a sign-in stored without an address and does not change it", async () => {
  const test = await connectMail()
  await dropAddress(test)
  const { revision } = await storedToken(test)
  const { release } = test.store.refreshLeases
  test.store.refreshLeases.release = async () => { throw new Error("Store unavailable") }
  await expect(read(test.runtime)).resolves.toMatchObject({ status: 200 })
  test.store.refreshLeases.release = release
  expect((await storedToken(test)).revision).toBe(revision)
  test.now.value += 3_600_000
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, token_type: "Bearer" } })
  test.provider.valid.add("next-access")
  await expect(read(test.runtime)).resolves.toMatchObject({ status: 200 })
})

it("binds a sign-in stored without an address when its token is refreshed", async () => {
  const test = await connectMail()
  await dropAddress(test)
  test.now.value += 3_600_000
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, token_type: "Bearer" } })
  test.provider.valid.add("next-access")
  await expect(read(test.runtime)).resolves.toMatchObject({ status: 200 })
  expect((await storedToken(test)).token.address).toMatchObject({ tokenEndpoint: "https://auth.example.com/token" })
})

it("follows the definition with a key stored without an address until it is set again", async () => {
  const test = apiKeyRuntime()
  const moved = createConnectionsRuntime({ definitions: { executor: defineConnection({ provider: apiKey({ origins: ["https://api.example.net"] }) }) }, fetch: async () => Response.json({}), store: test.store })
  const use = async () => await moved.client("executor", {}).fetch("https://api.example.net/items")
  await test.runtime.setKey({ actor, key: "key-value", name: "executor" })
  await dropAddress(test, "executor")
  await expect(use()).resolves.toMatchObject({ status: 200 })
  await test.runtime.setKey({ actor, key: "key-value", name: "executor" })
  await expect(use()).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
})

it("reads with a sign-in stored without an address while another change of it is running", async () => {
  const test = await connectMail()
  await dropAddress(test)
  const { revision } = await storedToken(test)
  await test.store.refreshLeases.claim({ expiresAt: test.now.value + 60_000, name: "mail", now: test.now.value, owner: "other", revision })
  await expect(read(test.runtime)).resolves.toMatchObject({ status: 200 })
  expect((await storedToken(test)).revision).toBe(revision)
})

it("reads with a sign-in stored without an address from a custom store without leases", async () => {
  const test = await connectMail()
  await dropAddress(test)
  const { refreshLeases: _, ...store } = test.store
  await expect(read(runtimeWith(test, { store: store as TestRuntime["store"] }))).resolves.toMatchObject({ status: 200 })
})

it("revokes only the new access token after the revocation origin changes", async () => {
  const test = await connectMail()
  const revocationEndpoint = "https://other.example.com/revoke"
  const revoked: Array<string | null> = []
  const moved = runtimeWith(test, {
    definition: { ...mailConnection(), provider: { ...testProvider(), revocationEndpoint } },
    fetch: async (input, init) => {
      if (String(input) !== revocationEndpoint) return await test.provider.fetch(input, init)
      revoked.push(new URLSearchParams(String(init?.body)).get("token"))
      return new Response(null, { status: 200 })
    },
  })
  const { state } = await moved.authorize({ actor, name: "mail", redirectUri })
  test.provider.tokenResponses.push({ body: { access_token: "next-access", expires_in: 3600, id_token: "account-1", token_type: "Bearer" } })
  await moved.complete({ actor, code: "code-2", state })
  await moved.revoke({ actor, name: "mail" })
  expect(revoked).toEqual(["next-access"])
})

it("keeps a stored API key off redirects to a new MCP endpoint", async () => {
  const test = apiKeyRuntime()
  await test.runtime.setKey({ actor, name: "executor", key: "stored-key" })
  const mcp = "https://api.example.com/mcp"
  const moved = apiKeyRuntime(apiKey({ origins: ["https://api.example.com"], mcp }), { store: test.store })
  const url = "https://api.example.com/items"
  moved.routes.set(url, () => Response.redirect(mcp))
  await expect(moved.runtime.client("executor", {}).fetch(url)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(moved.calls.map(call => call.url)).toEqual([url])
})
