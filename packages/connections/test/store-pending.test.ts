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

it("reads pending approvals written before sealing", async () => {
  const { client, store } = openSqliteStore()
  const approval = pendingApproval({ input: { value: "existing" } })
  await store.approvals.create(approval)
  await client.execute({ sql: "UPDATE vitehub_connection_approvals SET input = ?", args: [JSON.stringify(approval.input)] })
  expect((await store.approvals.list({})).approvals).toEqual([approval])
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
