import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { build } from "vite"

const output = await build({
  configFile: false,
  logLevel: "silent",
  build: { write: false, minify: false, lib: { entry: fileURLToPath(new URL("../../src/client.ts", import.meta.url)), formats: ["es"], fileName: "entry" } },
})
const client = (Array.isArray(output) ? output[0] : output).output.find(chunk => chunk.type === "chunk" && chunk.isEntry).code
const origin = "http://localhost:4873"
const clientUrl = `${origin}/client.js`

test("a waiting comment keeps its picture in IndexedDB across a reload", { timeout: 120_000 }, async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === "/client.js") return route.fulfill({ contentType: "text/javascript", body: client })
    return route.fulfill({
      contentType: "text/html",
      body: `<script type="module">
        import { createCommentsClient } from "/client.js"
        // A transport whose create never answers on the first page, as a tab that closes while it sends.
        window.mount = (send) => {
          const transport = {
            list: async () => [], get: async () => null, users: async () => [],
            create: send, reply: send, edit: send, delete: send, resolve: send, reopen: send,
          }
          window.comments = createCommentsClient({ transport, user: { id: "ana" }, outbox: { account: "ana" } })
          window.comments.start()
        }
        window.ready = true
      </script>`,
    })
  })

  const page = await context.newPage()
  await page.goto(`${origin}/`)
  await page.waitForFunction(() => window.ready)
  const saved = await page.evaluate(async () => {
    window.mount(() => new Promise(() => undefined))
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
    const thread = await window.comments.create({ subject: { kind: "page", id: "/" }, anchor: { kind: "page" }, body: "See the picture", files: [new File([bytes], "shot.png", { type: "image/png" })] })
    return { id: thread.id, persisted: window.comments.outbox.persisted }
  })
  assert.equal(saved.persisted, true)
  await page.waitForFunction(() => window.comments.outbox.entries.some(entry => entry.status === "sending"))

  await page.reload()
  await page.waitForFunction(() => window.ready)
  const sent = await page.evaluate(async () => {
    const creates = []
    window.mount(async (input) => {
      creates.push(input)
      const message = { id: "m1", threadId: "t1", body: input.body, author: { id: "ana" }, mentions: [], attachments: ["comments/1/shot.png"], createdAt: 1 }
      return { id: "t1", scope: "site", n: 1, subject: input.subject, anchor: input.anchor, status: "open", author: { id: "ana" }, messages: [message], createdAt: 1, updatedAt: 1, requestId: input.requestId }
    })
    const start = Date.now()
    while (window.comments.outbox.entries.length > 0 || creates.length === 0) {
      if (Date.now() - start > 10_000) throw new Error("The saved comment did not go out.")
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const [file] = creates[0].files
    return {
      requestId: creates[0].requestId,
      body: creates[0].body,
      name: file.name,
      type: file.type,
      bytes: [...new Uint8Array(await file.arrayBuffer())],
      threads: window.comments.threads.map(thread => ({ id: thread.id, waiting: Boolean(thread.delivery) })),
    }
  })
  assert.deepEqual(sent, {
    requestId: saved.id,
    body: "See the picture",
    name: "shot.png",
    type: "image/png",
    bytes: [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3],
    threads: [{ id: "t1", waiting: false }],
  })
})

async function outboxContext(t) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route(`${origin}/**`, route => route.fulfill(route.request().url() === clientUrl
    ? { contentType: "text/javascript", body: client }
    : { contentType: "text/html", body: "" }))
  return context
}

test("replay reads the queue for selection and removal and checks each claim by key", async (t) => {
  const context = await outboxContext(t)
  const page = await context.newPage()
  await page.goto(origin)
  const result = await page.evaluate(async (url) => {
    const { createCommentsClient, createIndexedDBOutboxStore } = await import(url)
    const store = createIndexedDBOutboxStore()
    const account = "ana"
    const input = { subject: { kind: "page", id: "/" }, anchor: { kind: "page" }, body: "Draft" }
    const ids = ["d", "c", "b", "a"]
    await store.update(account, drafts => ids.forEach((id, order) => {
      drafts.set(id, { id, account, requestId: id, order, createdAt: 1, files: [], status: "failed", kind: "create", input })
    }))
    let scans = 0
    const getAll = IDBIndex.prototype.getAll
    IDBIndex.prototype.getAll = function (...args) {
      scans++
      return getAll.apply(this, args)
    }
    const sent = []
    const comments = createCommentsClient({
      user: { id: account },
      outbox: { account, store },
      transport: {
        list: async () => [],
        async create({ requestId }) {
          sent.push(requestId)
          return { ...input, id: requestId, requestId, author: { id: account }, messages: [], status: "open", createdAt: 1, updatedAt: 1 }
        },
      },
    })
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true })
    const until = async (ready) => {
      const start = Date.now()
      while (!ready()) {
        if (Date.now() - start > 10000) throw new Error("The outbox did not settle.")
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    await until(() => comments.outbox.failures.length === ids.length)
    scans = 0
    for (const id of ids) await comments.outbox.retry(id)
    const retries = scans
    scans = 0
    Object.defineProperty(navigator, "onLine", { value: true })
    const stop = comments.start()
    await until(() => !comments.outbox.entries.length)
    const replay = scans
    const peer = createIndexedDBOutboxStore()
    await peer.list(account)
    let cleared
    comments.onChange(() => {
      if (!cleared && comments.outbox.entries.some(entry => entry.status === "sending")) {
        cleared = peer.update(account, drafts => drafts.clear())
      }
    })
    await comments.create({ ...input, requestId: "cleared" })
    await until(() => cleared && !comments.outbox.entries.length)
    await cleared
    stop()
    return { sent, retries, replay }
  }, clientUrl)
  assert.deepEqual(result.sent, ["d", "c", "b", "a"])
  assert.equal(result.retries, 4)
  const startupRefreshAndFinalCheck = 3
  assert.ok(result.replay <= 2 * result.sent.length + startupRefreshAndFinalCheck)
})

test("a peer edit during reload survives a pending retry and a claim handoff", async (t) => {
  const context = await outboxContext(t)
  const first = await context.newPage()
  const peer = await context.newPage()
  for (const page of [first, peer]) {
    await page.goto(origin)
    await page.evaluate(async (url) => {
      const { createCommentsClient, createIndexedDBOutboxStore } = await import(url)
      window.store = createIndexedDBOutboxStore()
      window.sent = []
      window.mount = () => {
        window.comments = createCommentsClient({
          user: { id: "ana" },
          outbox: { account: "ana", store: window.store },
          transport: {
            list: async () => [],
            async create({ requestId, body, subject, anchor }) {
              window.sent.push([requestId, body])
              return { id: requestId, requestId, subject, anchor, author: { id: "ana" }, messages: [], status: "open", createdAt: 1, updatedAt: 1 }
            },
          },
        })
        window.stopClient = window.comments.start()
      }
    }, clientUrl)
  }
  await first.evaluate(async () => {
    await window.store.update("ana", drafts => {
      for (const [order, id] of ["first", "second"].entries()) {
        const input = { subject: { kind: "page", id: "/" }, anchor: { kind: "page" }, body: id }
        drafts.set(id, { id, account: "ana", requestId: id, order, createdAt: 1, files: [], status: "failed", kind: "create", input })
      }
    })
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true })
    const list = window.store.list
    const gate = Promise.withResolvers()
    window.store.list = async account => {
      const rows = await list(account)
      window.store.list = list
      await gate.promise
      return rows
    }
    window.resume = gate.resolve
    window.mount()
    window.retry = window.comments.outbox.retry("first")
  })
  await peer.waitForFunction(async () => (await window.store.list("ana"))[0]?.status === "pending")
  await peer.evaluate(() => window.store.update("ana", drafts => {
    const second = drafts.get("second")
    drafts.set(second.id, { ...second, status: "pending", input: { ...second.input, body: "edited" } })
  }))
  const bodies = await first.evaluate(async () => {
    window.resume()
    await window.retry
    return window.comments.outbox.entries.map(entry => entry.input.body)
  })
  assert.deepEqual(bodies, ["first", "edited"])
  await first.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { value: true })
    const update = window.store.update
    window.store.update = async (account, change) => {
      const result = await update(account, change)
      if ((await window.store.list(account))[0]?.status === "sending") {
        window.stopClient()
        await new Promise(resolve => window.resumeClaim = resolve)
      }
      return result
    }
    dispatchEvent(new Event("online"))
  })
  await first.waitForFunction(() => window.resumeClaim)
  await peer.evaluate(() => window.store.update("ana", drafts => {
    const entry = drafts.get("first")
    drafts.set(entry.id, { ...entry, claim: "peer" })
  }))
  await first.evaluate(() => window.resumeClaim())
  await peer.evaluate(() => window.mount())
  await peer.waitForFunction(() => window.sent.length === 2 && !window.comments.outbox.entries.length)
  assert.deepEqual(await first.evaluate(() => window.sent), [])
  assert.deepEqual(await peer.evaluate(() => window.sent), [["first", "first"], ["second", "edited"]])
  assert.deepEqual(await peer.evaluate(() => window.store.list("ana")), [])
})
