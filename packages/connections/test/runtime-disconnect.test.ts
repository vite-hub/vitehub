import { expect, it, onTestFinished } from "vitest"
import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { createTestRuntime, type TestRuntime } from "./helpers.ts"
import { apiKeyRuntime, AUTH_REVOKE_URL, connectMail, connectWith, MAIL_REDIRECT_URI, runtimeWith } from "./support/runtime.ts"
import { deferred } from "./support/fs.ts"
import { openPostgresStore, openSqliteStore, TEST_KEY } from "./support/store.ts"

import type { ConnectionStore } from "../src/store.ts"
import type { ConnectionDefinition } from "../src/types.ts"

const FORGOTTEN = JSON.stringify({ forgotten: true })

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

it.each(["forget", "revoke"] as const)("ends local use before the provider answers the %s", async (action) => {
  const test = await connectMail()
  const asked = deferred()
  const answer = deferred<Response>()
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      if (String(input) !== AUTH_REVOKE_URL) return await test.provider.fetch(input, init)
      asked.resolve()
      return await answer.promise
    },
  })
  const ended = runtime[action]({ actor: "user:owner", name: "mail" })
  await asked.promise
  const calls = test.provider.calls.length
  await expect(runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
  expect(test.provider.calls).toHaveLength(calls)
  answer.resolve(new Response(null))
  await ended
  expect((await runtime.status("mail")).status).toBe(action === "forget" ? "disconnected" : "revoked")
})

it("does not contact the provider when it cannot end local use first", async () => {
  const test = await connectMail()
  const put = test.store.state.putForToken
  test.store.state.putForToken = async () => {
    test.store.state.putForToken = put
    throw new Error("State unavailable")
  }
  await expect(test.runtime.forget({ actor: "user:owner", name: "mail" })).rejects.toThrow()
  expect(test.provider.calls.filter(call => call.url === AUTH_REVOKE_URL)).toEqual([])
  await test.runtime.forget({ actor: "user:owner", name: "mail" })
  expect(test.provider.calls.filter(call => call.url === AUTH_REVOKE_URL)).toHaveLength(1)
  expect((await test.runtime.status("mail")).status).toBe("disconnected")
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
  await expect(runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(await store.secrets.read("connection/mail")).toEqual(token)
})

const stores = { Postgres: openPostgresStore, SQLite: () => openSqliteStore().store }

const input = { actor: "user:owner", name: "mail" }

async function expectForgotten(store: ConnectionStore, name = "mail") {
  expect((await store.secrets.read(`connection/${name}`))?.value ?? FORGOTTEN).toBe(FORGOTTEN)
  expect(await store.state.get(name)).toBeUndefined()
}

async function expectConnectsAgain(test: TestRuntime, connect: () => Promise<unknown> = () => connectWith(test, test.runtime)) {
  expect((await test.runtime.status("mail")).status).toBe("disconnected")
  await connect()
  expect((await test.runtime.status("mail")).status).toBe("connected")
}

async function leaveUnresolved({ now, store }: Awaited<ReturnType<typeof connectMail>>) {
  const { revision } = (await store.secrets.read("connection/mail"))!
  const lease = { expiresAt: now.value + 10, name: "mail", now: now.value, owner: "callback", revision: revision! }
  expect(await store.refreshLeases.claim(lease)).toBe("acquired")
  now.value += 11
  return () => store.refreshLeases.claim({ ...lease, now: now.value, owner: "second" })
}

it.each(["Postgres", "SQLite"] as const)("forgets a connection after an earlier exchange did not settle on %s", async (database) => {
  const test = await connectMail(undefined, {}, stores[database]())
  const { runtime, store } = test
  const { state } = await runtime.authorize({ ...input, redirectUri: MAIL_REDIRECT_URI })
  const revision = (await store.secrets.read("connection/mail"))!.revision!
  const claimAgain = await leaveUnresolved(test)
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
  await expectForgotten(store)
  await expect(store.authorizations.put({ ...input, state, redirectUri: MAIL_REDIRECT_URI, verifier: "late", expiresAt: test.now.value + 60_000 }, revision)).rejects.toMatchObject({ code: "CONNECTIONS_STATE_CONFLICT" })
  expect(await store.removal!.authorizationName(state)).toBeUndefined()
  expect(await runtime.forget(input)).toEqual({ confirmed: false })
  expect(await claimAgain()).toBe("expired")
  await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect((await runtime.status("mail")).status).toBe("disconnected")
}, 60_000)

it("does not forget a replacement sign-in that completed during reconciliation", async () => {
  const test = await connectMail()
  await leaveUnresolved(test)
  const removal = test.store.removal!
  const { reconcile } = removal
  removal.reconcile = async (...args) => {
    await test.store.refreshLeases.release("mail", "callback")
    await connectWith(test, test.runtime, { access_token: "replacement" })
    return await reconcile(...args)
  }
  await expect(test.runtime.forget(input)).rejects.toMatchObject({ code: "CONNECTIONS_STATE_CONFLICT" })
  expect((await test.store.secrets.read("connection/mail"))?.value).toContain("replacement")
})

it("keeps the reservation when a removal fails and is tried again", async () => {
  const { client, store } = openSqliteStore()
  const test = await connectMail(undefined, {}, store)
  const claimAgain = await leaveUnresolved(test)
  await client.execute("CREATE TRIGGER keep_state BEFORE DELETE ON vitehub_connection_state BEGIN SELECT RAISE(ABORT, 'Removal unavailable'); END")
  await expect(test.runtime.forget(input)).rejects.toBeDefined()
  await expect(test.runtime.forget(input)).rejects.toBeDefined()
  expect(await claimAgain()).toBe("expired")
  await client.execute("DROP TRIGGER keep_state")
  test.now.value += 61_000
  expect(await test.runtime.forget(input)).toEqual({ confirmed: false })
  await expectForgotten(store)
  expect(await claimAgain()).toBe("expired")
})

it("refuses to forget an unresolved connection in a store that cannot", async () => {
  const test = await connectMail()
  await leaveUnresolved(test)
  delete test.store.removal!.forgetUnresolved
  await expect(test.runtime.forget(input)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(await test.store.secrets.read("connection/mail")).toMatchObject({ value: expect.stringContaining("accessToken") })
})

it("signs in again after the earlier request settles", async () => {
  const test = await connectMail()
  await leaveUnresolved(test)
  await test.runtime.forget(input)
  await test.store.refreshLeases.release("mail", "callback")
  await connectWith(test, test.runtime)
  expect((await test.runtime.status("mail")).status).toBe("connected")
})

it("keeps a new unresolved exchange reserved after a previous forget", async () => {
  const test = await connectMail()
  const claimAgain = await leaveUnresolved(test)
  await test.runtime.forget(input)
  await test.store.refreshLeases.release("mail", "callback")
  const runtime = runtimeWith(test, { fetch: async () => { throw new Error("lost response") } })
  await expect(connectWith(test, runtime)).rejects.toBeDefined()
  test.now.value += 61_000
  expect(await claimAgain()).toBe("expired")
})

const moments = {
  "after its request": (test: TestRuntime, late: () => Promise<void>, definition?: ConnectionDefinition) => {
    const { fetch } = test.provider
    return runtimeWith(test, { definition, fetch: async (url, init) => {
      const response = await fetch(url, init)
      await late()
      return response
    } })
  },
  "after it reserves the connection": (test: TestRuntime, late: () => Promise<void>, definition?: ConnectionDefinition) => {
    const { claim } = test.store.refreshLeases
    return runtimeWith(test, { definition, store: { ...test.store, refreshLeases: { ...test.store.refreshLeases, claim: async (lease) => {
      const result = await claim(lease)
      await late()
      return result
    } } } })
  },
  "as it stores the credential": (test: TestRuntime, late: () => Promise<void>, definition?: ConnectionDefinition) => {
    const { replace } = test.store.bridge
    test.store.bridge.replace = async (context, value) => {
      await late()
      return await replace(context, value)
    }
    return runtimeWith(test, { definition })
  },
}

it("does not record a late token response after owner removal", async () => {
  const test = createTestRuntime()
  const runtime = moments["after its request"](test, async () => {
    test.now.value += 61_000
    await test.runtime.forgetAll({ actor: input.actor })
  })
  await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_STATE_CONFLICT" })
  expect(await test.store.access.activity({ key: "connection/mail", limit: 10 })).toEqual([])
})

it("does not restore a key verified after owner removal", async () => {
  const test = createTestRuntime()
  let removed = false
  const provider = apiKey({
    origins: ["https://api.example.com"],
    verify: async () => {
      test.now.value += 61_000
      await test.runtime.forgetAll({ actor: input.actor })
      removed = true
      return true
    },
  })
  const runtime = runtimeWith(test, { definition: defineConnection({ provider }) })
  await expect(runtime.setKey({ ...input, key: "sk_live_late_key_1" })).rejects.toBeDefined()
  expect(removed).toBe(true)
  await expectForgotten(test.store)
  expect(await test.store.access.activity({ key: "connection/mail", limit: 10 })).toEqual([])
})

for (const [moment, pause] of Object.entries(moments)) {
  function lateRuntime(test: TestRuntime, definition?: ConnectionDefinition) {
    const results: unknown[] = []
    onTestFinished(() => expect(results).toEqual([{ confirmed: false }]))
    return pause(test, async () => {
      if (results.length) return
      test.now.value += 61_000
      results.push(undefined)
      results[0] = await test.runtime.forget(input)
    }, definition)
  }

  it.each([true, false])(`does not restore a connection that was forgotten ${moment} (sign-in, connected before: %s)`, async (connected) => {
    const test = connected ? await connectMail() : createTestRuntime()
    await expect(connectWith(test, lateRuntime(test))).rejects.toBeDefined()
    await expectForgotten(test.store)
    await expectConnectsAgain(test)
  })

  it(`does not restore a connection that was forgotten ${moment} (refresh)`, async () => {
    const test = await connectMail(undefined, { expires_in: 1 })
    test.now.value += 10_000
    test.provider.tokenResponses.push({ body: { access_token: "late", expires_in: 3600, refresh_token: "late", token_type: "Bearer" } })
    await expect(lateRuntime(test).client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toBeDefined()
    await expectForgotten(test.store)
    await expectConnectsAgain(test)
  })

  it(`does not restore a connection that was forgotten ${moment} (revoke)`, async () => {
    const test = await connectMail()
    await expect(lateRuntime(test).revoke(input)).rejects.toBeDefined()
    await expectForgotten(test.store)
    await expectConnectsAgain(test)
  })

  it.skipIf(moment === "after its request").each([true, false])(`does not restore a connection that was forgotten ${moment} (key, connected before: %s)`, async (connected) => {
    const definition = defineConnection({ provider: apiKey({ origins: ["https://api.example.com"] }) })
    const test = createTestRuntime(definition)
    if (connected) await test.runtime.setKey({ ...input, key: "sk_live_first_key_1" })
    await expect(lateRuntime(test, definition).setKey({ ...input, key: "sk_live_late_key_1" })).rejects.toBeDefined()
    await expectForgotten(test.store)
    await expectConnectsAgain(test, () => test.runtime.setKey({ ...input, key: "sk_live_next_key_1" }))
  })
}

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
  const { db, store: setup } = openSqliteStore()
  const test = await connectMail(undefined, {}, setup)
  const store = createDatabaseConnectionStore({
    db: { all: async query => await db.all(query), run: query => db.run(query), ...(batch ? { batch: db.batch.bind(db) } : {}) },
    encryptionKeys: [TEST_KEY],
  })
  const { provider } = test
  const runtime = runtimeWith(test, { store })
  const token = await store.secrets.read("connection/mail")
  const state = await store.state.get("mail")
  expect(token).toBeDefined()
  expect(state).toMatchObject({ status: "connected" })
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
