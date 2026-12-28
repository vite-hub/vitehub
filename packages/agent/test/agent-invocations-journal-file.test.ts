import { chmod, mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createClient } from "@libsql/client"
import { afterEach, describe, expect, it, vi } from "vitest"

import { runAgentInvocationsCli } from "../src/internal/agent-invocations-cli.ts"
import { openAgentInvocationJournalFile } from "../src/internal/agent-invocations-journal-file.ts"
import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"
import { tempDir } from "./support/temp.ts"

import type { AgentInvocationStoreCreateInput } from "../src/invocations.ts"

function stream() {
  let value = ""
  return {
    output: () => value,
    write(chunk: string | Uint8Array) {
      value += String(chunk)
      return true
    },
  }
}

afterEach(async () => {
  vi.doUnmock("node:sqlite")
  vi.resetModules()
})

async function temporaryDirectory() {
  const directory = await tempDir("vitehub-invocation-journal-file-")
  return directory
}

const observation = (sequence: number, name: string) => ({ name, sequence, timestamp: `2026-10-06T10:00:0${sequence}.000Z`, type: "run" as const })

function invocation(id: string, status: AgentInvocationStoreCreateInput["status"], observations = [observation(1, "agent.invocation.start")]): AgentInvocationStoreCreateInput {
  return { agentName: "support", createdAt: "2026-10-06T10:00:00.000Z", id, observations, status, traceId: `trace-${id}`, updatedAt: "2026-10-06T10:01:00.000Z" }
}

async function storeJournal(file?: string) {
  const path = file ?? join(await temporaryDirectory(), "console.sqlite")
  const store = createLibsqlAgentInvocationStore({ maxAge: false, maxRecords: false, url: `file:${path}` })
  await store.create(invocation("first", "completed"))
  await store.create(invocation("second", "running"))
  await store.update("second", { appendObservation: { attributes: { "vitehub.observation.id": "obs-2" }, name: "agent.message.delta", timestamp: "2026-10-06T10:00:02.000Z", type: "run" }, timestamp: "2026-10-06T10:01:00.000Z" })
  const appended = new DatabaseSync(path, { readOnly: true })
  expect(appended.prepare("SELECT COUNT(*) AS count FROM vitehub_agent_invocations_observations").get()?.count).toBe(1)
  appended.close()
  return path
}

async function run(args: string[], env: NodeJS.ProcessEnv = {}, sleep: (milliseconds: number) => Promise<void> = async () => undefined, rootDir?: string) {
  const stdout = stream()
  const stderr = stream()
  const fetch = vi.fn()
  const exitCode = await runAgentInvocationsCli(args, { env, ...(rootDir ? { rootDir } : {}), stderr, stdout }, { fetch: fetch as unknown as typeof globalThis.fetch, sleep })
  expect(fetch).not.toHaveBeenCalled()
  return { exitCode, stderr: stderr.output(), stdout: stdout.output() }
}

describe("vitehub agent invocations --database", () => {
  it("lists a store journal newest first and filters by status", async () => {
    const path = await storeJournal()
    const all = await run(["list", "--database", path, "--json"])
    expect(all.exitCode).toBe(0)
    expect(JSON.parse(all.stdout).invocations.map((record: { id: string }) => record.id)).toEqual(["second", "first"])

    const running = await run(["list", "--database", `file:${path}`, "--status", "running"])
    expect(running.stdout).toBe("second running 2026-10-06T10:01:00.000Z\n")

    const page = await run(["list", "--database", path, "--limit", "1", "--json"])
    expect(JSON.parse(page.stdout)).toMatchObject({ cursor: expect.any(String), invocations: [{ id: "second" }] })
  })

  it.each([true, false])("pages mixed statuses across an exclusive cursor with a status index: %s", async (indexed) => {
    const path = await storeJournal()
    const db = new DatabaseSync(path)
    try {
      if (!indexed) db.exec("DROP INDEX vitehub_agent_invocations_status_sequence")
      db.prepare("INSERT INTO vitehub_agent_invocations (id, status, summary, record) VALUES (?, ?, ?, ?)").run("third", "completed", JSON.stringify(invocation("third", "completed")), "{}")
    }
    finally {
      db.close()
    }

    const file = await openAgentInvocationJournalFile(path)
    try {
      const first = file.list({ limit: 1, status: "completed" })
      expect(first).toMatchObject({ cursor: "3", invocations: [{ id: "third" }] })
      expect(file.list({ cursor: first.cursor, limit: 1, status: "completed" })).toMatchObject({ invocations: [{ id: "first" }] })
      expect(file.list({ cursor: first.cursor, limit: 1 })).toMatchObject({ cursor: "2", invocations: [{ id: "second" }] })
      expect(file.list({ cursor: "1", limit: 1 })).toEqual({ invocations: [] })
      expect(file.list({ cursor: "invalid", limit: 1 })).toEqual(file.list({ limit: 1 }))
    }
    finally {
      file.close()
    }
  })

  it("shows a running record with its inline and appended observations", async () => {
    const path = await storeJournal()
    const result = await run(["get", "second", "--database", path, "--json"])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      id: "second",
      observations: [{ name: "agent.invocation.start", sequence: 1 }, { name: "agent.message.delta", sequence: 2 }],
      status: "running",
    })
  })

  it("tails a finished record from the file", async () => {
    const path = await storeJournal()
    const result = await run(["tail", "first", "--database", path])
    expect(result).toMatchObject({ exitCode: 0, stdout: "1 2026-10-06T10:00:01.000Z agent.invocation.start\n" })
  })

  it("exports records from the requested local journal", async () => {
    const path = await storeJournal()
    const result = await run(["export", "--database", path])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim().split("\n").map(line => JSON.parse(line).id)).toEqual(["first", "second"])
  })

  it("waits against the journal file without requesting the local endpoint", async () => {
    const path = await storeJournal()
    const result = await run(["wait-idle", "--database", path, "--json"])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ event: "invocations.idle", stale: [{ id: "second" }] })
  })

  it("follows journal pages when waiting for an older active record", async () => {
    const path = join(await temporaryDirectory(), "paged.sqlite")
    const store = createLibsqlAgentInvocationStore({ maxAge: false, maxRecords: false, url: `file:${path}` })
    await store.create({ ...invocation("active", "running"), updatedAt: new Date().toISOString() })
    for (let index = 0; index < 100; index++) await store.create(invocation(`done-${index}`, "completed"))
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] })
    const result = await run(["wait-idle", "--database", path, "--timeout", "1ms", "--json"], {}, async (milliseconds) => {
      vi.setSystemTime(Date.now() + milliseconds)
    }).finally(() => vi.useRealTimers())
    expect(result.exitCode).toBe(1)
    expect(result.stdout.trim().split("\n").map(line => JSON.parse(line))).toMatchObject([
      { event: "invocations.waiting", active: [{ id: "active", status: "running" }] },
      { event: "invocations.timeout", active: [{ id: "active", status: "running" }] },
    ])
  })

  it("reads a read-only journal without writing to it", async () => {
    const path = join(await temporaryDirectory(), "journal.sqlite")
    const client = createClient({ url: `file:${path}` })
    await createLibsqlAgentInvocationStore({ client, maxAge: false, maxRecords: false, tablePrefix: "custom_" }).create(invocation("old", "failed"))
    await client.execute("PRAGMA journal_mode = DELETE")
    client.close()
    await chmod(path, 0o444)
    const before = await readFile(path)

    expect((await run(["list", "--database", path, "--table-prefix", "custom_"])).stdout).toBe("old failed 2026-10-06T10:01:00.000Z\n")
    const shown = await run(["get", "old", "--database", path, "--table-prefix", "custom_", "--json"])
    expect(JSON.parse(shown.stdout)).toMatchObject({ id: "old", observations: [{ name: "agent.invocation.start" }] })
    expect((await readFile(path)).equals(before)).toBe(true)
  })

  it.each([
    [["list", "--database", "missing.sqlite"], "No Agent Invocation journal exists at"],
    [["list", "--database", "libsql://journal.example.com"], "--database for list, show, tail, export, and wait-idle reads a local SQLite file. Use --url for a deployed app."],
    [["list", "--database", "journal.sqlite", "--url", "http://localhost:5173/api/invocations"], "Pass --url or --database, not both."],
    [["cancel", "ainv_1", "--database", "journal.sqlite"], "cancel needs the running app. Pass --url instead of --database."],
    [["list", "--database", "journal.sqlite", "--status", "stuck"], "--status must be one of pending, running, completed, failed, cancelled."],
  ])("rejects %j", async (args, message) => {
    const result = await run(args)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(message)
  })

  it("reports a missing table and a missing record", async () => {
    const path = join(await temporaryDirectory(), "empty.sqlite")
    new DatabaseSync(path).close()
    expect((await run(["list", "--database", path])).stderr).toContain(`[AGENT_INVOCATIONS_JOURNAL_TABLE_MISSING] No Agent Invocation journal table vitehub_agent_invocations exists in ${path}.\n├▶ fix: Pass \`--table-prefix\``)

    const journal = await storeJournal()
    expect((await run(["get", "unknown", "--database", journal])).stderr).toContain(`[AGENT_INVOCATION_NOT_FOUND] Agent Invocation unknown was not found in ${journal}.\n`)
  })

  it("explains that the runtime has no node:sqlite", async () => {
    const path = await storeJournal()
    vi.resetModules()
    vi.doMock("node:sqlite", () => {
      throw new Error("No such built-in module: node:sqlite")
    })
    const { runAgentInvocationsCli: runWithoutSqlite } = await import("../src/internal/agent-invocations-cli.ts")
    const stderr = stream()
    expect(await runWithoutSqlite(["list", "--database", path], { env: {}, stderr, stdout: stream() })).toBe(1)
    expect(stderr.output()).toContain("[AGENT_INVOCATIONS_NODE_SQLITE_MISSING] --database reads the journal with node:sqlite, which this runtime does not provide. Run the command with Node.js 24.15 or newer, or pass --url.\n")
  })
})

describe("vitehub agent invocations with --database", () => {
  async function project() {
    const rootDir = await temporaryDirectory()
    await mkdir(join(rootDir, ".vitehub/data"), { recursive: true })
    await storeJournal(join(rootDir, ".vitehub/data/agent-invocations.sqlite"))
    return rootDir
  }

  it("reads the explicitly selected project journal file for list, show, tail, export, and wait-idle", async () => {
    const rootDir = await project()
    const read = async (args: string[]) => await run([...args, "--database", ".vitehub/data/agent-invocations.sqlite"], {}, async () => undefined, rootDir)

    const list = await read(["list", "--json"])
    expect(list.exitCode, list.stderr).toBe(0)
    expect(JSON.parse(list.stdout).invocations.map((record: { id: string }) => record.id)).toEqual(["second", "first"])
    expect(JSON.parse((await read(["get", "second", "--json"])).stdout)).toMatchObject({ id: "second", status: "running" })
    expect(await read(["tail", "first"])).toMatchObject({ exitCode: 0, stdout: "1 2026-10-06T10:00:01.000Z agent.invocation.start\n" })
    expect((await read(["export"])).stdout.trim().split("\n").map(line => JSON.parse(line).id)).toEqual(["first", "second"])
    expect(JSON.parse((await read(["wait-idle", "--json"])).stdout)).toMatchObject({ event: "invocations.idle", stale: [{ id: "second" }] })
  })

  it("reads the file that VITEHUB_AGENT_INVOCATIONS_DATABASE_URL names", async () => {
    const path = await storeJournal()
    const result = await run(["list"], { VITEHUB_AGENT_INVOCATIONS_DATABASE_URL: `file:${path}` }, async () => undefined, await temporaryDirectory())
    expect(result).toMatchObject({ exitCode: 0, stdout: "second running 2026-10-06T10:01:00.000Z\nfirst completed 2026-10-06T10:01:00.000Z\n" })
  })

  it("names the selected journal when it does not exist", async () => {
    const rootDir = await temporaryDirectory()
    const result = await run(["list", "--database", ".vitehub/data/agent-invocations.sqlite"], {}, async () => undefined, rootDir)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(`[AGENT_INVOCATIONS_JOURNAL_MISSING] No Agent Invocation journal exists at ${join(rootDir, ".vitehub/data/agent-invocations.sqlite")}.\n`)
  })
})
