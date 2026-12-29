import { expect, it } from "vitest"
import { apiKey } from "../src/api-key.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { apiKeyRuntime, AUTH_REVOKE_URL, connectMail, runtimeWith } from "./support/runtime.ts"
import { openSqliteStore, TEST_KEY } from "./support/store.ts"

it.each(["offline", "unavailable"])("disconnects locally while the provider is %s", async (reason) => {
  const test = await connectMail()
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      if (String(input) !== AUTH_REVOKE_URL) return await test.provider.fetch(input, init)
      if (reason === "offline") throw new TypeError("Offline")
      return new Response(null, { status: 503 })
    },
  })
  await expect(runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toBeDefined()
  expect(await runtime.status("mail")).toMatchObject({ status: "revoked" })
  expect(await test.store.secrets.read("connection/mail")).toMatchObject({ value: JSON.stringify({ revoked: true }) })
  await expect(runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
})

it.each([true, false])("forgets a connection when revocation is unconfirmed, previously attempted %s", async (previous) => {
  const test = await connectMail()
  let attempts = 0
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      if (String(input) !== AUTH_REVOKE_URL) return await test.provider.fetch(input, init)
      attempts++
      return new Response(null, { status: 503 })
    },
  })
  const input = { actor: "user:owner", name: "mail" }
  if (previous) await expect(runtime.revoke(input)).rejects.toBeDefined()
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
  expect(attempts).toBe(1)
  expect(await test.store.secrets.inspect("connection/mail")).toBeUndefined()
  expect(await test.store.state.get("mail")).toBeUndefined()
  await connectMail(undefined, {}, test.store)
  expect((await runtime.status("mail")).status).toBe("connected")
})

it("forgets a stored API key without enabling its fallback", async () => {
  const { runtime, store } = apiKeyRuntime(apiKey({ origins: ["https://api.example.com"], fallback: () => "sk_env_fallback_key_1" }))
  const input = { actor: "user:owner", name: "executor" }
  await runtime.setKey({ ...input, key: "sk_live_stored_key_1" })
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
  expect(await store.secrets.inspect("connection/executor")).toBeUndefined()
  expect((await runtime.status("executor")).status).toBe("revoked")
})

it("keeps an unresolved token exchange fenced", async () => {
  const { runtime, store, now } = await connectMail()
  const token = await store.secrets.read("connection/mail")
  if (!token?.revision) throw new Error("Expected connected token revision")
  await store.refreshLeases.claim({ expiresAt: now.value + 10, name: "mail", now: now.value, owner: "callback", revision: token.revision })
  now.value += 11
  await expect(runtime.forget({ actor: "user:owner", name: "mail" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(await store.secrets.read("connection/mail")).toEqual(token)
})

it("commits lease removal even if the final release fails", async () => {
  const { runtime, store, now } = await connectMail()
  store.refreshLeases.release = async () => { throw new Error("Release unavailable") }
  const input = { actor: "user:owner", name: "mail" }
  await runtime.forget(input)
  now.value += 3_600_000
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
})

it.each([false, true])("recovers only expired disconnects (already revoked: %s)", async (alreadyRevoked) => {
  const { store, now, runtime } = await connectMail()
  const key = "connection/mail"
  const marker = JSON.stringify({ revoked: true })
  if (alreadyRevoked) await store.secrets.replace({ key, value: marker, expectedRevision: (await store.secrets.read(key))!.revision! })
  const { revision } = (await store.secrets.read(key))!
  const lease = { expiresAt: now.value + 60_000, name: "mail", now: now.value, owner: "disconnect:first", revision: revision! }
  expect(await store.refreshLeases.claim(lease)).toBe("acquired")
  if (!alreadyRevoked) await store.secrets.replace({ key, value: marker, expectedRevision: lease.revision })
  await store.removal!.recoverRevocation("mail", now.value)
  expect(await store.refreshLeases.claim({ ...lease, owner: "second" })).toBe("busy")
  now.value = lease.expiresAt
  expect(await runtime.forget({ actor: "user:owner", name: "mail" })).toEqual({ confirmed: false })
  expect(await store.secrets.inspect(key)).toBeUndefined()
})

it.each(["unconnected", "previous-revision"])("recovers an expired disconnect with no remaining credential (%s)", async (revision) => {
  const { runtime, store, now } = await connectMail()
  const input = { actor: "user:owner", name: "mail" }
  await runtime.forget(input)
  expect(await store.refreshLeases.claim({ ...input, owner: "disconnect:retry", revision, now: now.value, expiresAt: now.value + 10 })).toBe("acquired")
  now.value += 11
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
})

it.each([false, true])("checks atomic removal before disconnecting (batch present: %s)", async (batch) => {
  const { db } = openSqliteStore()
  const store = createDatabaseConnectionStore({
    db: { all: async query => await db.all(query), run: query => db.run(query), ...(batch ? { batch: db.batch.bind(db) } : {}) },
    encryptionKeys: [TEST_KEY],
  })
  const { runtime, provider } = await connectMail(undefined, {}, store)
  const token = await store.secrets.read("connection/mail")
  const state = await store.state.get("mail")
  const before = provider.calls.length
  await expect(runtime.forget({ actor: "user:owner", name: "mail" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONFIGURED" })
  expect(provider.calls).toHaveLength(before)
  expect(await store.secrets.read("connection/mail")).toEqual(token)
  expect(await store.state.get("mail")).toEqual(state)
})

it("leaves a replacement credential alone when a disconnect resumes", async () => {
  const { runtime, store, now, provider } = await connectMail()
  const input = { actor: "user:owner", name: "mail" }
  await runtime.forget(input)
  const removal = store.removal!
  const reconcile = removal.reconcile
  let calls = 0
  removal.reconcile = async (...args) => {
    removal.reconcile = reconcile
    const result = await reconcile(...args)
    now.value += 61_000
    await runtime.forget(input)
    await connectMail(undefined, {}, store)
    calls = provider.calls.length
    return result
  }
  await expect(runtime.forget(input)).rejects.toBeDefined()
  expect(provider.calls).toHaveLength(calls)
  expect(await store.secrets.inspect("connection/mail")).toBeDefined()
})

it("recovers a finished retry after marker and status writes fail", async () => {
  const { runtime, store, now } = await connectMail()
  const input = { actor: "user:owner", name: "mail" }
  await runtime.revoke(input)
  const replace = store.bridge.replace
  const put = store.state.putForToken
  store.bridge.replace = async () => { throw new Error("Marker unavailable") }
  store.state.putForToken = async () => { throw new Error("State unavailable") }
  await expect(runtime.forget(input)).rejects.toBeDefined()
  store.bridge.replace = replace
  store.state.putForToken = put
  now.value += 61_000
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
})

it("does not restore revoked state after a later forget removes the connection", async () => {
  const { runtime, store, now } = await connectMail()
  const input = { actor: "user:owner", name: "mail" }
  await runtime.forget(input)
  const put = store.state.putForToken
  store.state.putForToken = async (...args) => {
    store.state.putForToken = put
    now.value += 61_000
    await runtime.forget(input)
    return put(...args)
  }
  await expect(runtime.revoke(input)).rejects.toMatchObject({ code: "CONNECTIONS_STATE_CONFLICT" })
  expect(await store.state.get("mail")).toBeUndefined()
})
