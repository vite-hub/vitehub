import { afterEach, expect, it, vi } from "vitest"

vi.mock("#vitehub/connections/registry", () => ({ default: {}, activityRetention: undefined, database: undefined, docs: undefined }))

import { getConnectionsRuntime, setConnectionsRuntimeConfig, useConnection } from "../src/runtime/state.ts"
import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { connectionsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { connect, createStore, createTestRuntime, mailConnection, testProvider } from "./helpers.ts"
import { connectMail, MAIL_LABELS_URL } from "./support/runtime.ts"
import * as connections from "../src/index.ts"
import * as connectionsServer from "../src/server.ts"

import type { TestRuntime } from "./helpers.ts"

const definition = defineConnection({ api: { mail: ["labels.*"] }, provider: testProvider(), scopes: ["mail.modify"] })
const mailDefinitions = { mail: async () => ({ default: definition }) }

function configureMail(test: TestRuntime) {
  setConnectionsRuntimeConfig({ definitions: mailDefinitions, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
}

declare global {
  interface ViteHubConnectionDefinitionModules {
    mail: { default: typeof definition }
  }
}

afterEach(() => {
  setConnectionsRuntimeConfig(undefined)
  vi.unstubAllEnvs()
})

it("exports the same useConnection from both entry points", () => {
  expect(connections.useConnection).toBe(useConnection)
  expect(connectionsServer).toHaveProperty("useConnection", useConnection)
})

it("resolves nested API methods lazily and dispatches their input", async () => {
  const test = await connectMail()
  const list = useConnection("mail").mail.labels.list
  const before = test.provider.calls.length
  configureMail(test)
  expect(await list({ userId: "a/b" })).toEqual([undefined, { labels: [{ id: "INBOX" }] }])
  expect(test.provider.calls.slice(before)).toMatchObject([
    { method: "GET", url: "https://mail.example.com/mail/v1/users/a%2Fb/labels" },
  ])
})

it("keeps public fetch separate from nested API methods", async () => {
  const test = await connectMail()
  const fetch = useConnection("mail").fetch
  configureMail(test)
  const [error, response] = await fetch(new URL(MAIL_LABELS_URL), { headers: { Accept: "application/json" } })
  expect(error).toBeUndefined()
  expect(response?.status).toBe(200)
  expect(await response?.json()).toEqual({ labels: [{ id: "INBOX" }] })
  expect(test.provider.calls.at(-1)?.headers.get("accept")).toBe("application/json")
})

it("serializes nested API proxies without dispatching provider calls", async () => {
  const test = await connectMail()
  configureMail(test)
  const connection = useConnection("mail")
  const before = test.provider.calls.length
  expect(JSON.stringify({ api: connection.mail, labels: connection.mail.labels })).toBe("{}")
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(test.provider.calls).toHaveLength(before)
})

it("rejects surrounding whitespace in Connection names", async () => {
  const test = await connectMail()
  configureMail(test)
  expect(() => useConnection(" mail " as string)).toThrow("Connection name")
  const connection = useConnection("mail")
  expect(connection.name).toBe("mail")
})

it("resolves the Connection status, and rejects failures other than a missing Connection or store config", async () => {
  const test = createTestRuntime()
  configureMail(test)
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "disconnected"])
  await connect(test)
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "connected"])
  setConnectionsRuntimeConfig({ definitions: mailDefinitions, store: () => Promise.reject(connectionsErrorDiagnostics.CONNECTIONS_NOT_CONFIGURED({ missing: "key" })) })
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "disconnected"])
  await expect(useConnection("missing" as string).status()).resolves.toEqual([undefined, "disconnected"])
  setConnectionsRuntimeConfig({ definitions: mailDefinitions, store: () => Promise.reject(new Error("no store")) })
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
  vi.stubEnv("VITEHUB_CONNECTIONS_KEY", "11".repeat(32))
  const { getConnectionsRuntime, installConnectionsRegistry } = await import("../src/runtime/state.ts")
  await expect(getConnectionsRuntime().inspect("mail")).rejects.toMatchObject({ code: "CONNECTIONS_NOT_FOUND" })
  installConnectionsRegistry({
    activityRetention: undefined,
    database: async () => { throw new Error("installed database") },
    default: mailDefinitions,
    docs: undefined,
  })
  await expect(getConnectionsRuntime().inspect("mail")).rejects.toThrow("installed database")
})

it("reads status directly without loading docs or calling inspect", async () => {
  const test = await connectMail()
  const loadDocs = vi.fn(async () => "# Mail docs")
  setConnectionsRuntimeConfig({
    definitions: mailDefinitions,
    docs: { mail: loadDocs },
    fetch: test.provider.fetch,
    now: () => test.now.value,
    store: test.store,
  })
  const inspectSpy = vi.spyOn(getConnectionsRuntime(), "inspect")

  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "connected"])
  expect(loadDocs).not.toHaveBeenCalled()
  expect(inspectSpy).not.toHaveBeenCalled()

  await test.store.state.put({ name: "mail", scopes: ["mail.modify"], status: "reauth_required", updatedAt: "2026-10-01T00:00:00.000Z" })
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "reauth_required"])
  await test.store.state.put({ name: "mail", scopes: ["mail.modify"], status: "revoked", updatedAt: "2026-10-01T00:00:00.000Z" })
  await expect(useConnection("mail").status()).resolves.toEqual([undefined, "revoked"])
  expect(loadDocs).not.toHaveBeenCalled()
})

it("batches state reads in runtime.list() through state.getMany()", async () => {
  const store = createStore()
  await store.state.put({ name: "alpha", scopes: ["mail.modify"], status: "connected", updatedAt: "2026-10-01T00:00:00.000Z" })
  await store.state.put({ name: "beta", scopes: [], status: "reauth_required", updatedAt: "2026-10-01T00:00:00.000Z" })
  const getSpy = vi.spyOn(store.state, "get")
  const getManySpy = vi.spyOn(store.state, "getMany")
  setConnectionsRuntimeConfig({
    definitions: { alpha: mailConnection(), beta: mailConnection(), gamma: mailConnection() },
    store,
  })

  const listed = await getConnectionsRuntime().list()

  expect(listed.map(item => [item.name, item.status])).toEqual([
    ["alpha", "connected"],
    ["beta", "reauth_required"],
    ["gamma", "disconnected"],
  ])
  expect(getManySpy).toHaveBeenCalledTimes(1)
  expect(getSpy).not.toHaveBeenCalled()
})
