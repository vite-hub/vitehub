import { describe, expect, it } from "vitest"

import { apiKey } from "../src/api-key.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { connect, createTestRuntime, mailConnection } from "./helpers.ts"
import { activityEvent, openD1Store, openSqliteStore, pendingApproval, TEST_KEY } from "./support/store.ts"

const name = "mail"
const actor = "user:owner"
const redirectUri = "https://app.example.com/callback"
const request = { actor, name, redirectUri, via: "console" as const }
const key = "connection/mail"

function accounts() {
  const { db, store: original } = openSqliteStore()
  const open = (owner: string) => createDatabaseConnectionStore({ db, owner, encryptionKeys: [TEST_KEY] })
  const definition = mailConnection({ server: { approve: true, read: true, write: ["mail.messages.modify"] } })
  const first = createTestRuntime(definition, open("one"))
  const second = createTestRuntime(definition, open("one:two"))
  first.now.value = second.now.value = Date.now()
  return { first, second, open, original }
}

async function pending() {
  const pair = accounts()
  const { first } = pair
  await connect(first)
  await expect(first.runtime.client(name, {}).call("mail.messages.modify", { id: "m1", userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
  const { approvals } = await first.runtime.approvals()
  return { ...pair, id: approvals[0]!.id }
}

describe("database connections with several owners", () => {
  it.each(["", "  ", "user\u0000one", undefined])("requires an owner when the option is present (%j)", owner => {
    const { db } = openSqliteStore()
    expect(() => createDatabaseConnectionStore({ db, owner, encryptionKeys: [TEST_KEY] })).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_CONFIG" }))
  })

  it("keeps account details for each owner across runtime instances", async () => {
    const { first, second, open } = accounts()
    await connect(first)
    await connect(second, { id_token: "account-2" })
    expect((await open("one").state.get(name))?.accountId).toBe("account-1")
    expect((await second.store.state.get(name))?.accountId).toBe("account-2")
  })

  it("lists only the current owner's status", async () => {
    const { first, second } = accounts()
    await connect(first)
    expect(await second.runtime.list()).toMatchObject([{ name, status: "disconnected" }])
    expect(await second.runtime.inspect(name)).toMatchObject({ status: "disconnected" })
    expect(await second.runtime.status(name)).toEqual({ status: "disconnected" })
  })

  it("uses only the current owner's credential for reads and refresh", async () => {
    const { first, second } = accounts()
    await connect(first)
    second.now.value += 3_600_000
    await expect(second.runtime.client(name, {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
    expect(second.provider.calls).toEqual([])
  })

  it("stores separate API keys for the same provider", async () => {
    const { first, second } = accounts()
    const mail = defineConnection({ provider: apiKey({ origins: ["https://mail.example.com"] }) })
    for (const [test, value] of [[first, "first-key"], [second, "second-key"]] as const) {
      const runtime = createConnectionsRuntime({ definitions: { mail }, store: test.store })
      await runtime.setKey({ actor, key: value, name })
    }
    expect((await first.store.secrets.read(key))?.value).toContain("first-key")
  })

  it("revokes one grant at a time", async () => {
    const { first, second } = accounts()
    await connect(first)
    await connect(second)
    await second.runtime.revoke({ actor, name })
    expect(await first.runtime.status(name)).toMatchObject({ status: "connected" })
  })

  it("rotates the keys for one owner at a time", async () => {
    const { first, second } = accounts()
    await connect(first)
    expect(await second.runtime.rotateKey()).toEqual({ rotated: 0, skipped: 0 })
  })

  it("keeps sign-in links with their owner", async () => {
    const { first, second } = accounts()
    const link = await first.runtime.authorize(request)
    expect(await first.runtime.pendingSignIn(request)).toEqual(link)
    expect(await second.runtime.pendingSignIn(request)).toBeUndefined()
  })

  it("completes sign-in in the originating store", async () => {
    const { first, second } = accounts()
    const { state } = await first.runtime.authorize(request)
    await expect(second.runtime.complete({ actor, code: "test", state })).rejects.toMatchObject({ code: "CONNECTIONS_AUTHORIZATION_EXPIRED" })
    expect(await first.store.authorizations.take(state)).toMatchObject({ name, state })
  })

  it("keeps pending counts and pages with the requester", async () => {
    const { first, second } = await pending()
    expect(await first.runtime.pendingCounts()).toEqual({ mail: 1 })
    expect(await second.runtime.pendingCounts()).toEqual({ mail: 0 })
    expect(await second.runtime.approvals()).toEqual({ approvals: [] })
  })

  it.each(["approve", "deny"] as const)("limits %s to the owner's queue", async operation => {
    const { first, second, id } = await pending()
    await expect(second.runtime[operation]({ actor, id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_REQUEST" })
    expect(await first.store.approvals.get(id)).toMatchObject({ status: "pending" })
    await first.runtime[operation]({ actor, id })
  })

  it("reads an owner's approval pages in sequence order without sorting the queue", async () => {
    const { client, db } = openSqliteStore()
    const store = createDatabaseConnectionStore({ db, owner: "one", encryptionKeys: [TEST_KEY] })
    await store.approvals.create(pendingApproval())
    const plan = await client.execute("EXPLAIN QUERY PLAN SELECT id, input FROM vitehub_owned_connection_approvals WHERE owner_id = 'one' ORDER BY sequence DESC LIMIT 101")
    const steps = plan.rows.map(row => row.detail)
    expect(steps).toContainEqual(expect.stringContaining("vitehub_owned_connection_approvals_sequence"))
    expect(steps).not.toContainEqual(expect.stringContaining("TEMP B-TREE"))
  })

  it("keeps approval cursors within a queue", async () => {
    const { first, second } = accounts()
    await second.store.approvals.create(pendingApproval({ id: "a" }))
    await first.store.approvals.create(pendingApproval({ id: "b" }))
    expect(await second.runtime.approvals({ before: "b" })).toEqual({ approvals: [] })
    expect(await second.store.approvals.get("b")).toBeUndefined()
  })

  it("recovers and renews executions within one queue", async () => {
    const { first, second, id } = await pending()
    await first.store.approvals.transition(id, "pending", "approved", { executionExpiresAt: new Date(0).toISOString() })
    await second.runtime.approvals()
    expect(await first.store.approvals.get(id)).toMatchObject({ status: "approved" })
    expect(await second.store.approvals.renew(id, new Date().toISOString())).toBe(false)
  })

  it("accepts independent local ids for approvals and sign-in", async () => {
    const { first, second } = accounts()
    for (const [test, label] of [[first, "a"], [second, "b"]] as const) {
      await test.store.approvals.create(pendingApproval({ id: "local", input: label }))
      await test.store.authorizations.put({ actor, expiresAt: Date.now() + 60_000, name, redirectUri, state: "local", verifier: label })
    }
    expect((await first.store.approvals.get("local"))?.input).toBe("a")
    expect((await second.store.authorizations.take("local"))?.verifier).toBe("b")
    expect((await first.store.authorizations.take("local"))?.verifier).toBe("a")
  })

  it("keeps the original single-owner store independent", async () => {
    const { first, original, id } = await pending()
    expect(await original.approvals.list({})).toEqual({ approvals: [] })
    expect(await original.approvals.get(id)).toBeUndefined()
    expect(await original.secrets.read(key)).toBeUndefined()
    await original.approvals.create(pendingApproval())
    expect((await first.runtime.approvals()).approvals.map(item => item.id)).toEqual([id])
  })

  it("leases the same name independently", async () => {
    const { first, second } = accounts()
    const lease = { expiresAt: 20, name, now: 1, owner: "worker", revision: "r1" }
    expect(await first.store.refreshLeases.claim(lease)).toBe("acquired")
    expect(await second.store.refreshLeases.claim(lease)).toBe("acquired")
    await second.store.refreshLeases.release(name, lease.owner)
    expect(await first.store.refreshLeases.claim(lease)).toBe("busy")
  })

  it("keeps activity and request ids with their owner", async () => {
    const { first, second } = accounts()
    await connect(first)
    await first.runtime.client(name, { invocationId: "request" }).call("mail.labels.list", { userId: "me" })
    expect(await first.runtime.activity({ name })).toContainEqual(expect.objectContaining({ invocationId: "request" }))
    expect(await second.runtime.activity({ name })).toEqual([])
  })

  it("uses an activity cursor only within its owner", async () => {
    const { first, second } = accounts()
    await second.store.access.append(activityEvent({ id: "a" }))
    await first.store.access.append(activityEvent({ id: "b" }))
    expect(await second.runtime.activity({ before: "b", name })).toEqual([])
  })

  it("applies the activity limit per owner", async () => {
    const { db } = openSqliteStore()
    const open = (owner: string) => createDatabaseConnectionStore({ activityRetention: { maxRecords: 1 }, db, encryptionKeys: [TEST_KEY], owner })
    const first = open("one")
    const second = open("two")
    await first.access.append(activityEvent({ id: "first" }))
    await second.access.append(activityEvent({ id: "second" }))
    await second.access.append(activityEvent({ id: "third" }))
    expect(await first.access.activity({ key, limit: 10 })).toMatchObject([{ id: "first" }])
    expect(await second.access.activity({ key, limit: 10 })).toMatchObject([{ id: "third" }])
  })

  it("uses the owner on the D1 batched read and audit path", async () => {
    const { db } = await openD1Store()
    const open = (owner: string) => createTestRuntime(mailConnection(), createDatabaseConnectionStore({ db, owner, encryptionKeys: [TEST_KEY] }))
    const first = open("one")
    const second = open("two")
    await connect(first)
    await expect(first.runtime.client(name, {}).call("mail.labels.list", { userId: "me" })).resolves.toHaveProperty("labels")
    await expect(second.runtime.client(name, {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NOT_CONNECTED" })
    expect(await second.runtime.activity({ name })).toEqual([])
  })
})
