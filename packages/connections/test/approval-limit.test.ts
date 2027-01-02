import { expect, it } from "vitest"

import { agentEnvAccess } from "../../env/test/agent-access.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { rejection } from "./support/fs.ts"
import { connectMail } from "./support/runtime.ts"
import { openSqliteStore, pendingApproval, TEST_KEY } from "./support/store.ts"

const LIMIT = 500

it("stops an actor's write when 500 of its requests wait for approval", async () => {
  const test = await connectMail()
  for (let index = 0; index < LIMIT; index++) {
    await test.store.approvals.create(pendingApproval({ actor: "agent:labeller", createdAt: new Date(test.now.value), id: `waiting-${index}` }))
  }
  const modify = () => rejection(test.runtime.client("mail", { access: agentEnvAccess({ name: "labeller" }) }).call("mail.messages.modify", { id: "m1", userId: "me" }))
  const calls = test.provider.calls.length
  const error = await modify()
  expect(error).toMatchObject({ code: "CONNECTIONS_DENIED" })
  expect(error).toMatchObject({ message: expect.stringContaining("500 requests") })
  expect(test.provider.calls).toHaveLength(calls)
  expect(await test.store.approvals.pendingCounts(["mail"])).toEqual({ mail: LIMIT })

  await test.runtime.deny({ actor: "user:local", id: "waiting-0" })
  expect(await modify()).toMatchObject({ code: "CONNECTIONS_APPROVAL_REQUIRED" })
})

it("counts waiting requests per actor and Connection", async () => {
  const { store } = openSqliteStore()
  const results = await Promise.allSettled(Array.from({ length: LIMIT + 20 }, (_, index) => store.approvals.create(pendingApproval({ id: `waiting-${index}` }))))
  expect(results.filter(result => result.status === "rejected")).toHaveLength(20)
  await store.approvals.create(pendingApproval({ actor: "agent:other", id: "other-actor" }))
  await store.approvals.create(pendingApproval({ id: "other-connection", name: "calendar" }))
  expect(await store.approvals.pendingCounts(["mail", "calendar"])).toEqual({ calendar: 1, mail: LIMIT + 1 })
})

it("does not count tool requests that expired", async () => {
  const { store } = openSqliteStore()
  const request = pendingApproval({ action: "fetch", input: { kind: "fetch", tool: "save" } })
  for (let index = 0; index < LIMIT; index++) await store.approvals.create({ ...request, id: `tool-${index}` })
  await expect(store.approvals.create({ ...request, id: "early" })).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
  await store.approvals.create({ ...request, createdAt: new Date(request.createdAt.getTime() + 15 * 60_000), id: "later" })
  expect(await store.approvals.pendingCounts(["mail"])).toEqual({ mail: 1 })
})

it("counts every waiting request of an owner together", async () => {
  const { db } = openSqliteStore()
  const [first, second] = ["first", "second"].map(owner => createDatabaseConnectionStore({ db, encryptionKeys: [TEST_KEY], owner }))
  for (let index = 0; index < LIMIT; index++) {
    await first!.approvals.create(pendingApproval({ actor: `agent:${index % 3}`, id: `waiting-${index}`, name: index % 2 ? "mail" : "calendar" }))
  }
  await expect(first!.approvals.create(pendingApproval({ actor: "agent:new", id: "more", name: "files" }))).rejects.toMatchObject({
    code: "CONNECTIONS_DENIED",
    message: expect.stringContaining("This owner already has 500 requests"),
  })
  await second!.approvals.create(pendingApproval({ id: "other-owner" }))
})
