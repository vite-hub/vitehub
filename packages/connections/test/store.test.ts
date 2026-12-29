import { sql } from "drizzle-orm"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { parseToken } from "../src/internal/runtime-helpers.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { legacyToolMatcher } from "../src/transport.ts"
import { mailConnection } from "./helpers.ts"
import { connectMail, MAIL_MODIFY_URL } from "./support/runtime.ts"
import { openD1Store, openSqliteStore, pendingApproval, TEST_KEY } from "./support/store.ts"

it("reads safe bigint expiries without rounding out-of-range values", async () => {
  const { db, store } = openSqliteStore({ intMode: "bigint" })
  const authorization = { actor: "user:local", expiresAt: Date.now() + 60_000, name: "mail", redirectUri: "https://app.example/callback", state: "bigint", verifier: "verifier" }
  await store.authorizations.put(authorization)
  expect(await store.authorizations.take(authorization.state)).toEqual(authorization)
  await store.authorizations.put(authorization)
  await db.run(sql`UPDATE vitehub_connection_authorizations SET expires_at = 9007199254740993 WHERE state = 'bigint'`)
  await expect(store.authorizations.take(authorization.state)).rejects.toMatchObject({ name: "ValiError" })
})

describe("stored Connection scopes", () => {
  it("rejects corrupt scopes instead of reporting a partial grant", async () => {
    const { db, store } = openSqliteStore()
    await store.state.put({ name: "mail", scopes: ["mail.read"], status: "connected", updatedAt: "2026-09-30T00:00:00Z" })
    expect((await store.state.get("mail"))?.scopes).toEqual(["mail.read"])
    for (const scopes of ['["mail.read", 42]', '{}', 'null']) {
      await db.run(sql`UPDATE vitehub_connection_state SET scopes = ${scopes} WHERE name = 'mail'`)
      await expect(store.state.get("mail")).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_STORED_DATA" })
    }
  })
})

it("gives the Connections bridge no standing administrator access", async () => {
  const { store } = openSqliteStore()
  await store.secrets.replace({ key: "connection/mail", value: "token", expectedRevision: null })
  const actor = { id: "connections", kind: "service" } as const
  await expect(store.bridge.read({ env: {}, keys: ["connection/mail"] })).rejects.toMatchObject({ code: "ENV_BRIDGE_DENIED" })
  // @ts-expect-error Only Env creates administrator contexts.
  await expect(store.bridge.activity({ actor, admin: true }, "connection/mail")).rejects.toMatchObject({ code: "ENV_BRIDGE_UNTRUSTED" })
  // @ts-expect-error Only Env creates actor contexts.
  await expect(store.bridge.activity({ actor }, "connection/mail")).rejects.toMatchObject({ code: "ENV_BRIDGE_UNTRUSTED" })
})

describe("approval execution leases", () => {
  it("reports matched and lost leases through the D1 Drizzle adapter", async () => {
    const { store } = await openD1Store()
    await store.approvals.create(pendingApproval({ action: "mail.write", id: "d1" }))
    expect(await store.approvals.renew("d1", "2026-09-30T00:10:00.000Z")).toBe(false)
    expect(await store.approvals.transition("d1", "pending", "approved", { executionExpiresAt: "2026-09-30T00:05:00.000Z" })).toMatchObject({ status: "approved" })
    expect(await store.approvals.renew("d1", "2026-09-30T00:10:00.000Z")).toBe(true)
    await store.approvals.recover("2026-09-30T00:06:00.000Z")
    expect(await store.approvals.get("d1")).toMatchObject({ status: "approved" })
    await store.approvals.recover("2026-09-30T00:10:00.000Z")
    expect(await store.approvals.renew("d1", "2026-09-30T00:20:00.000Z")).toBe(false)
    expect(await store.approvals.transition("d1", "approved", "executed")).toBeUndefined()
    expect(await store.approvals.renew("missing", "2026-09-30T00:20:00.000Z")).toBe(false)
  }, 30_000)

  it("only renews active executions", async () => {
    const { db, store } = openSqliteStore()
    await store.approvals.create(pendingApproval({ action: "mail.write", id: "a1" }))
    await store.approvals.transition("a1", "pending", "approved", {
      decidedAt: "2026-09-30T00:00:00.000Z",
      executionExpiresAt: "2026-09-30T00:05:00.000Z",
    })
    await store.approvals.renew("a1", "2026-09-30T00:10:00.000Z")
    await store.approvals.recover("2026-09-30T00:06:00.000Z")
    expect(await store.approvals.get("a1")).toMatchObject({
      status: "approved",
      decidedAt: new Date("2026-09-30T00:00:00.000Z"),
    })
    await store.approvals.recover("2026-09-30T00:10:00.000Z")
    expect(await store.approvals.get("a1")).toMatchObject({
      status: "failed",
      error: "CONNECTIONS_EXECUTION_UNKNOWN",
    })
    await store.approvals.renew("a1", "2026-09-30T00:20:00.000Z")
    expect(
      await db.all(
        sql`SELECT execution_expires_at FROM vitehub_connection_approvals WHERE id = 'a1'`,
      ),
    ).toEqual([{ execution_expires_at: "2026-09-30T00:10:00.000Z" }])
  })
})

it("removes authorizations at their exact expiration timestamp", async () => {
  const { store } = openSqliteStore()
  const now = Date.now()
  const clock = vi.spyOn(Date, "now").mockReturnValue(now)
  onTestFinished(() => clock.mockRestore())
  await store.authorizations.put({ actor: "user:local", expiresAt: now, name: "mail", redirectUri: "http://127.0.0.1/callback", state: "expired", verifier: "verifier" })
  await store.authorizations.put({ actor: "user:local", expiresAt: now + 60_000, name: "mail", redirectUri: "http://127.0.0.1/callback", state: "current", verifier: "verifier" })
  await expect(store.authorizations.take("expired")).resolves.toBeUndefined()
  await expect(store.authorizations.take("current")).resolves.toMatchObject({ state: "current" })
})

it("updates Connection metadata atomically at the token revision", async () => {
  const { store } = openSqliteStore()
  const state = { name: "mail", scopes: ["mail.read"], status: "connected" as const, updatedAt: "2026-09-30T00:00:00Z" }
  expect(await store.state.putForToken(state, null)).toBe(true)
  const first = await store.secrets.replace({ key: "connection/mail", value: "token-one", expectedRevision: null })
  expect(await store.state.putForToken(state, null)).toBe(false)
  expect(await store.state.putForToken(state, first.revision)).toBe(true)
  const second = await store.secrets.replace({ key: "connection/mail", value: "token-two", expectedRevision: first.revision })
  expect(await store.state.putForToken({ ...state, status: "revoked" }, second.revision)).toBe(true)
  expect(await store.state.putForToken(state, first.revision)).toBe(false)
  expect(await store.state.get("mail")).toMatchObject({ status: "revoked" })
})

it.each(["pending", "executed"] as const)("paginates %s approvals without skipping or repeating entries", async (status) => {
  const { store } = openSqliteStore()
  for (let index = 0; index < 205; index++) {
    await store.approvals.create(pendingApproval({ action: "mail.write", id: `approval-${index}`, status }))
  }
  await store.approvals.create(pendingApproval({ action: "calendar.write", id: "other-connection", name: "calendar", status }))
  const first = await store.approvals.list({ name: "mail", status })
  expect(first.approvals.map(approval => approval.id)).toEqual(Array.from({ length: 100 }, (_, index) => `approval-${204 - index}`))
  expect(first.nextCursor).toBe("approval-105")
  const second = await store.approvals.list({ name: "mail", status, before: first.nextCursor })
  expect(second.approvals.map(approval => approval.id)).toEqual(Array.from({ length: 100 }, (_, index) => `approval-${104 - index}`))
  expect(second.nextCursor).toBe("approval-5")
  const last = await store.approvals.list({ name: "mail", status, before: second.nextCursor })
  expect(last.approvals.map(approval => approval.id)).toEqual(["approval-4", "approval-3", "approval-2", "approval-1", "approval-0"])
  expect(last.nextCursor).toBeUndefined()
  if (status === "pending") expect(await store.approvals.pendingCounts(["mail", "calendar"])).toEqual({ mail: 205, calendar: 1 })
})

it("limits pending approvals per actor and Connection until a manager decides", async () => {
  const { store } = openSqliteStore()
  for (let index = 0; index < 500; index++) {
    await store.approvals.create(pendingApproval({ id: `pending-${index}` }))
  }
  const next = pendingApproval({ id: "next" })
  await expect(store.approvals.create(next)).rejects.toMatchObject({ code: "CONNECTIONS_UNAVAILABLE", message: expect.stringContaining("500") })
  expect(await store.approvals.get(next.id)).toBeUndefined()
  await store.approvals.create(pendingApproval({ id: "other-actor", actor: "agent:other" }))
  await store.approvals.create(pendingApproval({ id: "other-connection", name: "calendar" }))
  await store.approvals.transition("pending-0", "pending", "denied")
  await store.approvals.create(next)
  expect(await store.approvals.get(next.id)).toMatchObject({ status: "pending" })
})

it("removes expired tool requests while keeping pending decisions and running calls", async () => {
  const { store, client } = openSqliteStore({ activityRetention: false })
  await store.approvals.create(pendingApproval({ action: "fetch", input: { kind: "fetch", tool: "save" } }))
  await client.execute("UPDATE vitehub_connection_approvals SET execution_expires_at = NULL")
  await store.approvals.create(pendingApproval({ id: "ordinary" }))
  await store.approvals.create(pendingApproval({ id: "running" }))
  await store.approvals.transition("running", "pending", "approved", { executionExpiresAt: "2026-09-30T00:16:00.000Z" })
  await store.approvals.recover("2026-09-30T00:14:59.999Z")
  expect(await store.approvals.get("approval-1")).toBeDefined()
  await store.approvals.recover("2026-09-30T00:15:00.000Z")
  expect(await store.approvals.get("approval-1")).toBeUndefined()
  expect(await store.approvals.get("ordinary")).toMatchObject({ status: "pending" })
  expect(await store.approvals.get("running")).toMatchObject({ status: "approved" })
})

it("applies the activity limits to finished decisions per owner", async () => {
  const { db } = openSqliteStore()
  const open = (owner: string) => createDatabaseConnectionStore({ activityRetention: { maxAge: "1d", maxRecords: 2 }, db, encryptionKeys: [TEST_KEY], owner })
  const first = open("first")
  const second = open("second")
  for (const store of [first, second]) {
    for (const status of ["denied", "executed", "failed"] as const) {
      await store.approvals.create(pendingApproval({ id: status, status }))
    }
  }
  await first.approvals.recover("2026-09-30T00:10:00.000Z")
  expect(await first.approvals.get("denied")).toBeUndefined()
  expect(await first.approvals.get("executed")).toBeDefined()
  expect(await second.approvals.get("denied")).toBeDefined()
  await first.approvals.recover("2026-10-01T00:10:00.000Z")
  expect((await first.approvals.list({})).approvals).toHaveLength(0)
})

it("rejects a tool request at its deadline without listing it first", async () => {
  const { runtime, store, provider, now } = await connectMail(mailConnection({ server: { write: ["fetch"] } }))
  const token = await store.secrets.read("connection/mail")
  const { grantId } = parseToken(token!.value, "mail")
  const request = pendingApproval({
    action: "fetch", actor: "server", createdAt: new Date(now.value),
    input: { grantId, kind: "fetch", method: "POST", tool: "save", url: MAIL_MODIFY_URL },
  })
  await store.approvals.create(request)
  const before = provider.calls.length
  now.value += 15 * 60_000
  await expect(runtime.approve({ actor: "user:owner", id: request.id })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
  expect(provider.calls).toHaveLength(before)
  expect(await store.approvals.get(request.id)).toBeUndefined()
})

it("classifies ordinary legacy fetch approvals only once", async () => {
  const { store } = openSqliteStore()
  const classify = vi.fn(async () => false)
  const fetch = pendingApproval({ action: "fetch", input: { kind: "fetch" } })
  await store.approvals.create(fetch)
  await store.approvals.create({ ...fetch, id: "new" }, classify)
  await store.approvals.recover("2026-09-30T00:15:00.000Z", classify)
  await store.approvals.recover("2026-09-30T00:16:00.000Z", classify)
  expect(classify).toHaveBeenCalledTimes(1)
  expect(await store.approvals.pendingCounts(["mail"])).toEqual({ mail: 2 })
})

it("retries legacy tool classification after a definition load failure", async () => {
  const { store } = openSqliteStore()
  const body = JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: "save" } })
  await store.approvals.create(pendingApproval({ action: "fetch", input: { kind: "fetch", method: "POST", url: "https://mail.example.com/mcp", body } }))
  const unavailable = legacyToolMatcher(async () => { throw new Error("unavailable") })
  await store.approvals.recover("2026-09-30T00:15:00.000Z", unavailable)
  expect(await store.approvals.get("approval-1")).toBeDefined()
  await store.approvals.recover("2026-09-30T00:16:00.000Z", async () => true)
  expect(await store.approvals.get("approval-1")).toBeUndefined()
})

it("skips unreadable legacy requests while pruning other tools", async () => {
  const { client, store } = openSqliteStore()
  const fetch = pendingApproval({ action: "fetch", input: { kind: "fetch" } })
  await store.approvals.create(fetch)
  await store.approvals.create({ ...fetch, id: "second" })
  await client.execute("UPDATE vitehub_connection_approvals SET input = 'invalid' WHERE id = 'approval-1'")
  await store.approvals.recover("2026-09-30T00:15:00.000Z", async () => true)
  expect(await store.approvals.get("second")).toBeUndefined()
  expect(await store.approvals.pendingCounts(["mail"])).toEqual({ mail: 1 })
})
