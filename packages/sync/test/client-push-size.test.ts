import { afterEach, describe, expect, it } from "vitest"

import { syncPushBytes } from "../src/protocol.ts"
import { until } from "./client-harness.ts"
import { serveNotes } from "./client-http-harness.ts"

let close: (() => Promise<void>) | undefined

afterEach(async () => {
  await close?.()
  close = undefined
})

async function queueOffline(queued: { id: string, body: string }[]) {
  const app = await serveNotes()
  close = app.close
  const tab = app.open()
  await until(() => tab.store.getState().status === "ready", 10_000)
  app.state.offline = true
  for (const note of queued) tab.store.insert(note)
  await until(() => tab.store.getState().status === "offline", 10_000)
  return { app, ...tab }
}

function manyNotes(count: number, size: number): { id: string, body: string }[] {
  return Array.from({ length: count }, (_, index) => ({ id: `note-${String(index).padStart(3, "0")}`, body: "x".repeat(size) }))
}

async function reconnect(app: Awaited<ReturnType<typeof serveNotes>>, tab: Pick<Awaited<ReturnType<typeof queueOffline>>, "store" | "browser">) {
  app.state.offline = false
  tab.browser.emit("online")
  await until(() => tab.store.getState().queued === 0 && tab.store.getState().status === "ready", 10_000)
}

describe("push size", () => {
  it("sends 60 offline notes of 20 KB in pushes under the body limit", async () => {
    const { app, store, browser } = await queueOffline(manyNotes(60, 20_000))
    await reconnect(app, { store, browser })
    expect(store.getState().failures).toEqual([])
    expect(await app.rows()).toHaveLength(60)
    expect(app.state.pushes.every(push => push.status === 200 && push.bytes <= syncPushBytes)).toBe(true)
  })

  it("halves a push that a proxy refuses with 413", async () => {
    const { app, store, browser } = await queueOffline(manyNotes(60, 20_000))
    app.state.proxy = ({ method, bytes }) => method === "POST" && bytes > 300_000 ? new Response("Request Entity Too Large", { status: 413 }) : undefined
    await reconnect(app, { store, browser })
    expect(store.getState().failures).toEqual([])
    expect(await app.rows()).toHaveLength(60)
    expect(app.state.pushes.some(push => push.status === 413)).toBe(true)
  })

  it("refuses one write that is larger than the limit, and sends the others", async () => {
    const { app, store, browser } = await queueOffline([{ id: "big", body: "x".repeat(syncPushBytes + 10) }, { id: "small", body: "hello" }])
    await reconnect(app, { store, browser })
    expect(store.getState().failures).toMatchObject([{ key: "big", error: { code: "SYNC_BAD_REQUEST" } }])
    expect((await app.rows()).map(row => row.id)).toEqual(["small"])
  })
})
