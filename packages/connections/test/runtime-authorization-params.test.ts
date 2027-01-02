import { expect, it } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { openSqliteStore } from "./support/store.ts"

it("ignores inherited authorization params", async () => {
  const proto = { authorizationParams: { injected: "yes" } }
  const provider = Object.assign(Object.create(proto), {
    account: () => undefined,
    apis: {},
    authorizationEndpoint: "https://auth.example.com/authorize",
    clientId: "client-id",
    id: "example",
    tokenEndpoint: "https://auth.example.com/token",
  })
  const definition = defineConnection({ provider, scopes: [] })
  const { store } = openSqliteStore()
  const runtime = createConnectionsRuntime({ definitions: { mail: definition }, fetch, store })
  const result = await runtime.authorize({ actor: "user:owner", name: "mail", redirectUri: "http://127.0.0.1/callback" })
  expect(new URL(result.url).searchParams.has("injected")).toBe(false)
})

it.each([
  { scopes: [], sent: null, provider: {} },
  { scopes: [], sent: null, provider: { authorizationParams: { scope: "admin" } } },
  { scopes: [], sent: null, provider: { authorizationEndpoint: "https://auth.example.com/authorize?scope=admin" } },
  { scopes: ["notes:read", "notes:write"], sent: "notes:read notes:write", provider: {} },
])("asks for the scopes $scopes with provider options $provider", async ({ scopes, sent, provider }) => {
  const definition = defineConnection({
    provider: {
      account: () => undefined,
      apis: {},
      authorizationEndpoint: "https://auth.example.com/authorize",
      clientId: "client-id",
      id: "example",
      tokenEndpoint: "https://auth.example.com/token",
      ...provider,
    },
    scopes,
  })
  const { store } = openSqliteStore()
  const runtime = createConnectionsRuntime({ definitions: { mail: definition }, fetch, store })
  const result = await runtime.authorize({ actor: "user:owner", name: "mail", redirectUri: "http://127.0.0.1/callback" })
  expect(new URL(result.url).searchParams.get("scope")).toBe(sent)
})
