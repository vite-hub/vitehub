// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { clearSync, createSync, inspectSyncOutbox, setSyncUser } from "../src/client.ts"
import * as indexeddb from "../src/client/indexeddb.ts"
import { createMemoryStorage, type SyncMeta } from "../src/client/storage.ts"
import { syncRoute } from "../src/protocol.ts"
import { createFakeSyncServer } from "./client-fake-server.ts"
import { until } from "./client-harness.ts"

const stores: { destroy: () => void }[] = []

afterEach(async () => {
  for (const store of stores.splice(0)) store.destroy()
  await clearSync()
  await setSyncUser(null)
})

function open(fetch: typeof globalThis.fetch, baseURL?: string) {
  const store = createSync("todos", { fetch, interval: false, ...(baseURL ? { baseURL } : {}) })
  stores.push(store)
  return store
}

describe("createSync in the browser", () => {
  it("falls back to memory without IndexedDB, and calls the route below the base URL", async () => {
    const server = createFakeSyncServer()
    server.write({ id: "a", ownerId: "ada", title: "Milk" })
    const urls: string[] = []
    const store = open(async (input, init) => {
      urls.push(String(input))
      return server.fetch(String(input).replace("/docs", ""), init)
    }, "/docs/")
    await store.refresh()
    expect(store.getState()).toMatchObject({ status: "ready", persisted: false, rows: [{ id: "a" }] })
    expect(urls[0]).toBe("/docs/_vitehub/sync/todos?paged=1")
  })

  it("shares one store for one name, until the last user destroys it", async () => {
    const server = createFakeSyncServer()
    const one = open(server.fetch)
    const two = open(server.fetch)
    await one.refresh()
    const write = one.insert({ title: "Milk" })
    expect(two.getState().rows).toMatchObject([{ id: write.key }])
    await write
    one.destroy()
    const requests = server.requests.length
    await two.refresh()
    expect(server.requests.length).toBe(requests + 1)
    expect(() => one.insert({ title: "Late" })).toThrow("destroyed")
  })

  it("sends the writes of a subset that no component shows when the network comes back", async () => {
    const server = createFakeSyncServer()
    server.offline = true
    const list = createSync("todos", { fetch: server.fetch, interval: false, where: { listId: "l1" } })
    const write = list.insert({ title: "Milk" })
    write.then(undefined, () => undefined)
    await until(() => list.getState().status === "offline")
    list.destroy()
    open(server.fetch)
    server.offline = false
    window.dispatchEvent(new Event("online"))
    await until(() => server.rows.has(write.key))
    expect(server.rows.get(write.key)).toMatchObject({ title: "Milk", listId: "l1", ownerId: "ada" })
  })

  it("stops a destroyed store that still sends on clearSync(), so a late answer does not bring the rows back", async () => {
    const server = createFakeSyncServer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let posted = false
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (init?.method === "POST") {
        posted = true
        await gate
      }
      return server.fetch(input, init)
    }
    const list = createSync("todos", { fetch, interval: false, where: { listId: "l2" } })
    await list.refresh()
    const write = list.insert({ title: "Ada's" })
    write.then(undefined, () => undefined)
    await until(() => posted)
    list.destroy()
    await clearSync()
    server.user = null
    release()
    await expect(write).rejects.toMatchObject({ code: "SYNC_CLEARED" })
    const again = createSync("todos", { fetch, interval: false, where: { listId: "l2" } })
    stores.push(again)
    await again.refresh()
    expect(again.getState().rows).toEqual([])
  })

  it("stops every destroyed store of one subset on clearSync(), when the page opened it twice", async () => {
    const server = createFakeSyncServer()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let posts = 0
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (init?.method === "POST") {
        posts++
        await gate
      }
      return server.fetch(input, init)
    }
    const first = createSync("todos", { fetch, interval: false, where: { listId: "l3" } })
    await first.refresh()
    const write = first.insert({ title: "Ada's" })
    write.then(undefined, () => undefined)
    await until(() => posts === 1)
    first.destroy()
    createSync("todos", { fetch, interval: false, where: { listId: "l3" } }).destroy()
    await clearSync()
    server.user = null
    release()
    await expect(write).rejects.toMatchObject({ code: "SYNC_CLEARED" })
    const again = createSync("todos", { fetch, interval: false, where: { listId: "l3" } })
    stores.push(again)
    await again.refresh()
    expect(again.getState().rows).toEqual([])
  })

  it("stays cleared while online sign-out is still pending", async () => {
    const server = createFakeSyncServer()
    server.write({ id: "a", ownerId: "ada", title: "Private" })
    const store = open(server.fetch)
    await store.refresh()
    await clearSync()
    window.dispatchEvent(new Event("online"))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(store.getState().rows).toEqual([])
    server.user = null
    await store.refresh()
    expect(store.getState().rows).toEqual([])
    store.destroy()
    const reopened = open(server.fetch)
    await reopened.refresh()
    expect(reopened.getState().rows).toEqual([])
  })

  it("forgets every row and queued write on clearSync()", async () => {
    const server = createFakeSyncServer()
    server.write({ id: "a", ownerId: "ada", title: "Milk" })
    const store = open(server.fetch)
    await store.refresh()
    server.offline = true
    const write = store.insert({ title: "Eggs" })
    write.then(undefined, () => undefined)
    await until(() => store.getState().queued === 1)
    await clearSync()
    expect(store.getState()).toMatchObject({ rows: [], queued: 0, failures: [] })
    await expect(write).rejects.toMatchObject({ code: "SYNC_CLEARED" })
    server.offline = false
    server.user = "bob"
    await store.refresh()
    expect(server.applied).toEqual([])
  })

  it("keeps the queued writes of each account on clearSync({ keepWrites: true }), and sends them when that account signs in again", async () => {
    const server = createFakeSyncServer()
    server.write({ id: "a", ownerId: "ada", title: "Milk" })
    let gate = Promise.resolve()
    const store = open(async (input, init) => {
      await gate
      return await server.fetch(input, init)
    })
    await store.refresh()
    server.offline = true
    const write = store.insert({ title: "Eggs" })
    write.then(undefined, () => undefined)
    await until(() => store.getState().queued === 1)
    await clearSync({ keepWrites: true })
    expect(store.getState()).toMatchObject({ rows: [], queued: 0, failures: [] })
    expect(write.state).toBe("queued")
    await new Promise(resolve => setTimeout(resolve, 20))
    server.offline = false
    server.user = "bob"
    let release!: () => void
    gate = new Promise(resolve => release = resolve)
    const refreshing = store.refresh()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(store.getState()).toMatchObject({ rows: [], queued: 0, failures: [] })
    release()
    await refreshing
    await until(() => store.getState().status === "ready")
    expect(store.getState()).toMatchObject({ rows: [], queued: 0 })
    expect(server.applied).toEqual([])
    await clearSync({ keepWrites: true })
    server.user = "ada"
    await store.refresh()
    await expect(write).resolves.toMatchObject({ id: write.key, title: "Eggs", ownerId: "ada" })
    expect(server.applied).toHaveLength(1)
    expect(store.getState().rows.map(row => row.title).sort()).toEqual(["Eggs", "Milk"])
  })

  it("keeps a write made before the first pull for the signed-in user, and never sends it as another account", async () => {
    const server = createFakeSyncServer()
    server.offline = true
    const store = open(server.fetch)
    setSyncUser("ada")
    const write = store.insert({ title: "Eggs" })
    const updated = store.update(write.key, { title: "Milk" })
    const latest = store.update(write.key, { title: "Tea" })
    expect(store.getState()).toMatchObject({ queued: 2, rows: [{ title: "Tea" }] })
    expect(store.pending(write.key)).toBe(true)
    await clearSync({ keepWrites: true })
    expect(write.state).toBe("queued")
    setSyncUser("bob")
    server.offline = false
    server.user = "bob"
    await store.refresh()
    expect(store.getState()).toMatchObject({ status: "ready", rows: [], queued: 0 })
    expect(server.applied).toEqual([])
    await clearSync({ keepWrites: true })
    server.user = "ada"
    setSyncUser("ada")
    expect(store.getState()).toMatchObject({ queued: 0, rows: [] })
    await store.refresh()
    await Promise.all([write, updated, latest])
    expect(server.applied).toHaveLength(2)
    expect(server.rows.get(write.key)).toMatchObject({ id: write.key, title: "Tea", ownerId: "ada" })
  })

  it("sends the kept writes of a closed subset on sign-in without waiting for an online event", async () => {
    const server = createFakeSyncServer()
    setSyncUser("ada")
    const list = createSync("todos", { fetch: server.fetch, interval: false, where: { listId: "kept" } })
    await list.refresh()
    server.offline = true
    const write = list.insert({ title: "Milk" })
    write.then(undefined, () => undefined)
    await until(() => list.getState().status === "offline")
    list.destroy()
    await clearSync({ keepWrites: true })
    setSyncUser(null)
    server.offline = false
    setSyncUser("ada")
    await until(() => server.rows.has(write.key))
    expect(server.rows.get(write.key)).toMatchObject({ title: "Milk", listId: "kept", ownerId: "ada" })
    await until(() => write.state === "applied")
    await expect(write).resolves.toMatchObject({ title: "Milk" })
  })

  it("confirms the Auth owner before binding an early write to a custom Sync account", async () => {
    const server = createFakeSyncServer()
    server.offline = true
    server.user = "tenant-ada"
    server.authUser = "bob"
    setSyncUser("ada")
    const store = open(server.fetch)
    const write = store.insert({ title: "Milk" })
    server.offline = false
    await store.refresh()
    expect(server.applied).toEqual([])
    server.authUser = "ada"
    await store.refresh()
    await expect(write).resolves.toMatchObject({ ownerId: "tenant-ada", title: "Milk" })
  })

  it.each(["ada", "bob"])("checks Auth for a write queued during the first pull (session: %s)", async (authUser) => {
    const server = createFakeSyncServer()
    server.user = authUser === "ada" ? "tenant-ada" : "ada"
    server.authUser = authUser
    setSyncUser("ada")
    let requested!: () => void
    let release!: () => void
    const started = new Promise<void>(resolve => { requested = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const store = open(async (input, init) => {
      requested()
      await gate
      return server.fetch(input, init)
    })
    const refreshed = store.refresh()
    await started
    const write = store.insert({ title: "Milk" })
    release()
    await refreshed
    if (authUser === "bob") {
      expect(server.applied).toEqual([])
      server.authUser = "ada"
      server.user = "tenant-ada"
      await store.refresh()
    }
    expect(server.rows.get(write.key)).toMatchObject({ ownerId: "tenant-ada", title: "Milk" })
  })

  it("sends writes from pre-upgrade keys, including a subset the page never reopens", async () => {
    const server = createFakeSyncServer()
    server.live = false
    const storage = createMemoryStorage()
    const route = syncRoute("todos")
    const baseURL = "/docs"
    const fetch: typeof globalThis.fetch = (input, init) => server.fetch(String(input).slice(baseURL.length), init)
    for (const listId of ["open", "closed"]) {
      const where = JSON.stringify({ listId })
      const pull = await server.fetch(`${route}?where=${encodeURIComponent(where)}`)
      const meta: SyncMeta = await pull.json()
      await storage.write(`/docs/api/_vitehub/sync/todos?${where}`, {
        meta,
        add: [{ id: listId, key: listId, account: meta.account, op: "insert", value: { id: listId, title: listId } }],
      })
    }
    vi.stubGlobal("indexedDB", {})
    const indexedDBStorage = vi.spyOn(indexeddb, "createIndexedDBStorage").mockReturnValue(storage)
    const jitter = vi.spyOn(Math, "random").mockReturnValue(1 - Number.EPSILON)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      server.offline = true
      const store = createSync("todos", { baseURL, fetch, interval: false, where: { listId: "open" } })
      stores.push(store)
      await store.refresh()
      expect(store.getState()).toMatchObject({ queued: 1, rows: [{ id: "open" }] })
      server.offline = false
      window.dispatchEvent(new Event("online"))
      await store.refresh()
      await vi.runOnlyPendingTimersAsync()
      expect(await storage.queuedIds()).toEqual([])
      window.dispatchEvent(new Event("online"))
      await store.refresh()
      expect(await storage.queuedIds()).toEqual([])
      expect(server.applied.map(mutation => mutation.id).sort()).toEqual(["closed", "open"])
      expect(server.requests.filter(request => request.method === "POST" && request.body).map(request => request.url.pathname)).toEqual([route, route])
    }
    finally {
      vi.useRealTimers()
      jitter.mockRestore()
      indexedDBStorage.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it("retains per-baseURL replay senders so opening /b does not overwrite /a's detached outbox sender", async () => {
    const serverA = createFakeSyncServer()
    const serverB = createFakeSyncServer()
    const callsA: string[] = []
    const callsB: string[] = []
    const fetchA: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      callsA.push(url)
      return serverA.fetch(url.slice("/a".length), init)
    }
    const fetchB: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      callsB.push(url)
      return serverB.fetch(url.slice("/b".length), init)
    }

    const storeA = createSync("todos", { baseURL: "/a", fetch: fetchA, interval: false })
    await storeA.refresh()
    serverA.offline = true
    const writeA = storeA.insert({ title: "Only for A" })
    writeA.then(undefined, () => undefined)
    await until(() => storeA.getState().status === "offline")
    storeA.destroy()

    const storeB = open(fetchB, "/b")
    await storeB.refresh()
    callsA.length = 0
    callsB.length = 0

    serverA.offline = false
    window.dispatchEvent(new Event("online"))
    await until(() => serverA.rows.has(writeA.key))

    expect(serverA.rows.get(writeA.key)).toMatchObject({ title: "Only for A" })
    expect(callsA.some(url => url.startsWith("/a/_vitehub/sync/todos"))).toBe(true)
    expect(callsB.some(url => url.startsWith("/a/"))).toBe(false)
    expect(serverB.rows.has(writeA.key)).toBe(false)
  })

  it("inspects account-scoped outbox entries with baseURL filtering, cursor pagination, error metadata, and no payloads", async () => {
    const serverA = createFakeSyncServer()
    const serverB = createFakeSyncServer()
    let blockPosts = false
    const fetchA: typeof globalThis.fetch = (input, init) => {
      if (blockPosts && init?.method === "POST") {
        return Promise.resolve(Response.json({ code: "SYNC_SERVER_ERROR", message: "PRIVATE_OPEN_ERROR" }, { status: 503 }))
      }
      return serverA.fetch(String(input).slice("/a".length), init)
    }
    const fetchB: typeof globalThis.fetch = (input, init) => serverB.fetch(String(input).slice("/b".length), init)

    setSyncUser("ada")
    const storeA = createSync("todos", { fetch: fetchA, baseURL: "/a", interval: false, where: { listId: "PRIVATE_SUBSET" } })
    stores.push(storeA)
    const storeB = open(fetchB, "/b")
    await Promise.all([storeA.refresh(), storeB.refresh()])

    serverA.actions.complete = (_context, args) => { throw new Error(`Refused: ${JSON.stringify(args)}`) }
    const failedWrite = storeA.actions.complete({ id: "TOP_SECRET_REJECTED_PAYLOAD" })
    await expect(failedWrite).rejects.toMatchObject({ code: "SYNC_ACTION_REFUSED", message: 'Refused: {"id":"TOP_SECRET_REJECTED_PAYLOAD"}' })

    serverA.offline = true
    const queuedWriteA = storeA.insert({ title: "TOP_SECRET_QUEUED_A" })
    queuedWriteA.then(undefined, () => undefined)
    await until(() => storeA.getState().status === "offline")

    serverB.offline = true
    const queuedWriteB = storeB.insert({ title: "TOP_SECRET_QUEUED_B" })
    queuedWriteB.then(undefined, () => undefined)
    await until(() => storeB.getState().status === "offline")

    const now = Date.now() + 5_000
    const page1 = await inspectSyncOutbox({ baseURL: "/a/", limit: 1, now })
    expect(page1.entries).toHaveLength(1)
    expect(page1.cursor).not.toBeNull()
    expect(page1.cursor).not.toContain("PRIVATE_SUBSET")
    expect(Object.keys(page1.entries[0]!).sort()).toEqual(["ageMs", "lastError", "route", "status", "writeId"])
    expect(page1.entries[0]).toMatchObject({
      route: "/a/_vitehub/sync/todos",
      status: "failed",
      lastError: { code: "SYNC_ACTION_REFUSED", message: "Sync write failed." },
    })
    expect(page1.entries[0]!.ageMs).toBeGreaterThanOrEqual(4_000)

    const page2 = await inspectSyncOutbox({ baseURL: "/a", cursor: page1.cursor!, limit: 1, now })
    expect(page2.entries).toHaveLength(1)
    expect(page2.cursor).toBeNull()
    expect(page2.entries[0]).toMatchObject({
      route: "/a/_vitehub/sync/todos",
      status: "queued",
      lastError: { code: "SYNC_NETWORK" },
    })
    expect(page2.entries[0]!.writeId).not.toBe(page1.entries[0]!.writeId)

    const onlyB = await inspectSyncOutbox({ baseURL: "/b", now })
    expect(onlyB.entries).toHaveLength(1)
    expect(onlyB.entries[0]).toMatchObject({ route: "/b/_vitehub/sync/todos", status: "queued" })
    expect(onlyB.cursor).toBeNull()

    const serialized = JSON.stringify([page1, page2, onlyB])
    expect(serialized).not.toContain("TOP_SECRET_REJECTED_PAYLOAD")
    expect(serialized).not.toContain("TOP_SECRET_QUEUED_A")
    expect(serialized).not.toContain("TOP_SECRET_QUEUED_B")
    expect(serialized).not.toContain("PRIVATE_SUBSET")

    setSyncUser("bob")
    expect(await inspectSyncOutbox({ now })).toEqual({ entries: [], cursor: null })
    setSyncUser("ada")

    await clearSync({ keepWrites: true })
    setSyncUser(null)
    expect(await inspectSyncOutbox({ now })).toEqual({ entries: [], cursor: null })

    setSyncUser("bob")
    expect(await inspectSyncOutbox({ now })).toEqual({ entries: [], cursor: null })

    setSyncUser("ada")
    expect(await inspectSyncOutbox({ now })).toEqual({ entries: [], cursor: null })
    serverA.offline = false
    blockPosts = true
    await storeA.refresh()
    const adaKept = await inspectSyncOutbox({ baseURL: "/a", now })
    expect(adaKept.entries).toHaveLength(2)
    expect(JSON.stringify(adaKept)).not.toContain("PRIVATE_OPEN_ERROR")
  })

  it("inspects queued actions without building the optimistic view", async () => {
    const server = createFakeSyncServer()
    server.live = false
    const complete = vi.fn()
    setSyncUser("ada")
    const store = createSync("todos", { fetch: server.fetch, interval: false, actions: { complete } })
    stores.push(store)
    await store.refresh()
    server.offline = true
    store.actions.complete({ id: "milk" })
    await store.refresh()

    const page = await inspectSyncOutbox()
    expect(page.entries).toMatchObject([{ status: "queued", lastError: { code: "SYNC_NETWORK" } }])
    expect(complete).not.toHaveBeenCalled()
    store.getState()
    expect(complete).toHaveBeenCalledOnce()
  })

  it("merges outbox pages in write order across subsets", async () => {
    const server = createFakeSyncServer()
    server.live = false
    setSyncUser("ada")
    const first = createSync("todos", { fetch: server.fetch, interval: false, where: { listId: "first" } })
    const second = createSync("todos", { fetch: server.fetch, interval: false, where: { listId: "second" } })
    stores.push(first, second)
    await Promise.all([first.refresh(), second.refresh()])
    server.offline = true
    const ids: string[] = []
    for (const store of [first, second, second, second, first, first]) {
      ids.push(store.actions.complete({ id: "milk" }).key)
      await store.refresh()
    }

    const one = await inspectSyncOutbox({ limit: 2 })
    const two = await inspectSyncOutbox({ limit: 2, cursor: one.cursor! })
    const three = await inspectSyncOutbox({ limit: 2, cursor: two.cursor! })
    expect([one, two, three].map(page => page.entries.map(entry => entry.writeId))).toEqual([ids.slice(0, 2), ids.slice(2, 4), ids.slice(4)])
    expect(three.cursor).toBeNull()
  })

  it("only uses a custom Sync account after a pull verifies the named Auth user", async () => {
    const server = createFakeSyncServer()
    server.user = "tenant-ada"
    server.authUser = "ada"
    setSyncUser("ada")
    const store = open(server.fetch)
    await store.refresh()
    server.offline = true
    store.insert({ title: "Pending" }).then(undefined, () => undefined)
    await until(() => store.getState().status === "offline")
    expect((await inspectSyncOutbox()).entries).toHaveLength(1)

    setSyncUser("bob")
    expect((await inspectSyncOutbox()).entries).toEqual([])
    setSyncUser("ada")
    expect((await inspectSyncOutbox()).entries).toEqual([])
  })

  it("does not inspect cached entries on a page that signs out before opening storage", async () => {
    vi.resetModules()
    const backend = await import("../src/client/indexeddb.ts")
    const client = await import("../src/client.ts")
    const server = createFakeSyncServer()
    const storage = { ...createMemoryStorage(), persisted: true }
    const meta: SyncMeta = await (await server.fetch(syncRoute("todos"))).json()
    await storage.write("/api/_vitehub/sync/todos", {
      meta,
      add: [{ id: "queued", key: "queued", account: meta.account, op: "delete" }],
    })
    vi.stubGlobal("indexedDB", {})
    const adapter = vi.spyOn(backend, "createIndexedDBStorage").mockReturnValue(storage)
    try {
      await client.clearSync({ keepWrites: true })
      expect(await client.inspectSyncOutbox()).toEqual({ entries: [], cursor: null })
      expect(adapter).not.toHaveBeenCalled()
    }
    finally {
      adapter.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it("counts IndexedDB's memory fallback once, and only as memory", async () => {
    vi.resetModules()
    const client = await import("../src/client.ts")
    const server = createFakeSyncServer()
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("IndexedDB unavailable") } })
    vi.stubGlobal("IDBDatabase", class {})
    const store = client.createSync("todos", { fetch: server.fetch, interval: false })
    try {
      await store.refresh()
      server.offline = true
      store.insert({ title: "Pending" }).then(undefined, () => undefined)
      await until(() => store.getState().status === "offline")
      const memory = await client.inspectSyncOutbox({ persist: false })
      expect(memory.entries).toHaveLength(1)
      expect((await client.inspectSyncOutbox()).entries.map(entry => entry.writeId)).toEqual(memory.entries.map(entry => entry.writeId))
      expect(await client.inspectSyncOutbox({ persist: true })).toEqual({ entries: [], cursor: null })
    }
    finally {
      store.destroy()
      await client.clearSync()
      vi.unstubAllGlobals()
    }
  })
})
