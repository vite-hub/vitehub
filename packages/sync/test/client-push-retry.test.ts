import { afterEach, describe, expect, it } from "vitest"

import { defineSync } from "../src/define.ts"
import { syncRoute } from "../src/protocol.ts"
import { createSyncHandler } from "../src/runtime.ts"
import { until } from "./client-harness.ts"
import { notes, serveNotes } from "./client-http-harness.ts"

let close: (() => Promise<void>) | undefined

afterEach(async () => {
  await close?.()
  close = undefined
})

async function queueOfflineWrites() {
  const app = await serveNotes()
  close = app.close
  const { store, browser } = app.open()
  await until(() => store.getState().status === "ready", 10_000)
  app.state.offline = true
  for (const id of ["a", "b", "c"]) store.insert({ id, body: id })
  await until(() => store.getState().status === "offline", 10_000)
  return { app, store, browser }
}

async function answerFirstPush(status: number, headers: Record<string, string> = {}, body = "") {
  const { app, store, browser } = await queueOfflineWrites()
  let answered = false
  app.state.proxy = ({ method }) => {
    if (method !== "POST" || answered) return undefined
    answered = true
    return new Response(body, { status, headers })
  }
  app.state.offline = false
  browser.emit("online")
  await until(() => answered && (store.getState().error !== null || store.getState().failures.length > 0), 10_000)
  return { app, store, browser }
}

describe("a push answer without a Sync code", () => {
  it.each([
    [429, { "retry-after": "1" }],
    [408, {}],
    [404, { "content-type": "text/html" }],
  ])("keeps the writes queued after %i and sends them on the retry", async (status, headers) => {
    const { app, store, browser } = await answerFirstPush(status, headers, "<html>Not now</html>")
    expect(store.getState()).toMatchObject({ queued: 3, failures: [], error: { code: "SYNC_SERVER_ERROR", status } })
    expect(browser.timers.map(timer => timer.ms)).toEqual([status === 429 ? 1000 : expect.any(Number)])
    browser.fire()
    await until(() => store.getState().queued === 0 && store.getState().status === "ready", 10_000)
    expect(store.getState().failures).toEqual([])
    expect((await app.rows()).map(row => row.id)).toEqual(["a", "b", "c"])
  })

  it("waits the Retry-After date of a 503", async () => {
    const { browser } = await answerFirstPush(503, { "retry-after": new Date(Date.now() + 120_000).toUTCString() })
    const [delay] = browser.timers.map(timer => timer.ms)
    expect(delay).toBeGreaterThan(100_000)
    expect(delay).toBeLessThanOrEqual(120_000)
  })

  it.each(["timer", "refresh", "online"] as const)("keeps Retry-After on visibility changes until %s", async (resume) => {
    const { app, store, browser } = await answerFirstPush(429, { "retry-after": "120" })
    const [timer] = browser.timers
    expect(timer?.ms).toBe(120_000)
    browser.emit("hidden")
    browser.emit("visible")
    expect(browser.timers[0]).toBe(timer)
    expect(app.state.pushes).toHaveLength(1)

    if (resume === "timer") browser.fire()
    else if (resume === "refresh") await store.refresh()
    else {
      browser.emit("offline")
      browser.emit("online")
    }
    await until(() => store.getState().queued === 0, 10_000)
    expect(app.state.pushes.map(push => push.status)).toEqual([429, 200])
  })

  it("doubles push backoff even when the intervening pull succeeds", async () => {
    const { app, store, browser } = await answerFirstPush(429)
    const [first = 0] = browser.timers.map(timer => timer.ms)
    expect(first).toBeGreaterThan(0)
    let pulled = false
    app.state.proxy = ({ method }) => {
      if (method === "POST") return new Response(null, { status: 429 })
      pulled = true
    }
    browser.fire()
    await until(() => browser.timers.length > 0, 10_000)
    expect(pulled).toBe(true)
    expect(store.getState().queued).toBe(3)
    expect(browser.timers.map(timer => timer.ms)).toEqual([2 * first])
  })

  it("still refuses the writes when the answer has a Sync code", async () => {
    const { store } = await answerFirstPush(400, { "content-type": "application/json" }, JSON.stringify({ code: "SYNC_BAD_REQUEST", message: "Bad body." }))
    await until(() => store.getState().failures.length === 3, 10_000)
    expect(store.getState()).toMatchObject({ queued: 0, failures: [{ error: { code: "SYNC_BAD_REQUEST" } }, {}, {}] })
  })
})

it("does not retry the generated handler's unknown name refusal on push or pull", async () => {
  const { app, store, browser } = await queueOfflineWrites()
  const handler = createSyncHandler({ definitions: { renamed: defineSync({ table: notes, where: () => false }) }, db: () => undefined })
  const url = new URL(syncRoute("notes"), "http://localhost")
  const push = await handler.fetch(new Request(url, { method: "POST" }))
  const pull = await handler.fetch(new Request(url))
  app.state.proxy = ({ method }) => method === "POST" ? push.clone() : undefined
  app.state.offline = false
  browser.emit("online")

  await until(() => browser.timers.length > 0 || store.getState().failures.length === 3, 10_000)
  expect(browser.timers).toEqual([])
  expect(store.getState()).toMatchObject({ queued: 0, failures: Array.from({ length: 3 }, () => ({ error: { code: "SYNC_UNKNOWN_NAME" } })) })

  app.state.proxy = () => pull.clone()
  await store.refresh()
  expect(browser.timers).toEqual([])
  expect(store.getState()).toMatchObject({ error: { code: "SYNC_UNKNOWN_NAME", status: 404 } })
})
