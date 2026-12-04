import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createMemoryStorage } from "../src/client/storage.ts"
import { createSyncStore } from "../src/client/store.ts"
import { defineSync } from "../src/define.ts"
import { syncRoute } from "../src/protocol.ts"
import { createFakeBrowser, createFakeBus } from "./client-harness.ts"
import { createHarness, origin } from "./handler-harness.ts"

import type { SyncLive, SyncLiveEntry, SyncLiveHeld } from "../src/client/live.ts"
import type { SyncMeta, SyncQueuedWrite, SyncStorage } from "../src/client/storage.ts"
import type { SyncOptimisticAction, SyncStoreWithReset } from "../src/client/store.ts"
import type { SyncWrite } from "../src/client/types.ts"
import type { SyncMutation, SyncMutationResult, SyncPullResponse, SyncPushRequest, SyncRow } from "../src/protocol.ts"
import type { FakeBrowser, FakeBus } from "./client-harness.ts"

const notes = sqliteTable("model_notes", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  body: text("body").notNull(),
  n: integer("n").notNull().default(0),
})

const ddl = "CREATE TABLE `model_notes` (`id` text PRIMARY KEY NOT NULL, `owner_id` text NOT NULL, `body` text NOT NULL, `n` integer DEFAULT 0 NOT NULL)"

const definition = defineSync({
  table: notes,
  where: ({ user }) => user ? { ownerId: user.id } : false,
  actions: {
    bump: async ({ get, update, refuse }, { id }: { id: string, token: number }) => {
      const row = await get(id)
      if (!row) return refuse("The note is gone.")
      update(id, { n: row.n + 1 })
      return row.n + 1
    },
  },
})

type Note = {
  id: string
  ownerId: string
  body: string
  n: number
}

const bump: SyncOptimisticAction = (local, args) => {
  const id = String(Reflect.get(Object(args), "id"))
  const row = local.get(id)
  if (row) local.update(id, { n: Number(row.n ?? 0) + 1 })
}

const user = "ada"
const keys = ["a1", "g1", "m1", "z1"]
const devices = [0, 1]
const fillers = Array.from({ length: 500 }, (_, index) => `f${String(index).padStart(3, "0")}`)

type Command =
  | { kind: "insert" | "update" | "delete" | "bump", device: number, key: string }
  | { kind: "retry" | "dismiss", device: number, pick: number }
  | { kind: "serverWrite", key: string, owner: string }
  | { kind: "serverRemove", key: string }
  | { kind: "compact" }
  | { kind: "offline" | "online" | "lose" | "fire" | "refresh" | "reload" | "liveOpen" | "liveEmit", device: number }
  | { kind: "hold", device: number, phase: "before" | "after" }
  | { kind: "release", pick: number }
  | { kind: "liveDeliver", device: number, pick: number, keep: boolean }
  | { kind: "rest" }

const device = fc.constantFrom(...devices)
const key = fc.constantFrom(...keys)
const pick = fc.nat({ max: 7 })
const on = <TKind extends string>(kind: TKind) => fc.record({ kind: fc.constant(kind), device })
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("insert"), device, key }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constantFrom("update", "bump"), device, key }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("delete"), device, key }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constantFrom("retry", "dismiss"), device, pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("serverWrite"), key, owner: fc.constantFrom(user, "bob") }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("serverRemove"), key }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("compact") }), weight: 1 },
  { arbitrary: fc.oneof(on("offline"), on("online"), on("lose"), on("fire"), on("refresh"), on("reload")), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("hold"), device, phase: fc.constantFrom("before", "after") }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("release"), pick }), weight: 3 },
  { arbitrary: fc.oneof({ arbitrary: on("liveOpen"), weight: 1 }, { arbitrary: on("liveEmit"), weight: 3 }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("liveDeliver"), device, pick, keep: fc.boolean() }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("rest") }), weight: 1 },
)

const filled = fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, { arbitrary: fc.constant(true), weight: 1 })

function canonical(row: SyncRow): string {
  return JSON.stringify({ id: row.id, ownerId: row.ownerId, body: row.body, n: row.n })
}

function sorted(rows: Iterable<SyncRow>): SyncRow[] {
  return [...rows].map(row => ({ ...row })).sort((a, b) => String(a.id) < String(b.id) ? -1 : 1)
}

class ServerModel {
  readonly rows = new Map<string, Note>()
  readonly ledger = new Map<string, unknown>()
  readonly versions = new Set<string>()

  put(row: Note): void {
    this.rows.set(row.id, row)
    this.versions.add(canonical({ ...row }))
  }

  scoped(): Note[] {
    return [...this.rows.values()].filter(row => row.ownerId === user)
  }

  apply(mutation: SyncMutation): SyncMutationResult {
    const { id } = mutation
    if (this.ledger.has(id)) {
      const result = this.ledger.get(id)
      return result === undefined ? { id, status: "duplicate" } : { id, status: "duplicate", result }
    }
    const rejected = (code: "SYNC_KEY_EXISTS" | "SYNC_NOT_FOUND" | "SYNC_ACTION_REFUSED"): SyncMutationResult => ({ id, status: "rejected", error: { code, message: "" } })
    let result: unknown
    if (mutation.op === "insert") {
      const key = String(mutation.value.id)
      if (this.rows.has(key)) return rejected("SYNC_KEY_EXISTS")
      this.put({ id: key, ownerId: String(mutation.value.ownerId), body: String(mutation.value.body), n: 0 })
    }
    else {
      const row = this.rows.get(mutation.op === "action" ? String(Reflect.get(Object(mutation.args), "id")) : mutation.key)
      const visible = row?.ownerId === user ? row : undefined
      if (mutation.op === "update") {
        if (!visible) return rejected("SYNC_NOT_FOUND")
        this.put({ ...visible, body: String(mutation.patch.body) })
      }
      else if (mutation.op === "delete") {
        if (visible) this.rows.delete(visible.id)
      }
      else {
        if (!visible) return rejected("SYNC_ACTION_REFUSED")
        result = visible.n + 1
        this.put({ ...visible, n: visible.n + 1 })
      }
    }
    this.ledger.set(id, result)
    return result === undefined ? { id, status: "applied" } : { id, status: "applied", result }
  }
}

function expectedView(stored: { meta: SyncMeta | undefined, rows: [string, SyncRow][], writes: SyncQueuedWrite[] }): SyncRow[] {
  const { meta } = stored
  const rows = new Map(stored.rows)
  const single = Object.fromEntries(Object.entries(meta?.scope.values ?? {}).filter(([, value]) => !Array.isArray(value)))
  for (const write of stored.writes) {
    if (write.error || (write.account !== null && write.account !== meta?.account)) continue
    if (write.op === "insert") rows.set(write.key, { ...meta?.defaults, ...single, ...write.value, id: write.key })
    else if (write.op === "delete") rows.delete(write.key)
    else {
      const target = write.op === "update" ? write.key : String(Reflect.get(Object(write.args), "id"))
      const row = rows.get(target)
      if (!row) continue
      rows.set(target, write.op === "update" ? { ...row, ...write.patch } : { ...row, n: Number(row.n ?? 0) + 1 })
    }
  }
  return sorted(rows.values())
}

function tokenOf(mutation: SyncMutation): number | undefined {
  if (mutation.op === "insert") return Number(String(mutation.value.body).slice(1))
  if (mutation.op === "update") return Number(String(mutation.patch.body).slice(1))
  if (mutation.op === "action") return Number(Reflect.get(Object(mutation.args), "token"))
  return undefined
}

interface Held {
  device: number
  release: () => void
}

interface Net {
  offline: boolean
  lose: boolean
  hold: "before" | "after" | undefined
}

interface Tab {
  store: SyncStoreWithReset<Note>
  browser: FakeBrowser
  live: FakeLive
}

interface FakeLive extends SyncLive {
  entries: Set<SyncLiveEntry>
  stream: { entry: SyncLiveEntry, held: SyncLiveHeld, cursor: number } | undefined
}

function createFakeLive(): FakeLive {
  const live: FakeLive = {
    entries: new Set(),
    stream: undefined,
    join(entry) {
      live.entries.add(entry)
      return () => {
        live.entries.delete(entry)
        if (live.stream?.entry === entry) live.stream = undefined
      }
    },
    reopen() {
      const open = live.stream
      live.stream = undefined
      open?.entry.live(false)
    },
  }
  return live
}

function nthIndex(list: number[], value: number, count: number): number {
  let seen = 0
  return list.findIndex(item => item === value && ++seen === count)
}

interface Tracked {
  write: SyncWrite<unknown>
  state?: "applied" | "rejected"
  value?: unknown
}

async function check(commands: Command[], filled: boolean): Promise<void> {
  const app = await createHarness({ name: "notes", definition, ddl: [ddl] })
  const model = new ServerModel()
  const problems: string[] = []
  let token = 0
  let inServer = 0
  let activity = 0
  let serverQueue: Promise<unknown> = Promise.resolve()
  const held: Held[] = []
  const idsOfToken = new Map<number, string[]>()
  const deletesSent = devices.map(() => new Set<string>())
  const sentBy = new Map<string, number>()
  const created = devices.map((): number[] => [])
  const sentOrder = devices.map((): number[] => [])
  const delivered = new Map<string, SyncMutationResult>()
  const events: { entry: SyncLiveEntry, pull: SyncPullResponse, base: number }[][] = devices.map(() => [])

  try {
    await app.pull(user)
    if (filled) {
      for (const id of fillers) model.put({ id, ownerId: user, body: "filler", n: 0 })
      await app.db.insert(notes).values(fillers.map(id => ({ id, ownerId: user, body: "filler", n: 0 })))
    }

    async function serve(request: Request, from: number | undefined): Promise<{ response: Response, results: SyncMutationResult[] }> {
      const run = serverQueue.then(async () => {
        inServer++
        try {
          const body = request.method === "POST" ? await request.clone().json() as SyncPushRequest : undefined
          const response = await app.call(request)
          if (!body || response.status !== 200) return { response, results: [] }
          const answer = await response.clone().json() as { results: SyncMutationResult[] }
          for (const [index, result] of answer.results.entries()) {
            const mutation = body.mutations[index]!
            if (from !== undefined && !sentBy.has(mutation.id)) {
              sentBy.set(mutation.id, from)
              const found = tokenOf(mutation)
              if (found !== undefined) {
                const ids = [...idsOfToken.get(found) ?? [], mutation.id]
                idsOfToken.set(found, ids)
                sentOrder[from]!.push(nthIndex(created[from]!, found, ids.length))
              }
              if (mutation.op === "delete") deletesSent[from]!.add(mutation.id)
            }
            const expected = model.apply(mutation)
            const actual = result.status === "rejected" ? { ...result, error: { code: result.error.code, message: "" } } : result
            if (JSON.stringify(actual) !== JSON.stringify(expected)) problems.push(`push result ${JSON.stringify(actual)} is not the model result ${JSON.stringify(expected)}`)
          }
          return { response, results: answer.results }
        }
        finally {
          inServer--
          activity++
        }
      })
      serverQueue = run.catch(() => undefined)
      return await run
    }

    const nets: Net[] = devices.map(() => ({ offline: false, lose: false, hold: undefined }))

    function fetchOf(index: number): typeof fetch {
      const net = nets[index]!
      return async (input, init) => {
        activity++
        if (net.offline) throw new TypeError("Failed to fetch")
        const request = new Request(new URL(String(input), origin), {
          method: init?.method ?? "GET",
          headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-user": user, origin },
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        })
        const phase = net.hold
        net.hold = undefined
        if (phase === "before") await new Promise<void>(resolve => held.push({ device: index, release: resolve }))
        const { response, results } = await serve(request, index)
        if (net.lose && request.method === "POST") {
          net.lose = false
          throw new TypeError("Failed to fetch")
        }
        if (phase === "after") await new Promise<void>(resolve => held.push({ device: index, release: resolve }))
        for (const result of results) delivered.set(result.id, result)
        activity++
        return response
      }
    }

    const storages: SyncStorage[] = devices.map(() => {
      const memory = createMemoryStorage()
      return {
        get persisted() {
          return memory.persisted
        },
        get epoch() {
          return memory.epoch
        },
        read: async (id) => {
          activity++
          return await memory.read(id)
        },
        readQueue: async (id) => {
          activity++
          return await memory.readQueue(id)
        },
        write: async (id, change) => {
          activity++
          return await memory.write(id, change)
        },
        takeResults: async ids => await memory.takeResults(ids),
        queuedIds: async () => await memory.queuedIds(),
        clear: async options => await memory.clear(options),
      }
    })
    const buses: FakeBus[] = devices.map(() => createFakeBus())
    const tabs: Tab[][] = devices.map(() => [])
    const writes = new Map<number, Tracked[]>()
    const deletes: Tracked[][] = devices.map(() => [])
    const dismissed = new Set<string>()
    const lastCursor: (number | undefined)[] = devices.map(() => undefined)

    function open(index: number): void {
      const browser = createFakeBrowser(buses[index])
      const live = createFakeLive()
      const store = createSyncStore<Note>("notes", { url: syncRoute("notes"), fetch: fetchOf(index), storage: storages[index]!, environment: browser, live, interval: false, actions: { bump } })
      store.subscribe(() => activity++)
      tabs[index]!.push({ store, browser, live })
    }
    const current = (index: number) => tabs[index]!.at(-1)!

    function openStream(live: FakeLive): void {
      const [entry] = live.entries
      const holding = entry?.held()
      if (!entry || !holding) return
      live.stream?.entry.live(false)
      live.stream = { entry, held: holding, cursor: holding.cursor }
      entry.live(true)
    }

    function track(write: SyncWrite<unknown>): Tracked {
      const tracked: Tracked = { write }
      write.then((value) => {
        tracked.state = "applied"
        tracked.value = value
      }, () => {
        tracked.state = "rejected"
      })
      return tracked
    }

    async function settle(): Promise<void> {
      let quiet = 0
      let last = -1
      while (quiet < 6) {
        await new Promise(resolve => setImmediate(resolve))
        if (activity === last && inServer === 0) quiet++
        else {
          quiet = 0
          last = activity
        }
      }
    }

    async function serverSeq(): Promise<number> {
      const { rows } = await app.client.execute("SELECT seq FROM sqlite_sequence WHERE name = 'vitehub_sync_changes'")
      return Number(rows[0]?.seq ?? 0)
    }

    async function checkStep(): Promise<void> {
      expect(problems).toEqual([])
      for (const order of sentOrder) expect(order).not.toContain(-1)
      const real = await app.db.select().from(notes)
      expect(sorted(real)).toEqual(sorted(model.rows.values()))
      const seq = await serverSeq()
      for (const index of devices) {
        const stored = await storages[index]!.read("/_vitehub/sync/notes")
        const cursor = stored.meta?.cursor
        if (cursor !== undefined) {
          expect(cursor).toBeLessThanOrEqual(seq)
          expect(cursor).toBeGreaterThanOrEqual(lastCursor[index] ?? 0)
          lastCursor[index] = cursor
        }
        for (const [, row] of stored.rows) {
          expect(row.ownerId).toBe(user)
          expect(model.versions.has(canonical(row))).toBe(true)
        }
        expect(sorted(current(index).store.getState().rows)).toEqual(expectedView(stored))
      }
    }

    async function rest(): Promise<void> {
      for (const net of nets) Object.assign(net, { offline: false, lose: false, hold: undefined })
      for (let round = 0; round < 10; round++) {
        for (const item of held.splice(0)) item.release()
        for (const tab of tabs.flat()) tab.browser.fire()
        await settle()
        for (const index of devices) void current(index).store.refresh()
        await settle()
        if (!held.length && tabs.every(list => list.every(tab => !tab.browser.timers.length)) && devices.every(index => current(index).store.getState().queued === 0)) break
      }
      for (const index of devices) void current(index).store.refresh()
      await settle()
    }

    async function checkRest(): Promise<void> {
      await checkStep()
      const expected = sorted(model.scoped())
      for (const index of devices) {
        const state = current(index).store.getState()
        expect(state.status).toBe("ready")
        expect(state.complete).toBe(true)
        expect(state.queued).toBe(0)
        expect(sorted(state.rows)).toEqual(expected)
        const failed = [...sentBy].filter(([id, from]) => from === index && delivered.get(id)?.status === "rejected" && !dismissed.has(id)).map(([id]) => id).sort()
        expect(state.failures.map(failure => failure.mutation.id).sort()).toEqual(failed)
        for (const tracked of deletes[index]!) expect(tracked.state).toBe("applied")
        expect(deletesSent[index]!.size).toBe(deletes[index]!.length)
      }
      for (const order of sentOrder) expect(order).toEqual([...order].sort((a, b) => a - b))
      for (const [written, list] of writes) {
        const ids = idsOfToken.get(written) ?? []
        expect(ids.length).toBe(list.length)
        for (const [attempt, tracked] of list.entries()) {
          const answer = delivered.get(ids[attempt]!)
          expect(answer).toBeDefined()
          expect(tracked.state).toBe(answer!.status === "rejected" ? "rejected" : "applied")
          if (tracked.write.state !== "queued" && answer!.status !== "rejected" && "result" in answer!) expect(tracked.value).toBe(model.ledger.get(ids[attempt]!))
        }
      }
    }

    for (const index of devices) open(index)
    await settle()
    await checkStep()

    for (const step of commands) {
      switch (step.kind) {
        case "insert":
        case "update":
        case "bump": {
          const { store } = current(step.device)
          const made = ++token
          const write = step.kind === "insert"
            ? store.insert({ id: step.key, body: `b${made}` })
            : step.kind === "update" ? store.update(step.key, { body: `u${made}` }) : store.actions.bump({ id: step.key, token: made })
          writes.set(made, [track(write)])
          created[step.device]!.push(made)
          break
        }
        case "delete":
          deletes[step.device]!.push(track(current(step.device).store.delete(step.key)))
          break
        case "retry":
        case "dismiss": {
          const { store } = current(step.device)
          const { failures } = store.getState()
          const failure = failures[step.pick % Math.max(failures.length, 1)]
          if (!failure) break
          dismissed.add(failure.mutation.id)
          if (step.kind === "dismiss") {
            store.dismiss(failure)
            break
          }
          const found = tokenOf(failure.mutation)!
          writes.get(found)!.push(track(store.retry(failure)))
          created[step.device]!.push(found)
          break
        }
        case "serverWrite": {
          const body = `s${++token}`
          await (serverQueue = serverQueue.then(async () => {
            const before = model.rows.get(step.key)
            model.put({ id: step.key, ownerId: step.owner, body, n: before?.n ?? 0 })
            await app.db.insert(notes).values({ id: step.key, ownerId: step.owner, body }).onConflictDoUpdate({ target: notes.id, set: { ownerId: step.owner, body } })
          }))
          break
        }
        case "serverRemove":
          await (serverQueue = serverQueue.then(async () => {
            model.rows.delete(step.key)
            await app.client.execute({ sql: "DELETE FROM model_notes WHERE id = ?", args: [step.key] })
          }))
          break
        case "compact":
          await (serverQueue = serverQueue.then(async () => {
            await app.client.batch([
              "INSERT INTO vitehub_sync_state (table_name, floor) SELECT table_name, max(seq) FROM vitehub_sync_changes WHERE table_name = 'model_notes' AND op != 'put' GROUP BY table_name ON CONFLICT (table_name) DO UPDATE SET floor = max(floor, excluded.floor)",
              "DELETE FROM vitehub_sync_changes WHERE table_name = 'model_notes' AND op != 'put'",
            ], "write")
          }))
          break
        case "offline":
          nets[step.device]!.offline = true
          current(step.device).browser.emit("offline")
          break
        case "online":
          nets[step.device]!.offline = false
          current(step.device).browser.emit("online")
          break
        case "lose":
          nets[step.device]!.lose = true
          break
        case "hold":
          nets[step.device]!.hold = step.phase
          break
        case "release":
          held.splice(step.pick % Math.max(held.length, 1), 1)[0]?.release()
          break
        case "fire":
          for (const tab of tabs[step.device]!) tab.browser.fire()
          break
        case "refresh":
          void current(step.device).store.refresh()
          break
        case "reload": {
          const old = current(step.device)
          open(step.device)
          old.store.destroy()
          break
        }
        case "liveOpen":
          openStream(current(step.device).live)
          break
        case "liveEmit": {
          const { live } = current(step.device)
          if (!live.stream) openStream(live)
          const stream = live.stream
          if (!stream || nets[step.device]!.offline) break
          const url = new URL(syncRoute("notes"), origin)
          url.searchParams.set("cursor", String(stream.cursor))
          url.searchParams.set("scope", stream.held.scope)
          url.searchParams.set("version", stream.held.version)
          url.searchParams.set("paged", "1")
          const { response } = await serve(new Request(url, { headers: { "x-user": user } }), undefined)
          const pull = await response.json() as SyncPullResponse
          events[step.device]!.push({ entry: stream.entry, pull, base: stream.cursor })
          stream.cursor = pull.cursor
          break
        }
        case "liveDeliver": {
          const list = events[step.device]!
          const index = step.pick % Math.max(list.length, 1)
          const event = list[index]
          if (!event) break
          if (!step.keep) list.splice(index, 1)
          if (current(step.device).live.entries.has(event.entry)) event.entry.pull(structuredClone(event.pull), event.base)
          break
        }
        case "rest":
          await rest()
          await checkRest()
          break
      }
      await settle()
      await checkStep()
    }

    await rest()
    await checkRest()
  }
  finally {
    app.client.close()
  }
}

describe("Sync client and handler model", () => {
  it("keeps the documented invariants under drops, duplicates, reordering, reconnects and live pulls", async () => {
    await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 40, size: "max" }), filled, async (commands, withFillers) => {
      await check(commands, withFillers)
    }), propertyRuns())
  }, 600_000)
})
