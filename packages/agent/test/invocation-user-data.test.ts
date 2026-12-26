import { join } from "node:path"

import { createClient } from "@libsql/client"
import { viteHubUserData } from "@vite-hub/internal/runtime/user-data"
import { describe, expect, it, vi } from "vitest"

import { defineAgent } from "../src/index.ts"
import { runAgentWithContext } from "../src/internal/agent-run.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { registerAgentUserData } from "../src/invocations/user-data.ts"
import { tempDir } from "./support/temp-dir-g.ts"

import type { AgentInvoker } from "../src/index.ts"

const timestamp = "2026-10-05T00:00:00.000Z"

async function journal() {
  const client = createClient({ url: `file:${join(await tempDir("vitehub-agent-user-data-"), "journal.db")}` })
  const store = createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false })
  return { client, store, invocations: defineAgentInvocations({ store }) }
}

function agentFor(invocations: ReturnType<typeof defineAgentInvocations>, run: (invoker: AgentInvoker, signal?: AbortSignal) => string | Promise<string> = () => "done") {
  let invoker: AgentInvoker = { id: "anonymous", kind: "anonymous" }
  const agent = defineAgent({
    driver: { run: ({ invoker, input }) => run(invoker, input.abortSignal) },
    invocations,
    invoker: { resolve: () => invoker },
    runtime: false,
  })
  return {
    agent,
    run: (next: AgentInvoker) => {
      invoker = next
      return runAgentWithContext(agent, { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() }, { prompt: "Hello" })
    },
  }
}

async function remaining(invocations: ReturnType<typeof defineAgentInvocations>) {
  const { invocations: records } = await invocations.list({ limit: 50 })
  return records.map(record => record.authUserId ?? `none:${record.id}`).sort()
}

describe("Agent Invocation user data", () => {
  it("keeps memory journal cursors and other users' records when deleting interleaved runs", async () => {
    const store = createMemoryAgentInvocationStore()
    const invocations = defineAgentInvocations({ store })
    for (const id of ["a", "b", "c", "d", "e"]) {
      await store.create({
        authUserId: id === "b" || id === "d" ? "remove" : "keep",
        createdAt: timestamp, id, observations: [], status: id === "b" ? "running" : "completed", traceId: id, updatedAt: timestamp,
      })
    }
    const first = await store.list({ limit: 2 })
    expect(first.invocations.map(run => run.id)).toEqual(["e", "d"])
    expect(await store.claim("b", "owner", 30_000)).toBe(true)
    expect(await store.putStep("b", "owner", { key: "step", value: "private" })).toBe(true)
    expect(await invocations.deleteUser("remove")).toEqual(["b", "d"])
    expect(await invocations.deleteUser("remove")).toEqual([])
    expect(await store.getSteps("b")).toEqual([])
    expect(await store.getClaimToken("b")).toBeUndefined()
    const next = await store.list({ cursor: first.cursor, limit: 2 })
    expect(next.invocations.map(run => run.id)).toEqual(["c", "a"])
    expect(await store.delete("c")).toBe("deleted")
    expect((await store.list()).invocations.map(run => run.id)).toEqual(["e", "a"])
  })

  it("deletes the records of one Auth user and keeps other users, other invokers, and old records", async () => {
    const { client, store, invocations } = await journal()
    const { agent, run } = agentFor(invocations)
    await run({ id: "user-1", kind: "authUser" })
    await run({ id: "chat-1", kind: "chat", meta: { authUserId: "user-1" } })
    await run({ id: "user-2", kind: "authUser" })
    await run({ id: "user-1", kind: "user" })
    await store.create({ agentName: "agent", createdAt: timestamp, id: "old", observations: [], status: "completed", traceId: "old", updatedAt: timestamp })
    expect(await remaining(invocations)).toEqual(expect.arrayContaining(["user-1", "user-1", "user-2", "none:old"]))

    const app = {}
    registerAgentUserData(app, { agent: () => agent })
    const [data] = viteHubUserData(app)
    expect(data).toMatchObject({ owner: "agent" })
    await data!.delete("user-1")
    await data!.delete("user-1")

    const left = await remaining(invocations)
    expect(left.filter(owner => owner === "user-1")).toEqual([])
    expect(left).toContain("user-2")
    expect(left).toContain("none:old")
    expect(left).toHaveLength(3)
    const orphans = await client.execute("SELECT COUNT(*) AS count FROM vitehub_agent_invocations_steps WHERE id NOT IN (SELECT id FROM vitehub_agent_invocations)")
    expect(orphans.rows[0]?.count).toBe(0)
  })

  it("keeps ownership distinct when one user ID is the first 512 characters of another", async () => {
    const { invocations } = await journal()
    const { run } = agentFor(invocations)
    const prefix = "a".repeat(512)
    const owner = `${prefix}b`
    await run({ id: prefix, kind: "authUser" })
    await run({ id: "chat-1", kind: "chat", meta: { authUserId: owner } })

    expect(await invocations.deleteUser(prefix)).toHaveLength(1)
    expect(await remaining(invocations)).toEqual([owner])
    expect(await invocations.deleteUser(owner)).toHaveLength(1)
  })

  it("keeps whitespace in Auth ownership keys", async () => {
    const { invocations } = await journal()
    const { run } = agentFor(invocations)
    await run({ id: "user-1", kind: "authUser" })
    await run({ id: "user-1 ", kind: "authUser" })
    await run({ id: "chat-1", kind: "chat", meta: { authUserId: "user-1 " } })

    expect(await invocations.deleteUser("user-1")).toHaveLength(1)
    expect(await remaining(invocations)).toEqual(["user-1 ", "user-1 "])
    expect(await invocations.deleteUser("user-1 ")).toHaveLength(2)
  })

  it("persists ownership on later writes if the first ownership update fails", async () => {
    const { store, invocations } = await journal()
    const update = store.update.bind(store)
    let missed = false
    vi.spyOn(store, "update").mockImplementation((id, input, claimId) => {
      if (!missed && input.authUserId) {
        missed = true
        return undefined
      }
      return update(id, input, claimId)
    })
    await agentFor(invocations).run({ id: "user-1", kind: "authUser" })
    expect(missed).toBe(true)
    expect(await invocations.deleteUser("user-1")).toHaveLength(1)
  })

  it("signals cancellation of a running invocation of the user and does not write its record back", async () => {
    const { invocations } = await journal()
    let started!: () => void
    let release!: () => void
    const running = new Promise<void>(resolve => started = resolve)
    let signal: AbortSignal | undefined
    const { run } = agentFor(invocations, async (_, abortSignal) => {
      signal = abortSignal
      started()
      await new Promise<void>(resolve => release = resolve)
      return "late"
    })
    const result = run({ id: "user-1", kind: "authUser" }).catch((error: unknown) => error)
    await running

    expect(await invocations.deleteUser("user-1")).toHaveLength(1)
    expect(signal?.aborted).toBe(true)
    release()
    await result

    expect((await invocations.list({ limit: 10 })).invocations).toEqual([])
  })
})
