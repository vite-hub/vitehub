// Runs the Sync client in headless Chromium against the fake server: the real IndexedDB storage, a reload that keeps
// the outbox, and two tabs with a real BroadcastChannel. Pages load from routed origins, so no server listens. The
// localhost origin is a secure context with Web Locks. The other one has neither Web Locks nor crypto.randomUUID(), as
// an app on a LAN address over HTTP.
// Run: pnpm --filter @vite-hub/sync test:browser
import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { build } from "vite"

import { syncLiveRoute } from "../../src/protocol.ts"
import { createFakeSyncServer } from "../client-fake-server.ts"

async function bundle(entry) {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, minify: false, lib: { entry: fileURLToPath(new URL(entry, import.meta.url)), formats: ["es"], fileName: "entry" } },
  })
  const [result] = Array.isArray(output) ? output : [output]
  return result.output.find(chunk => chunk.type === "chunk" && chunk.isEntry).code
}

/** Resolves once `check` passes. */
async function until(check, timeout = 10_000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > timeout) throw new Error("The condition did not become true in time.")
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

function deleteDatabase(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("vitehub-sync")
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error("Another connection blocked the deletion."))
  }))
}

function outbox(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("vitehub-sync")
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const read = database.transaction("outbox").objectStore("outbox").getAll()
      read.onsuccess = () => {
        database.close()
        resolve(read.result.map(write => ({ seq: write.seq, id: write.id })))
      }
      read.onerror = () => {
        database.close()
        reject(read.error)
      }
    }
  }))
}

const client = await bundle("../../src/client.ts")
const storage = await bundle("../../src/client/indexeddb.ts")

for (const [origin, secure] of [["http://localhost:4871", true], ["http://sync.test", false]]) {
  test(`the Sync client keeps its rows and outbox in IndexedDB on ${origin}`, { timeout: 120_000 }, async (t) => {
    const server = createFakeSyncServer()
    // A routed request cannot stream, so this server has no live stream. The bench covers live in the page.
    server.live = false
    const browser = await chromium.launch()
    t.after(() => browser.close())
    let held
    function hold(method) {
      let arrived
      const reached = new Promise((resolve) => { arrived = resolve })
      let release
      const released = new Promise((resolve) => { release = resolve })
      held = { method, arrived, released }
      return { reached, release }
    }
    async function serve(context) {
      await context.route(`${origin}/**`, async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<script type="module">import * as sync from "/client.js"; import * as storage from "/storage.js"; window.sync = sync; window.storage = storage; window.ready = true</script>` })
        if (url.pathname === "/client.js") return route.fulfill({ contentType: "text/javascript", body: client })
        if (url.pathname === "/storage.js") return route.fulfill({ contentType: "text/javascript", body: storage })
        if (server.offline) return route.abort("internetdisconnected")
        try {
          const response = await server.fetch(url.pathname + url.search, { method: request.method(), body: request.postData() ?? undefined })
          const body = await response.text()
          const wait = held?.method === request.method() && url.pathname !== syncLiveRoute ? held : undefined
          if (wait) {
            held = undefined
            wait.arrived()
            await wait.released
          }
          return route.fulfill({ status: response.status, contentType: "application/json", body })
        }
        catch {
          return route.abort("connectionreset")
        }
      })
      return context
    }
    const context = await serve(await browser.newContext())
    async function open(where = context) {
      const page = await where.newPage()
      await page.goto(`${origin}/`)
      await page.waitForFunction(() => window.ready)
      assert.equal(await page.evaluate(() => Boolean(navigator.locks) && typeof crypto.randomUUID === "function"), secure)
      return page
    }

    await t.test("IndexedDB applies a claim and key update together", async () => {
      const page = await open(await serve(await browser.newContext()))
      try {
        const writes = await page.evaluate(async () => {
          const db = window.storage.createIndexedDBStorage(() => { throw new Error("unexpected fallback") })
          const write = { id: "m1", account: "provisional", key: "m1", op: "insert", value: { slug: "about" } }
          const { seqs: [seq] } = await db.write("/pages", { add: [{ ...write, unkeyed: true }] })
          await db.write("/pages", {
            update: [{ ...write, seq, key: "about" }],
            claim: { from: "provisional", to: "account", seqs: [seq] },
          })
          return (await db.readQueue("/pages")).writes
        })
        assert.deepEqual(writes.map(({ account, key, unkeyed }) => ({ account, key, unkeyed })), [{ account: "account", key: "about", unkeyed: undefined }])
      }
      finally {
        await page.context().close()
      }
    })

    await t.test("the storage keeps order, resets, and gives the outbox in order", async () => {
      const page = await open()
      const result = await page.evaluate(async () => {
        const memory = { read: async () => { throw new Error("fallback") } }
        const db = window.storage.createIndexedDBStorage(() => memory)
        const scope = { id: "s", values: {} }
        const meta = cursor => ({ scope, key: "id", cursor, account: "acc", version: "v1", defaults: { done: false } })
        await db.write("/a", { meta: meta(1), reset: true, put: [["k2", { id: "k2" }], ["k1", { id: "k1" }]] })
        await db.write("/a", { meta: meta(2), put: [["k1", { id: "k1", title: "changed" }], ["k3", { id: "k3" }]], delete: ["k2"] })
        await db.write("/b", { meta: meta(9), reset: true, put: [["x", { id: "x" }]] })
        const { seqs } = await db.write("/a", { add: [{ id: "m1", account: "acc", key: "k1", op: "delete" }, { id: "m2", account: "acc", key: "k3", op: "delete" }] })
        // An action has a `name` of its own, which the storage keeps.
        const { seqs: [actionSeq] } = await db.write("/b", { add: [{ id: "a1", account: "acc", key: "a1", op: "action", name: "complete", args: { id: "x" } }] })
        const action = await db.readQueue("/b")
        await db.write("/a", { update: [{ seq: seqs[0], id: "m1", account: "acc", key: "k1", op: "delete", error: { code: "SYNC_NOT_FOUND", message: "No." } }], remove: [seqs[1]] })
        // An update of a write that is gone does not bring it back.
        await db.write("/a", { update: [{ seq: seqs[1], id: "m2", account: "acc", key: "k3", op: "delete", error: { code: "SYNC_NOT_FOUND", message: "No." } }] })
        const a = await db.read("/a")
        const queue = await db.readQueue("/a")
        await db.write("/a", { meta: meta(3), reset: true, put: [["k9", { id: "k9" }]] })
        const reset = await db.read("/a")
        const b = await db.read("/b")
        const queued = await db.queuedIds()
        await db.write("/b", { add: [{ id: "n1", account: null, key: "n1", op: "delete" }] })
        await db.clear({ keepWrites: true })
        const kept = [await db.read("/a"), await db.read("/b")]
        await db.clear()
        const cleared = await db.read("/a")
        return { persisted: db.persisted, a, queue, reset: reset.rows, b: b.rows, kept, cleared, seqs, action: action.writes, actionSeq, queued }
      })
      assert.equal(result.persisted, true)
      assert.deepEqual(result.a.meta, { scope: { id: "s", values: {} }, key: "id", cursor: 2, account: "acc", version: "v1", defaults: { done: false } })
      assert.deepEqual(result.a.rows, [["k1", { id: "k1", title: "changed" }], ["k3", { id: "k3" }]])
      assert.deepEqual(result.a.writes, [{ seq: result.seqs[0], id: "m1", account: "acc", key: "k1", op: "delete", error: { code: "SYNC_NOT_FOUND", message: "No." } }])
      assert.equal(result.seqs[1], result.seqs[0] + 1)
      assert.deepEqual(result.queue, { meta: result.a.meta, writes: result.a.writes })
      assert.deepEqual(result.reset, [["k9", { id: "k9" }]])
      assert.deepEqual(result.b, [["x", { id: "x" }]])
      assert.deepEqual(result.action, [{ seq: result.actionSeq, id: "a1", account: "acc", key: "a1", op: "action", name: "complete", args: { id: "x" } }])
      assert.deepEqual(result.kept, [{ meta: undefined, rows: [], writes: result.a.writes }, { meta: undefined, rows: [], writes: result.action }])
      assert.deepEqual(result.cleared, { meta: undefined, rows: [], writes: [] })
      assert.deepEqual(result.queued, ["/a", "/b"])
      await page.close()
    })

    await t.test("can write again after another tab deletes the database", async () => {
      const page = await open()
      const other = await open()
      try {
        await page.evaluate(async () => {
          window.db = window.storage.createIndexedDBStorage(() => { throw new Error("unexpected fallback") })
          await window.db.read("/reopen")
        })
        await other.evaluate(() => new Promise((resolve, reject) => {
          const request = indexedDB.deleteDatabase("vitehub-sync")
          request.onsuccess = () => resolve()
          request.onerror = () => reject(request.error)
        }))
        const writes = await page.evaluate(async () => {
          await window.db.write("/reopen", { add: [{ id: "m", account: "a", key: "k", op: "delete" }] })
          const queue = await window.db.readQueue("/reopen")
          await window.db.clear()
          return queue.writes.map(write => write.id)
        })
        assert.deepEqual(writes, ["m"])
      }
      finally {
        await other.close()
        await page.close()
      }
    })

    await t.test("an offline insert survives a reload and is sent once when online", async () => {
      server.write({ id: "a", ownerId: "ada", title: "Milk" })
      const page = await open()
      await page.evaluate(async () => {
        window.todos = window.sync.createSync("todos", { interval: false })
        await window.todos.refresh()
      })
      server.offline = true
      const key = await page.evaluate(async () => {
        const write = window.todos.insert({ title: "Eggs" })
        write.then(undefined, () => undefined)
        await window.todos.refresh()
        return write.key
      })
      await page.reload()
      await page.waitForFunction(() => window.ready)
      const restored = await page.evaluate(async () => {
        window.todos = window.sync.createSync("todos", { interval: false })
        await window.todos.refresh()
        const { rows, queued, persisted, status } = window.todos.getState()
        return { rows, queued, persisted, status }
      })
      assert.equal(restored.persisted, true)
      assert.equal(restored.status, "offline")
      assert.equal(restored.queued, 1)
      assert.deepEqual(restored.rows.map(row => row.title), ["Milk", "Eggs"])
      assert.equal(server.applied.length, 0)
      server.offline = false
      const sent = await page.evaluate(async () => {
        await window.todos.refresh()
        const { rows, queued, status } = window.todos.getState()
        return { rows, queued, status }
      })
      assert.deepEqual(sent, { rows: [{ id: "a", ownerId: "ada", title: "Milk" }, { id: key, ownerId: "ada", title: "Eggs" }], queued: 0, status: "ready" })
      assert.equal(server.applied.length, 1)
      await page.close()
    })

    await t.test("a write of a subset that the page left goes out after a reload, also when the subset never opens again", async () => {
      const page = await open()
      server.offline = true
      const key = await page.evaluate(async () => {
        const list = window.sync.createSync("todos", { where: { listId: "left" }, interval: false })
        const write = list.insert({ title: "Left behind" })
        write.then(undefined, () => undefined)
        await list.refresh()
        return write.key
      })
      await page.reload()
      await page.waitForFunction(() => window.ready)
      server.offline = false
      await page.evaluate(() => window.sync.createSync("todos", { interval: false }).refresh())
      await until(() => server.rows.has(key))
      assert.deepEqual(server.rows.get(key), { id: key, ownerId: "ada", listId: "left", title: "Left behind" })
      await page.close()
    })

    await t.test("two tabs see each other's writes, and each write is sent once", async () => {
      const one = await open()
      const two = await open()
      for (const page of [one, two]) await page.evaluate(() => { window.todos = window.sync.createSync("todos", { interval: false }); return window.todos.refresh() })
      const before = server.applied.length
      const key = await one.evaluate(() => window.todos.insert({ title: "Bread" }).key)
      await two.waitForFunction(key => window.todos.getState().rows.some(row => row.id === key), key)
      await one.evaluate(key => window.todos.update(key, { title: "Rye bread" }), key)
      await two.evaluate(() => window.todos.refresh())
      await one.evaluate(() => window.todos.refresh())
      await two.waitForFunction(key => window.todos.getState().queued === 0 && window.todos.get(key)?.title === "Rye bread", key)
      assert.equal(server.applied.length - before, 2)
      // Without Web Locks both tabs may send a write. The server answers the second with `duplicate`.
      if (secure) assert.equal(server.requests.filter(request => request.method === "POST" && request.url.pathname !== syncLiveRoute).flatMap(request => request.body.mutations).filter(mutation => mutation.key === key || mutation.value?.id === key).length, 2)
    })

    await t.test("clearSync() forgets the stored copy in every tab", async () => {
      const [one, two] = context.pages()
      server.offline = true
      await one.evaluate(() => { window.todos.insert({ title: "Secret" }).then(undefined, () => undefined) })
      await two.waitForFunction(() => window.todos.getState().queued === 1)
      await one.evaluate(() => window.sync.clearSync())
      await two.waitForFunction(() => window.todos.getState().rows.length === 0 && window.todos.getState().queued === 0)
      const stored = await two.evaluate(async () => {
        const db = window.storage.createIndexedDBStorage(() => { throw new Error("no fallback") })
        return db.read("/_vitehub/sync/todos")
      })
      assert.deepEqual(stored, { meta: undefined, rows: [], writes: [] })
      server.offline = false
    })

    await t.test("an action that another tab sends resolves with its result in the tab that called it", async () => {
      server.actions.complete = () => ({ answer: 42 })
      const one = await open()
      const two = await open()
      await one.evaluate(() => {
        window.down = false
        window.calls = window.sync.createSync("todos", { where: { listId: "calls" }, interval: false, fetch: (input, init) => window.down ? Promise.reject(new TypeError("Failed to fetch")) : fetch(input, init) })
        return window.calls.refresh()
      })
      await two.evaluate(() => {
        window.calls = window.sync.createSync("todos", { where: { listId: "calls" }, interval: false })
        return window.calls.refresh()
      })
      // The first tab loses the network, so the second tab sends its action.
      await one.evaluate(() => {
        window.down = true
        window.call = window.calls.actions.complete({ id: "x" })
        window.call.then((value) => {
          window.answer = value
        })
      })
      await two.waitForFunction(() => window.calls.getState().queued === 1)
      await two.evaluate(() => window.calls.refresh())
      await one.waitForFunction(() => window.answer !== undefined)
      assert.deepEqual(await one.evaluate(() => window.answer), { answer: 42 })
      // The calling tab read the result, so IndexedDB does not keep it.
      const left = await one.evaluate(async () => {
        const db = window.storage.createIndexedDBStorage(() => { throw new Error("no fallback") })
        return [...await db.takeResults([window.call.key])]
      })
      assert.deepEqual(left, [])
      await one.evaluate(() => window.calls.destroy())
      await two.evaluate(() => window.calls.destroy())
      await one.close()
      await two.close()
    })

    await t.test("a push answer from before another tab deleted the database keeps the write of the other tab", async () => {
      const isolated = await serve(await browser.newContext())
      try {
        const where = { listId: "reset-push" }
        server.write({ id: "rp", ownerId: "ada", listId: "reset-push", title: "Before" })
        const a = await open(isolated)
        await a.evaluate((where) => {
          window.todos = window.sync.createSync("todos", { where, interval: false })
          return window.todos.refresh()
        }, where)
        const answer = hold("POST")
        const first = await a.evaluate(() => {
          const write = window.todos.insert({ title: "From A" })
          write.then(() => { window.state = "applied" }, (error) => { window.state = error.code })
          return write.key
        })
        await answer.reached
        const [sent] = await outbox(a)
        const b = await open(isolated)
        await deleteDatabase(b)
        const second = await b.evaluate((where) => {
          window.down = true
          window.todos = window.sync.createSync("todos", { where, interval: false, fetch: (input, init) => window.down ? Promise.reject(new TypeError("Failed to fetch")) : fetch(input, init) })
          const write = window.todos.insert({ title: "From B" })
          write.then(() => { window.state = "applied" }, (error) => { window.state = error.code })
          return write.key
        }, where)
        let queued = []
        await until(async () => (queued = await outbox(b)).length === 1)
        assert.equal(queued[0].seq, sent.seq)
        answer.release()
        await a.waitForFunction(() => window.state !== undefined)
        await a.evaluate(() => window.todos.refresh())
        await b.evaluate(() => {
          window.down = false
          return window.todos.refresh()
        })
        await until(() => server.rows.has(second))
        await b.waitForFunction(() => window.state !== undefined)
        assert.equal(await b.evaluate(() => window.state), "applied")
        assert.ok(server.rows.has(first))
        assert.equal(await a.evaluate(() => window.state), "SYNC_CLEARED")
        await a.evaluate(() => window.todos.refresh())
        const titles = await a.evaluate(() => window.todos.getState().rows.map(row => row.title))
        assert.deepEqual(titles.sort(), ["Before", "From A", "From B"])
      }
      finally {
        await isolated.close()
      }
    })

    await t.test("a pull answer from before another tab deleted the database does not store a cursor without its rows", async () => {
      const isolated = await serve(await browser.newContext())
      try {
        const where = { listId: "reset-pull" }
        server.write({ id: "r1", ownerId: "ada", listId: "reset-pull", title: "One" })
        server.write({ id: "r2", ownerId: "ada", listId: "reset-pull", title: "Two" })
        const a = await open(isolated)
        await a.evaluate((where) => {
          window.todos = window.sync.createSync("todos", { where, interval: false })
          return window.todos.refresh()
        }, where)
        server.write({ id: "r2", ownerId: "ada", listId: "reset-pull", title: "Two changed" })
        const answer = hold("GET")
        const pulling = a.evaluate(() => window.todos.refresh())
        await answer.reached
        await deleteDatabase(await open(isolated))
        answer.release()
        await pulling
        await a.evaluate(() => window.todos.refresh())
        const stored = await (await open(isolated)).evaluate(async (where) => {
          const todos = window.sync.createSync("todos", { where, interval: false, fetch: () => Promise.reject(new TypeError("Failed to fetch")) })
          await todos.refresh()
          return todos.getState().rows.map(row => row.title)
        }, where)
        assert.deepEqual(stored, ["One", "Two changed"])
      }
      finally {
        await isolated.close()
      }
    })

    await t.test("after a newer format replaces the database, a tab keeps its rows in memory from a full snapshot", async () => {
      const isolated = await serve(await browser.newContext())
      try {
        const where = { listId: "reset-format" }
        server.write({ id: "f1", ownerId: "ada", listId: "reset-format", title: "One" })
        server.write({ id: "f2", ownerId: "ada", listId: "reset-format", title: "Two" })
        const a = await open(isolated)
        await a.evaluate((where) => {
          window.todos = window.sync.createSync("todos", { where, interval: false })
          return window.todos.refresh()
        }, where)
        server.write({ id: "f2", ownerId: "ada", listId: "reset-format", title: "Two changed" })
        const answer = hold("GET")
        const pulling = a.evaluate(() => window.todos.refresh())
        await answer.reached
        const b = await open(isolated)
        await b.evaluate(() => new Promise((resolve, reject) => {
          const request = indexedDB.open("vitehub-sync", 1000)
          request.onupgradeneeded = () => {
            for (const name of Array.from(request.result.objectStoreNames)) request.result.deleteObjectStore(name)
          }
          request.onsuccess = () => {
            request.result.close()
            resolve()
          }
          request.onerror = () => reject(request.error)
          request.onblocked = () => reject(new Error("Another connection blocked the upgrade."))
        }))
        answer.release()
        await pulling
        await a.evaluate(() => window.todos.refresh())
        const reopened = await a.evaluate(async (where) => {
          window.todos.destroy()
          window.todos = window.sync.createSync("todos", { where, interval: false })
          await window.todos.refresh()
          const { rows, persisted } = window.todos.getState()
          return { titles: rows.map(row => row.title), persisted }
        }, where)
        assert.deepEqual(reopened, { titles: ["One", "Two changed"], persisted: false })
        const key = await a.evaluate(async () => (await window.todos.insert({ title: "After" })).id)
        assert.equal(server.rows.get(key)?.title, "After")
        const newer = await b.evaluate(() => new Promise((resolve) => {
          const request = indexedDB.open("vitehub-sync")
          request.onsuccess = () => {
            const { version, objectStoreNames } = request.result
            request.result.close()
            resolve({ version, stores: objectStoreNames.length })
          }
        }))
        assert.deepEqual(newer, { version: 1000, stores: 0 })
      }
      finally {
        await isolated.close()
      }
    })
  })
}
