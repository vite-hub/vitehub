import { expect, it } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { openSqliteStore, pendingApproval, TEST_KEY } from "./support/store.ts"

it("seals pending inputs and verifiers with the current store key", async () => {
  const { client, db, store } = openSqliteStore()
  const approval = pendingApproval({ input: { value: "draft message" } })
  const authorization = { actor: "user:owner", expiresAt: Date.now() + 60_000, name: "mail", redirectUri: "https://app.example/callback", state: "pending", verifier: "pending-verifier" }
  await store.approvals.create(approval)
  await store.authorizations.put(authorization)
  const inputs = await client.execute("SELECT input FROM vitehub_connection_approvals")
  const verifiers = await client.execute("SELECT verifier FROM vitehub_connection_authorizations")
  expect.soft(inputs.rows[0]?.input).not.toContain("draft message")
  expect.soft(verifiers.rows[0]?.verifier).not.toContain(authorization.verifier)
  const rotated = createDatabaseConnectionStore({ db, encryptionKeys: [new Uint8Array(32).fill(8), TEST_KEY] })
  expect(await rotated.approvals.get(approval.id)).toEqual(approval)
  expect(await rotated.rotate!()).toEqual({ rotated: 2, skipped: 0 })
  const current = createDatabaseConnectionStore({ db, encryptionKeys: [new Uint8Array(32).fill(8)] })
  expect(await current.approvals.get(approval.id)).toEqual(approval)
  expect(await current.authorizations.take(authorization.state)).toEqual(authorization)
})

it("lists an approval that is not sealed without its input, and lets a manager only deny it", async () => {
  const { client, store } = openSqliteStore()
  const unsealed = pendingApproval({ id: "unsealed", input: { value: "from an old release" } })
  const sealed = pendingApproval({ id: "sealed", input: { value: "current" } })
  await store.approvals.create(unsealed)
  await store.approvals.create(sealed)
  await client.execute({ sql: "UPDATE vitehub_connection_approvals SET input = ? WHERE id = 'unsealed'", args: [JSON.stringify(unsealed.input)] })
  expect((await store.approvals.list({})).approvals).toEqual([sealed, { ...unsealed, input: undefined }])
  await expect(store.approvals.transition("unsealed", "pending", "approved")).rejects.toMatchObject({
    code: "CONNECTIONS_INVALID_APPROVAL",
    fix: expect.stringContaining("Deny the request"),
    message: expect.stringContaining("not sealed"),
  })
  expect((await store.approvals.get("unsealed"))?.status).toBe("pending")
  expect(await store.approvals.transition("unsealed", "pending", "denied")).toMatchObject({ status: "denied" })
})

it("refuses a sign-in verifier that is not sealed", async () => {
  const { client, store } = openSqliteStore()
  await store.authorizations.put({ actor: "user:owner", expiresAt: Date.now() + 60_000, name: "mail", redirectUri: "https://app.example/callback", state: "pending", verifier: "pending-verifier" })
  await client.execute("UPDATE vitehub_connection_authorizations SET verifier = 'another-verifier'")
  await expect(store.authorizations.take("pending")).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_STORED_DATA" })
})

it("does not seal values of another origin when it rotates", async () => {
  const { client, db, store } = openSqliteStore()
  await store.approvals.create(pendingApproval({ id: "unsealed" }))
  await store.approvals.create(pendingApproval({ id: "sealed" }))
  await client.execute("UPDATE vitehub_connection_approvals SET input = '{}' WHERE id = 'unsealed'")
  const rotated = createDatabaseConnectionStore({ db, encryptionKeys: [new Uint8Array(32).fill(8), TEST_KEY] })
  expect(await rotated.rotate!()).toEqual({ rotated: 1, skipped: 1 })
  await expect(rotated.approvals.transition("unsealed", "pending", "approved")).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_APPROVAL" })
})

it("keeps sign-ins and approvals pending when a worker lacks the sealing key", async () => {
  const { db, store } = openSqliteStore()
  const worker = createDatabaseConnectionStore({ db, encryptionKeys: [new Uint8Array(32).fill(8)] })
  const approval = pendingApproval()
  const authorization = { actor: "user:owner", expiresAt: Date.now() + 60_000, name: "mail", redirectUri: "https://app.example/callback", state: "pending", verifier: "pending-verifier" }
  await store.approvals.create(approval)
  await store.authorizations.put(authorization)
  await expect(worker.approvals.transition(approval.id, "pending", "approved")).rejects.toThrow()
  await expect(worker.authorizations.take(authorization.state)).rejects.toThrow()
  expect(await store.approvals.transition(approval.id, "pending", "approved")).toEqual({ ...approval, status: "approved" })
  expect(await store.authorizations.take(authorization.state)).toEqual(authorization)
})
