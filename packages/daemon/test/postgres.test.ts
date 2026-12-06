import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

import postgres from "postgres"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { daemonTable } from "../src/database.ts"
import { daemonLeaseKey } from "../src/runtime.ts"

import type { ChildProcess } from "node:child_process"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const fixture = fileURLToPath(new URL("./fixtures/postgres-host.mjs", import.meta.url))
const ttlMs = 2_000
const intervalMs = 250
const name = `reader-${process.pid}`

vi.setConfig({ testTimeout: 60_000 })

interface Line { instance: string, at: number, ready?: boolean, started?: boolean, cursor?: number, closed?: boolean, exited?: boolean }

interface Server { name: string, process: ChildProcess, lines: Line[], next: (match: (line: Line) => boolean) => Promise<Line> }

describe.skipIf(!url)("one Daemon holder across servers on a Postgres server", () => {
  const servers: Server[] = []
  let sql: ReturnType<typeof postgres>

  function start(instance: string): Server {
    const child = spawn(process.execPath, ["--no-warnings", "--experimental-transform-types", fixture, url!, name, String(ttlMs), String(intervalMs)], {
      env: { ...process.env, VITEHUB_INSTANCE_ID: instance },
      stdio: ["ignore", "pipe", "inherit"],
    })
    const lines: Line[] = []
    const waiters: { match: (line: Line) => boolean, resolve: (line: Line) => void }[] = []
    createInterface({ input: child.stdout! }).on("line", (text) => {
      if (!text.startsWith("{")) return
      const line: Line = JSON.parse(text)
      lines.push(line)
      for (const waiter of waiters.filter(waiter => waiter.match(line))) {
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve(line)
      }
    })
    const next = (match: (line: Line) => boolean) => new Promise<Line>((resolve, reject) => {
      const found = lines.find(match)
      if (found) return resolve(found)
      waiters.push({ match, resolve })
      child.once("exit", code => reject(new Error(`The server ${instance} exited with ${code} before the expected line.`)))
    })
    const server = { name: instance, process: child, lines, next }
    servers.push(server)
    return server
  }

  const started = (list: Server[]) => list.flatMap(server => server.lines.filter(line => line.started))

  beforeAll(async () => {
    sql = postgres(url!, { max: 1, onnotice: () => {} })
    await sql.unsafe(`DELETE FROM vitehub_leases WHERE key = '${daemonLeaseKey(name)}'`).catch(() => undefined)
    await sql.unsafe(`DELETE FROM ${daemonTable} WHERE name = '${name}'`).catch(() => undefined)
  })

  afterEach(() => {
    for (const server of servers.splice(0)) server.process.kill("SIGKILL")
  })

  afterAll(async () => {
    await sql.end()
  })

  it("runs on one server, hands over after SIGTERM, takes over after a crash, and keeps the state", async () => {
    const all = ["server-a", "server-b", "server-c"].map(start)
    await Promise.all(all.map(server => server.next(line => line.ready === true)))
    const first = await Promise.race(all.map(server => server.next(line => line.started === true)))
    await new Promise(resolve => setTimeout(resolve, 4 * intervalMs))
    expect(started(all)).toEqual([first])
    expect(first.cursor).toBeUndefined()
    const [lease] = await sql.unsafe(`SELECT owner FROM vitehub_leases WHERE key = '${daemonLeaseKey(name)}'`)
    expect(lease).toMatchObject({ owner: first.instance })

    const holder = all.find(server => server.name === first.instance)!
    holder.process.kill("SIGTERM")
    const closed = await holder.next(line => line.closed === true)
    await holder.next(line => line.exited === true)
    const rest = all.filter(server => server !== holder)
    const second = await Promise.race(rest.map(server => server.next(line => line.started === true)))
    expect(second.at).toBeGreaterThanOrEqual(closed.at)
    expect(second.cursor).toBe(1)

    const next = rest.find(server => server.name === second.instance)!
    await vi.waitFor(async () => expect(await sql.unsafe(`SELECT state FROM ${daemonTable} WHERE name = '${name}'`)).toEqual([{ state: "{\"cursor\":2}" }]))
    next.process.kill("SIGKILL")
    const killedAt = Date.now()
    const last = rest.find(server => server !== next)!
    const third = await last.next(line => line.started === true)
    expect(third.at - killedAt).toBeLessThan(ttlMs + intervalMs + 1_500)
    expect(third.cursor).toBe(2)

    await vi.waitFor(async () => {
      const [record] = await sql.unsafe(`SELECT holder, status, restarts, state FROM ${daemonTable} WHERE name = '${name}'`)
      expect(record).toMatchObject({ holder: last.name, status: "running", restarts: 2, state: "{\"cursor\":3}" })
    })
    process.stdout.write(`Daemon takeover after a crash took ${third.at - killedAt} ms with a ${ttlMs} ms Lease\n`)
  })
})
