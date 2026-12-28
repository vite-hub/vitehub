import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"

const lockHeldMs = 1_500
const timestamp = "2026-10-05T00:00:00.000Z"
let directory: string
let url: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vitehub-sqlite-lock-"))
  url = `file:${join(directory, "agent.db")}`
})

afterEach(async () => {
  await rm(directory, { force: true, recursive: true })
})

const holdLock = `
  import { createClient } from "@libsql/client"
  const transaction = await createClient({ url: process.argv[1] }).transaction("write")
  process.stdout.write("locked")
  setTimeout(() => { void transaction.commit() }, ${lockHeldMs})
`

async function whileAnotherProcessWrites<T>(operation: () => T | Promise<T>): Promise<T> {
  const other = spawn(process.execPath, ["--input-type=module", "--eval", holdLock, url], { cwd: import.meta.dirname, stdio: ["ignore", "pipe", "inherit"] })
  const exited = once(other, "exit")
  await once(other.stdout, "data")
  const result = await operation()
  expect(await exited).toEqual([0, null])
  return result
}

describe("a local SQLite file that another process has locked", () => {
  it("waits before it claims, records and releases an Agent Invocation", async () => {
    const store = createLibsqlAgentInvocationStore({ url })
    await store.create({ agentName: "review", createdAt: timestamp, id: "run-1", observations: [], status: "running", traceId: "trace-1", updatedAt: timestamp })

    expect(await whileAnotherProcessWrites(() => store.claim("run-1", "owner-1", 60_000))).toBe(true)
    expect(await whileAnotherProcessWrites(() => store.putStep("run-1", "owner-1", { key: "step-1", value: "{}" }))).toBe(true)
    await whileAnotherProcessWrites(() => store.release("run-1", "owner-1"))
    expect(await store.claim("run-1", "owner-2", 60_000)).toBe(true)
  })

  it("waits before it extends an Agent State lock and removes expired state", async () => {
    const state = createLibsqlAgentState({ url })
    await state.connect()
    try {
      const lock = await state.acquireLock("thread-1", 60_000)
      expect(await whileAnotherProcessWrites(() => state.extendLock(lock!, 60_000))).toBe(true)
      await whileAnotherProcessWrites(() => state.cleanupExpiredState())
    }
    finally {
      await state.disconnect()
    }
  })
})
