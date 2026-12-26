import { createClient } from "@libsql/client"
import type { InStatement } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { runInNewContext } from "node:vm"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createSealing } from "@vite-hub/env/server"

import { webPushTables } from "../src/database.ts"
import { createWebPush } from "../src/index.ts"
import { createWebPushStore } from "../src/store.ts"
import { generateVapidKeys, toBase64Url } from "../src/web-push.ts"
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

it("batches unchanged and session checks per wave across 120 devices", async () => {
  const client = createClient({ url: ":memory:" })
  for (const statement of webPushTables) await client.execute(statement)
  let dbQueries = 0
  let sessionCalls = 0
  const tracked = Object.assign(Object.create(client), {
    execute: async (stmt: Parameters<typeof client.execute>[0]) => {
      dbQueries++
      return client.execute(stmt)
    },
  })
  const seeder = createWebPush({ database: () => drizzle({ client }), ...sealing, subject: () => "https://example.com" })
  await seeder.publicKey()
  for (let i = 0; i < 120; i++) await seeder.save(subscription(`d${i}`), { user: "ada", session: "s1" })

  const webPush = createWebPush({
    database: () => drizzle({ client: tracked }),
    ...sealing,
    sessions: async () => {
      sessionCalls++
      return ["s1"]
    },
    subject: () => "https://example.com",
  })
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 120, gone: 0, failed: 0 }])
  expect(dbQueries).toBe(5)
  expect(sessionCalls).toBe(3)
  client.close()
})

it("keeps earlier deliveries and still sends to sessionless devices when a later session check fails", async () => {
  let checks = 0
  const { webPush } = await start(async () => {
    if (++checks === 2) throw new Error("Session lookup failed")
    return ["s1"]
  })
  for (let i = 0; i < 101; i++) await webPush.save(subscription(`d${i}`), i === 99 ? { user: "ada" } : { user: "ada", session: "s1" })
  const post = vi.fn(answer)
  vi.stubGlobal("fetch", post)
  expect(await webPush.send(hi)).toEqual([undefined, { sent: 52, gone: 0, failed: 49 }])
  expect(post).toHaveBeenCalledTimes(52)
})

it("skips a device deleted mid-wave and revokes sessions that end between wave 1 and wave 2", async () => {
  let open = ["s1", "s2"]
  const { count, webPush } = await start(async () => open)
  for (let i = 0; i < 50; i++) await webPush.save(subscription(`w1-${i}`), { user: "ada", session: "s1" })
  await webPush.save(subscription("w2-deleted"), { user: "ada", session: "s1" })
  await webPush.save(subscription("w2-revoked"), { user: "ada", session: "s2" })
  await webPush.save(subscription("w2-live"), { user: "ada", session: "s1" })
  await webPush.save(subscription("w2-app"), { user: "ada" })

  let mutated: Promise<unknown> | undefined
  const sentTo: string[] = []
  vi.stubGlobal("fetch", async (url: string) => {
    sentTo.push(url.split("/").at(-1)!)
    mutated ??= (async () => {
      await webPush.removeEndpoint(subscription("w2-deleted").endpoint, "ada")
      open = ["s1"]
    })()
    await mutated
    return new Response(null, { status: 201 })
  })

  expect(await webPush.send(hi)).toEqual([undefined, { sent: 52, gone: 0, failed: 0 }])
  expect(sentTo).not.toContain("w2-deleted")
  expect(sentTo).not.toContain("w2-revoked")
  expect(sentTo).toContain("w2-live")
  expect(sentTo).toContain("w2-app")
  expect(await count()).toBe(52)
})

it("chunks unchangedBatch queries safely under D1's parameter limit", async () => {
  const client = createClient({ url: ":memory:" })
  for (const statement of webPushTables) await client.execute(statement)
  const store = createWebPushStore(() => drizzle({ client }))
  for (let i = 0; i < 110; i++) {
    await store.save({ ...subscription(`c${i}`).keys, endpoint: subscription(`c${i}`).endpoint, user: "ada", session: null, device: null, createdAt: 1000 })
  }
  const all = await store.find({ user: "ada" })
  await store.removeEndpoint(subscription("c5").endpoint, "ada")
  await store.save({ ...subscription("c95").keys, endpoint: subscription("c95").endpoint, user: "bob", session: null, device: null, createdAt: 2000 })

  let maxArgs = 0
  let selectCalls = 0
  const tracked = Object.assign(Object.create(client), {
    execute: async (stmt: InStatement) => {
      selectCalls++
      const args = typeof stmt === "string" ? [] : Array.isArray(stmt.args) ? stmt.args : Object.values(stmt.args ?? {})
      maxArgs = Math.max(maxArgs, args.length)
      return client.execute(stmt)
    },
  })
  const matched = await createWebPushStore(() => drizzle({ client: tracked })).unchangedBatch(all)
  expect(selectCalls).toBe(2)
  expect(maxArgs).toBeLessThanOrEqual(90)
  expect(matched.size).toBe(108)
  expect(matched.has(subscription("c5").endpoint)).toBe(false)
  expect(matched.has(subscription("c95").endpoint)).toBe(false)
  client.close()
})

it("caches VAPID signer and JWT across sends, invalidates on key rotation or subject change, and refreshes JWT after TTL", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-22T12:00:00Z"), toFake: ["Date"] })
  const client = createClient({ url: ":memory:" })
  for (const statement of webPushTables) await client.execute(statement)

  let unsealCalls = 0
  let currentSubject = "https://example.com"
  const authHeaders: string[] = []
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    authHeaders.push((init.headers as Record<string, string>).authorization!)
    return new Response(null, { status: 201 })
  })

  const origImportKey = crypto.subtle.importKey.bind(crypto.subtle)
  const origSign = crypto.subtle.sign.bind(crypto.subtle)
  let ecdsaImports = 0
  let ecdsaSigns = 0
  vi.spyOn(crypto.subtle, "importKey").mockImplementation((...args) => {
    const algo = args[2]
    if (typeof algo === "object" && algo !== null && "name" in algo && algo.name === "ECDSA") ecdsaImports++
    return origImportKey(...args)
  })
  vi.spyOn(crypto.subtle, "sign").mockImplementation((...args) => {
    const algo = args[0]
    if (typeof algo === "object" && algo !== null && "name" in algo && algo.name === "ECDSA") ecdsaSigns++
    return origSign(...args)
  })

  const webPush = createWebPush({
    database: () => drizzle({ client }),
    seal: sealing.seal,
    unseal: async (purpose, value) => {
      unsealCalls++
      return sealing.unseal(purpose, value)
    },
    subject: () => currentSubject,
  })
  await webPush.save(subscription("phone"), { user: "ada" })

  await webPush.send(hi)
  await webPush.send(hi)
  expect([unsealCalls, ecdsaImports, ecdsaSigns]).toEqual([1, 1, 1])
  expect(authHeaders[1]).toBe(authHeaders[0])

  vi.setSystemTime(Date.parse("2026-12-22T13:05:00Z"))
  await webPush.send(hi)
  expect([unsealCalls, ecdsaImports, ecdsaSigns]).toEqual([1, 1, 2])
  expect(authHeaders[2]).not.toBe(authHeaders[0])

  currentSubject = "mailto:ops@example.com"
  await webPush.send(hi)
  expect([unsealCalls, ecdsaImports, ecdsaSigns]).toEqual([2, 2, 3])
  const subjectClaims = JSON.parse(Buffer.from(authHeaders[3]!.split(".")[1]!, "base64url").toString())
  expect(subjectClaims.sub).toBe("mailto:ops@example.com")

  const rotated = await generateVapidKeys()
  const sealedRotated = await sealing.seal("web-push:vapid", rotated.privateKey)
  await client.execute({ sql: "update vitehub_web_push_keys set public_key = ?, private_key = ?", args: [rotated.publicKey, sealedRotated] })
  await webPush.send(hi)
  expect([unsealCalls, ecdsaImports, ecdsaSigns]).toEqual([3, 3, 4])
  expect(authHeaders[4]).toContain(`k=${rotated.publicKey}`)

  vi.useRealTimers()
  client.close()
})
