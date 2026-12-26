import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { runInNewContext } from "node:vm"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createSealing } from "@vite-hub/env/server"

import { webPushTables } from "../src/database.ts"
import { createWebPush } from "../src/index.ts"
import { toBase64Url } from "../src/web-push.ts"
import { workerSource } from "../src/worker.ts"
import { keys, subscription } from "./browser.ts"

const sealing = createSealing(async () => "a".repeat(64))
const hi = { to: { user: "ada" }, title: "Hi" }
let answer: () => Response | Promise<Response>

beforeEach(() => {
  answer = () => new Response(null, { status: 201 })
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async () => answer())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function start(sessions?: () => Promise<string[]>) {
  const client = createClient({ url: ":memory:" })
  for (const statement of webPushTables) await client.execute(statement)
  const webPush = createWebPush({ database: () => drizzle({ client }), ...sealing, sessions, subject: () => "https://example.com" })
  const count = async () => (await client.execute("select endpoint from vitehub_web_push_subscriptions")).rows.length
  return { client, count, webPush }
}

const { endpoint } = subscription("phone")
const offCurve = new Uint8Array(65).fill(1)
offCurve[0] = 4

it.each([
  ["a public key outside the curve", { endpoint, keys: { ...keys, p256dh: toBase64Url(offCurve) } }],
  ["a password", { endpoint: endpoint.replace("https://", "https://:pw@"), keys }],
  ["an uppercase host", { endpoint: endpoint.replace("fcm", "FCM"), keys }],
  ["the default port", { endpoint: endpoint.replace(".com/", ".com:443/"), keys }],
  ["a hash", { endpoint: `${endpoint}#1`, keys }],
  ["an empty hash", { endpoint: `${endpoint}#`, keys }],
  ["a space around it", { endpoint: ` ${endpoint}`, keys }],
  ["a NUL", { endpoint: `${endpoint}\0`, keys }],
  ["characters a URL encodes", { endpoint: `${endpoint}一`, keys }],
])("save refuses a subscription with %s", async (_, input) => {
  const { count, webPush } = await start()
  const [error] = await webPush.save(input, { user: "ada" })
  expect([error?.code, await count()]).toEqual(["WEB_PUSH_SUBSCRIPTION_INVALID", 0])
})

it("a device that signs in again while a send checks its old session stays saved", async () => {
  let resave = async () => {}
  const { count, webPush } = await start(async () => {
    await resave()
    return ["new"]
  })
  await webPush.save(subscription("phone"), { user: "ada", session: "old" })
  resave = async () => void await webPush.save(subscription("phone"), { user: "ada", session: "new" })
  await webPush.send(hi)
  expect(await count()).toBe(1)
})

it("a device that saves itself again before a late 410 stays saved", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.now())
  const { count, webPush } = await start()
  await webPush.save(subscription("phone"), { user: "ada" })
  let attempts = 0
  answer = async () => {
    attempts++
    await webPush.save(subscription("phone"), { user: "ada" })
    return new Response(null, { status: 410 })
  }
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 0, gone: 1, failed: 0 }])
  expect(attempts).toBe(1)
  expect(await count()).toBe(1)
})

it("a change of owner during session lookup stops the first delivery", async () => {
  let change = async () => {}
  const { webPush } = await start(async () => {
    await change()
    return ["open"]
  })
  await webPush.save(subscription("phone"), { user: "ada", session: "open" })
  change = async () => void await webPush.save(subscription("phone"), { user: "bob" })
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 0, gone: 0, failed: 0 }])
})

it("a retry skips a session that ended after the first request", async () => {
  let open = true
  const { webPush, count } = await start(async () => open ? ["session"] : [])
  await webPush.save(subscription("phone"), { user: "ada", session: "session" })
  answer = () => {
    const status = open ? 410 : 201
    open = false
    return new Response(null, { status })
  }
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 0, gone: 1, failed: 0 }])
  expect(await count()).toBe(0)
})

it("a queued delivery skips a device that changed owners", async () => {
  const { webPush } = await start()
  for (let i = 0; i < 51; i++) await webPush.save(subscription(`d${i}`), { user: "ada" })
  let changed: ReturnType<typeof webPush.save> | undefined
  answer = async () => {
    changed ??= webPush.save(subscription("d50"), { user: "bob" })
    await changed
    return new Response(null, { status: 201 })
  }
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 50, gone: 0, failed: 0 }])
})

it("an ended session that the Database cannot delete does not stop the other devices", async () => {
  const { client, webPush } = await start(async () => ["open"])
  await webPush.save(subscription("live"), { user: "ada", session: "open" })
  await webPush.save(subscription("dead"), { user: "ada", session: "ended" })
  await client.execute("create trigger ro before delete on vitehub_web_push_subscriptions begin select raise(abort, 'read only'); end")
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 1, gone: 0, failed: 0 }])
  expect(console.error).toHaveBeenCalledWith("[vitehub] Web Push could not remove the subscription of an ended session")
  await client.execute("update vitehub_web_push_subscriptions set created_at = 0")
  answer = () => new Response(null, { status: 410 })
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 0, gone: 0, failed: 1 }])
  expect(console.error).toHaveBeenCalledWith("[vitehub] Web Push could not reach a device")
})

it("a send reaches every device with at most 50 requests at once", async () => {
  const { webPush } = await start()
  for (let i = 0; i < 120; i++) await webPush.save(subscription(`d${i}`), { user: "ada" })
  let flying = 0
  let peak = 0
  answer = async () => {
    peak = Math.max(peak, ++flying)
    await new Promise(resolve => setTimeout(resolve, 20))
    flying--
    return new Response(null, { status: 201 })
  }
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 120, gone: 0, failed: 0 }])
  expect(peak).toBeLessThanOrEqual(50)
})

it("data that is not JSON is a message error", async () => {
  const { webPush } = await start()
  const [error] = await webPush.send({ ...hi, data: { id: 1n } })
  expect(error?.code).toBe("WEB_PUSH_MESSAGE_INVALID")
})

it.each([
  [undefined, "https://example.com/app/"],
  ["", "https://example.com/app/"],
  ["builds/42", "https://example.com/app/builds/42"],
  ["?tab=1", "https://example.com/app/?tab=1"],
  ["/builds", "https://example.com/builds"],
])("a click on a notification with url %j opens %s", async (url, page) => {
  const listeners: Record<string, (event: unknown) => void> = {}
  const openWindow = vi.fn(async () => {})
  runInNewContext(workerSource, {
    URL,
    self: {
      addEventListener: (name: string, run: (event: unknown) => void) => { listeners[name] = run },
      clients: { matchAll: async () => [], openWindow },
      location: { origin: "https://example.com" },
      registration: { scope: "https://example.com/app/_vitehub/web-push/" },
    },
  })
  let done: unknown
  listeners.notificationclick!({ notification: { close() {}, data: { url } }, waitUntil: (task: unknown) => { done = task } })
  await done
  expect(openWindow).toHaveBeenCalledExactlyOnceWith(page)
})

it("subscribe settles when the browser discards the new service worker", async () => {
  const installing = Object.assign(new EventTarget(), { state: "installing" })
  const refused = new Error("no active Service Worker")
  const pushManager = { getSubscription: async () => null, subscribe: async () => { throw refused } }
  vi.stubGlobal("navigator", { serviceWorker: { register: async () => ({ installing, pushManager }) } })
  vi.stubGlobal("window", { PushManager: 1, Notification: 1 })
  vi.stubGlobal("Notification", { permission: "granted", requestPermission: async () => "granted" })
  answer = () => Response.json({ publicKey: keys.p256dh })
  const { webPush } = await import("../src/client.ts")
  const result = webPush.subscribe().then(() => "resolved", (error: unknown) => error)
  await new Promise(resolve => setTimeout(resolve, 20))
  installing.state = "redundant"
  installing.dispatchEvent(new Event("statechange"))
  expect(await result).toBeInstanceOf(Error)
})
