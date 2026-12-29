import { drizzle } from "drizzle-orm/libsql"
import { createClient } from "@libsql/client"
import { expect, it } from "vitest"

import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { chatgptHostId } from "../src/internal/chatgpt-host.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { ACCESS_TOKEN, connect, createTestRuntime, mailConnection } from "./helpers.ts"
import { AUTH_REVOKE_URL, runtimeWith } from "./support/runtime.ts"
import { pendingApproval, TEST_KEY } from "./support/store.ts"

const actor = "user:owner"
const tables = ["vitehub_owned_connection_state", "vitehub_owned_connection_authorizations", "vitehub_owned_connection_approvals", "vitehub_owned_connection_refresh_leases"]
const shared = ["vitehub_env_secrets", "vitehub_env_activity", "vitehub_env_grants", "vitehub_connection_oauth_refs"]

function twoOwners() {
  const client = createClient({ url: ":memory:" })
  const db = drizzle({ client })
  const open = (owner: string) => createTestRuntime(mailConnection(), createDatabaseConnectionStore({ db, owner, encryptionKeys: [TEST_KEY] }))
  async function rows(owner: string) {
    const counts = await Promise.all([
      ...tables.map(async table => (await client.execute({ args: [owner], sql: `SELECT 1 FROM ${table} WHERE owner_id = ?` })).rows.length),
      ...shared.map(async table => (await client.execute({ args: [`connections:${owner}`], sql: `SELECT 1 FROM ${table} WHERE namespace = ?` })).rows.length),
    ])
    return counts.reduce((total, count) => total + count, 0)
  }
  return { client, first: open("one"), open, rows, second: open("two") }
}

async function fill(test: ReturnType<typeof createTestRuntime>) {
  await connect(test)
  const earlier = createConnectionsRuntime({ definitions: { calendar: mailConnection(), mail: mailConnection() }, fetch: test.provider.fetch, now: () => test.now.value, store: test.store })
  const { state } = await earlier.authorize({ actor, name: "calendar", redirectUri: "http://127.0.0.1:8976/callback" })
  test.provider.tokenResponses.push({ body: { access_token: ACCESS_TOKEN, expires_in: 3600, id_token: "account-1", scope: "openid mail.modify", token_type: "Bearer" } })
  await earlier.complete({ actor, code: "code-1", state })
  await earlier.authorize({ actor, name: "calendar", redirectUri: "http://127.0.0.1:8976/callback" })
  await test.store.removal!.retain("mail", "connections-server/mail")
  await chatgptHostId(test.store.secrets)
  await test.store.access.setGrant({ actor: { id: "assistant", kind: "agent" }, key: "connection/mail", permissions: ["use"] })
  await test.store.approvals.create(pendingApproval())
  await test.store.approvals.create(pendingApproval({ id: "approval-2", name: "notes" }))
  await test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })
}

it("drops the host identity across stores for the same owner", async () => {
  const { first, open } = twoOwners()
  const other = open("one")
  const old = await chatgptHostId(other.store.secrets)
  await first.runtime.forgetAll({ actor })
  const current = await chatgptHostId(other.store.secrets)
  expect(current).not.toBe(old)
  expect(await chatgptHostId(first.store.secrets)).toBe(current)
})

it("removes everything stored for one owner", async () => {
  const { first, rows, second } = twoOwners()
  await fill(first)
  await fill(second)
  const kept = await rows("two")
  expect(await first.runtime.forgetAll({ actor })).toEqual([
    { confirmed: false, name: "calendar" },
    { confirmed: true, name: "mail" },
    { confirmed: false, name: "notes" },
  ])
  expect(first.provider.calls.filter(call => call.url === AUTH_REVOKE_URL)).toHaveLength(1)
  expect(await rows("one")).toBe(0)
  expect(await rows("two")).toBe(kept)
  expect(await second.runtime.status("mail")).toMatchObject({ status: "connected" })
  expect(await first.runtime.forgetAll({ actor })).toEqual([])
})

it("removes the other Connections and rejects when one cannot be removed", async () => {
  const { client, first, rows } = twoOwners()
  await fill(first)
  await client.execute("CREATE TRIGGER keep_calendar BEFORE DELETE ON vitehub_owned_connection_state WHEN OLD.name = 'calendar' BEGIN SELECT RAISE(ABORT, 'Removal unavailable'); END")
  await expect(first.runtime.forgetAll({ actor })).rejects.toThrow()
  expect(await first.store.secrets.read("connection/mail")).toBeUndefined()
  expect(await first.store.access.activity({ key: "connection/mail", limit: 10 })).not.toEqual([])
  await client.execute("DROP TRIGGER keep_calendar")
  first.now.value += 61_000
  expect(await first.runtime.forgetAll({ actor })).toEqual([{ confirmed: false, name: "calendar" }])
  expect(await rows("one")).toBe(0)
})

it("removes healthy Connections when another credential cannot be read", async () => {
  const { first } = twoOwners()
  await fill(first)
  const read = first.store.secrets.read.bind(first.store.secrets)
  first.store.secrets.read = async (key) => {
    if (key === "connection/calendar") throw new Error("Unreadable credential")
    return await read(key)
  }
  await expect(first.runtime.forgetAll({ actor })).rejects.toThrow()
  expect(await read("connection/mail")).toBeUndefined()
  expect(await read("connection/calendar")).toBeDefined()
})

it("requires an actor before it removes anything", async () => {
  const { first } = twoOwners()
  await fill(first)
  // @ts-expect-error A JavaScript caller can leave out the actor.
  await expect(first.runtime.forgetAll({})).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_ACTOR" })
  expect(await first.store.removal!.names!()).toHaveLength(3)
})

it.each(["calendar", "mail", "tasks"])("keeps only the reservation and an empty record while an earlier request for %s can still answer", async (name) => {
  const { first, rows } = twoOwners()
  await fill(first)
  const revision = (await first.store.secrets.read(`connection/${name}`))?.revision ?? "unconnected"
  const lease = { expiresAt: first.now.value + 10, name, now: first.now.value, owner: "sign-in", revision }
  expect(await first.store.refreshLeases.claim(lease)).toBe("acquired")
  first.now.value += 1_000
  for (let call = 0; call < 2; call++) {
    expect(await first.runtime.forgetAll({ actor })).toContainEqual({ confirmed: false, name })
    expect(await rows("one")).toBe(2)
    expect((await first.store.secrets.read(`connection/${name}`))?.value).toBe(JSON.stringify({ forgotten: true }))
    expect(await first.store.refreshLeases.claim({ ...lease, now: first.now.value, owner: "second" })).toBe("expired")
  }
  await first.store.refreshLeases.release(name, "sign-in")
  expect(await first.runtime.forgetAll({ actor })).toEqual([{ confirmed: false, name }])
  expect(await rows("one")).toBe(0)
})

it("rejects when something is stored during the call", async () => {
  const { first } = twoOwners()
  await fill(first)
  const { fetch } = first.provider
  const runtime = runtimeWith(first, { fetch: async (url, init) => {
    await first.store.approvals.create(pendingApproval({ id: "approval-3", name: "tasks" }))
    return await fetch(url, init)
  } })
  await expect(runtime.forgetAll({ actor })).rejects.toMatchObject({ code: "CONNECTIONS_STATE_CONFLICT" })
  expect(await first.store.access.activity({ key: "connection/mail", limit: 10 })).not.toEqual([])
  expect(await first.runtime.forgetAll({ actor })).toEqual([{ confirmed: false, name: "tasks" }])
})

it("removes the revoked status of a Connection with a fallback key", async () => {
  const { first, rows } = twoOwners()
  const runtime = runtimeWith(first, { definition: defineConnection({ provider: apiKey({ fallback: () => "sk_live_fallback_1", origins: ["https://api.example.com"] }) }) })
  await runtime.setKey({ actor, key: "sk_live_first_key_1", name: "mail" })
  await runtime.forget({ actor, name: "mail" })
  expect(await first.store.state.get("mail")).toMatchObject({ status: "revoked" })
  await runtime.forgetAll({ actor })
  expect(await rows("one")).toBe(0)
})
