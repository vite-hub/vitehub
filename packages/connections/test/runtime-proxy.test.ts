import { afterEach, expect, it, vi } from "vitest"

vi.mock("#vitehub/connections/registry", () => ({ default: {}, activityRetention: undefined, database: undefined, docs: undefined }))

import { setConnectionsRuntimeConfig, useConnection } from "../src/runtime/state.ts"
import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { connectionsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { connect, createTestRuntime, testProvider } from "./helpers.ts"
import * as connections from "../src/index.ts"
import * as connectionsServer from "../src/server.ts"

const definition = defineConnection({ api: { mail: ["labels.*"] }, provider: testProvider(), scopes: ["mail.modify"] })

declare global {
  interface ViteHubConnectionDefinitionModules {
    mail: { default: typeof definition }
  }
}

afterEach(() => setConnectionsRuntimeConfig(undefined))

it("exports the same useConnection from both entry points", () => {
  expect(connections.useConnection).toBe(useConnection)
  expect(connectionsServer).toHaveProperty("useConnection", useConnection)
})

it("resolves nested API methods lazily and dispatches their input", async () => {
  const test = createTestRuntime()
  await connect(test)
  const list = useConnection("mail").mail.labels.list
  const before = test.provider.calls.length
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
  expect(await list({ userId: "a/b" })).toEqual([undefined, { labels: [{ id: "INBOX" }] }])
  expect(test.provider.calls.slice(before)).toMatchObject([
    { method: "GET", url: "https://mail.example.com/mail/v1/users/a%2Fb/labels" },
  ])
})

it("keeps public fetch separate from nested API methods", async () => {
  const test = createTestRuntime()
  await connect(test)
  const fetch = useConnection("mail").fetch
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
  const [error, response] = await fetch(new URL("https://mail.example.com/mail/v1/users/me/labels"), { headers: { Accept: "application/json" } })
  expect(error).toBeUndefined()
  expect(response?.status).toBe(200)
  expect(await response?.json()).toEqual({ labels: [{ id: "INBOX" }] })
  expect(test.provider.calls.at(-1)?.headers.get("accept")).toBe("application/json")
})

it("serializes nested API proxies without dispatching provider calls", async () => {
  const test = createTestRuntime()
  await connect(test)
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
  const connection = useConnection("mail")
  const before = test.provider.calls.length
  expect(JSON.stringify({ api: connection.mail, labels: connection.mail.labels })).toBe("{}")
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(test.provider.calls).toHaveLength(before)
})

it("rejects surrounding whitespace in Connection names", async () => {
  const test = createTestRuntime()
  await connect(test)
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
  expect(() => useConnection(" mail " as string)).toThrow("Connection name")
  const connection = useConnection("mail")
  expect(connection.name).toBe("mail")
})

it("resolves the Connection status, and rejects failures other than a missing Connection or store config", async () => {
  const test = createTestRuntime()
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "disconnected"])
  await connect(test)
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "connected"])
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, store: () => Promise.reject(connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "key" })) })
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "disconnected"])
  await expect(useConnection("missing" as string).status()).resolves.toEqual([undefined, "disconnected"])
  setConnectionsRuntimeConfig({ definitions: { mail: async () => ({ default: definition }) }, store: () => Promise.reject(new Error("no store")) })
  await expect(useConnection("mail").status()).rejects.toThrow("no store")
})

it("reports a store outage unless the fallback supplies a key", async () => {
  let fallbackKey: string | undefined
  const storeError = new Error("database cannot open")
  const definitions = {
    executor: defineConnection({ provider: apiKey({ fallback: () => fallbackKey, origins: ["https://api.example.com"] }) }),
  }
  setConnectionsRuntimeConfig({ definitions, store: () => Promise.reject(storeError) })
  const connection = useConnection("executor" as string)
  await expect(connection.status()).rejects.toBe(storeError)
  fallbackKey = "fallback-key"
  await expect(connection.status()).resolves.toEqual([undefined, "connected"])
  fallbackKey = undefined
  setConnectionsRuntimeConfig({ definitions, store: () => Promise.reject(connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "key" })) })
  await expect(connection.status()).resolves.toEqual([undefined, "disconnected"])
})

it("uses the registry that the vite dev Nitro plugin installs", async () => {
  const { getConnectionsRuntime, installConnectionsRegistry } = await import("../src/runtime/state.ts")
  await expect(getConnectionsRuntime().inspect("mail")).rejects.toMatchObject({ code: "CONNECTIONS_NOT_FOUND" })
  installConnectionsRegistry({
    activityRetention: undefined,
    database: async () => { throw new Error("installed database") },
    default: { mail: async () => ({ default: definition }) },
    docs: undefined,
  })
  await expect(getConnectionsRuntime().inspect("mail")).rejects.toThrow("installed database")
})
