import { afterEach, describe, expect, it } from "vitest"

import { until } from "./client-harness.ts"
import { serveNotes } from "./client-http-harness.ts"

let close: (() => Promise<void>) | undefined

afterEach(async () => {
  await close?.()
  close = undefined
})

async function answerFirstPush(status: number, headers: Record<string, string> = {}, body = "") {
  const app = await serveNotes()
  close = app.close
  const { store, browser } = app.open()
  await until(() => store.getState().status === "ready", 10_000)
  app.state.offline = true
  for (const id of ["a", "b", "c"]) store.insert({ id, body: id })
  await until(() => store.getState().status === "offline", 10_000)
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

  it("still refuses the writes when the answer has a Sync code", async () => {
    const { store } = await answerFirstPush(400, { "content-type": "application/json" }, JSON.stringify({ code: "SYNC_BAD_REQUEST", message: "Bad body." }))
    await until(() => store.getState().failures.length === 3, 10_000)
    expect(store.getState()).toMatchObject({ queued: 0, failures: [{ error: { code: "SYNC_BAD_REQUEST" } }, {}, {}] })
  })
})
