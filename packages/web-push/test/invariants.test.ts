import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto"
import { runInNewContext } from "node:vm"

import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import * as fc from "fast-check"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createSealing } from "@vite-hub/env/server"

import { webPush as browserPush } from "../src/client.ts"
import { webPushPostgresTables, webPushTables } from "../src/database.ts"
import { createWebPush } from "../src/index.ts"
import { createVapidSigner, generateVapidKeys, isPushSubscription, maxPayloadBytes, sendWebPush } from "../src/web-push.ts"
import { workerSource } from "../src/worker.ts"
import { keys, subscription } from "./browser.ts"

import type { WebPushDatabase, WebPushMessage } from "../src/index.ts"

vi.setConfig({ testTimeout: 20_000 })

const sealing = createSealing(async () => "a".repeat(64))
const hi: WebPushMessage = { to: { user: "ada" }, title: "Hi" }
const bytes = (text: string) => Buffer.from(text, "base64url")
interface Push { url: string, headers: Record<string, string>, body: Uint8Array }
let pushes: Push[] = []
let answer: (url: string) => Response = () => new Response(null, { status: 201 })

beforeEach(() => {
  pushes = []
  answer = () => new Response(null, { status: 201 })
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async (url: string, init: Omit<Push, "url">) => {
    pushes.push({ url, headers: init.headers, body: init.body })
    return answer(url)
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const over = (database: WebPushDatabase, sessions?: () => Promise<string[]>) => createWebPush({ database: () => database, ...sealing, ...sessions ? { sessions } : {}, subject: () => "https://example.com" })

async function sqlite() {
  const client = createClient({ url: ":memory:" })
  for (const statement of webPushTables) await client.execute(statement)
  const gated = (before: (sql: string, args: string) => Promise<void> | void) => drizzle({ client: Object.assign(Object.create(client), {
    execute: async (statement: { sql: string, args: [] }) => {
      await before(statement.sql, JSON.stringify(statement.args))
      return client.execute(statement)
    },
  }) })
  return { client, db: drizzle({ client }), gated }
}

function signedWith({ headers, url }: Push) {
  const [, head, claims, signature, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(headers.authorization!)!
  const point = bytes(k!)
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } })
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, bytes(signature!))).toBe(true)
  expect(JSON.parse(bytes(head!).toString())).toEqual({ typ: "JWT", alg: "ES256" })
  const { aud, exp, sub } = JSON.parse(bytes(claims!).toString())
  expect({ aud, sub }).toEqual({ aud: new URL(url).origin, sub: "https://example.com" })
  expect(exp - Date.now() / 1000).toBeGreaterThan(0)
  expect(exp - Date.now() / 1000).toBeLessThanOrEqual(86_400)
  return k
}

interface Race { servers: Promise<unknown>[], check: () => Promise<void> }

async function everyInterleaving(run: (turn: (server: number) => Promise<void>) => Promise<Race>) {
  const pending: number[][] = [[]]
  let count = 0
  while (pending.length) {
    const prefix = pending.pop()!
    const parked = new Map<number, () => void>()
    const { servers, check } = await run(server => new Promise(resolve => parked.set(server, resolve)))
    const done = new Set<number>()
    servers.forEach((server, i) => void server.finally(() => done.add(i)))
    for (let step = 0; done.size < servers.length; step++) {
      await vi.waitUntil(() => parked.size + done.size === servers.length, { interval: 0, timeout: 5000 })
      const ready = [...parked.keys()].sort()
      if (!ready.length) break
      if (step >= prefix.length) {
        for (const other of ready.slice(1)) pending.push([...prefix, other])
        prefix.push(ready[0]!)
      }
      const go = parked.get(prefix[step]!)!
      parked.delete(prefix[step]!)
      go()
    }
    await check()
    count++
  }
  return count
}

it("two servers that make the first key at once agree on one pair in every order of their queries", async () => {
  const count = await everyInterleaving(async (turn) => {
    const { db, gated } = await sqlite()
    const servers = [0, 1].map(server => over(gated(() => turn(server))).publicKey())
    return { servers, async check() {
      const made = await Promise.all(servers)
      expect(new Set(made.map(([error, key]) => error ?? key)).size).toBe(1)
      await over(db).save(subscription("phone"), { user: "ada" })
      expect((await over(db).send(hi))[1]).toEqual({ sent: 1, gone: 0, failed: 0 })
      expect(signedWith(pushes.at(-1)!)).toBe(made[0]![1])
    } }
  })
  expect(count).toBe(16)
})

it("two servers that send with a migrated plain key both sign with it and leave it sealed in every order of their queries", async () => {
  const plain = await generateVapidKeys()
  const count = await everyInterleaving(async (turn) => {
    pushes = []
    const { client, db, gated } = await sqlite()
    await client.execute({ sql: "insert into vitehub_web_push_keys values ('vapid', ?, ?)", args: [plain.publicKey, plain.privateKey] })
    await over(db).save(subscription("phone"), { user: "ada" })
    const servers = [0, 1].map(server => over(gated(sql => sql.includes("count(*)") ? undefined : turn(server))).send(hi))
    return { servers, async check() {
      expect(await Promise.all(servers)).toEqual(Array.from({ length: 2 }, () => [undefined, { sent: 1, gone: 0, failed: 0 }]))
      await over(db).send(hi)
      expect(pushes.map(signedWith)).toEqual(Array.from({ length: 3 }, () => plain.publicKey))
      const stored = (await client.execute("select private_key from vitehub_web_push_keys")).rows[0]!.private_key
      expect(await sealing.unseal("web-push:vapid", String(stored))).toEqual([undefined, plain.privateKey])
    } }
  })
  expect(count).toBe(20)
})

const outcomes = {
  sent: () => new Response(null, { status: 201 }),
  gone: () => new Response(null, { status: 410 }),
  undeletable: () => new Response(null, { status: 404 }),
  refused: () => new Response("no", { status: 500 }),
  unreadable: () => new Response(new ReadableStream({ start: stream => stream.error(new Error("cut")) }), { status: 400 }),
  offline: () => { throw new TypeError("fetch failed") },
}

it("every device counts once in the report for each pair of outcomes, also when the Database cannot delete", async () => {
  const names = Object.keys(outcomes) as (keyof typeof outcomes)[]
  const { client, db, gated } = await sqlite()
  await over(db).publicKey()
  const failing = gated((sql, args) => {
    if (sql.startsWith("delete") && args.includes("undeletable")) throw new Error("read only")
  })
  answer = url => outcomes[new URL(url).pathname.split("/").at(-1)!.split("-")[0] as keyof typeof outcomes]()
  for (const pair of names.flatMap(first => names.map(second => [first, second]))) {
    await client.execute("delete from vitehub_web_push_subscriptions")
    for (const [i, id] of pair.entries()) await over(db).save(subscription(`${id}-${i}`), { user: "ada" })
    await client.execute("update vitehub_web_push_subscriptions set created_at = 0")
    const count = (kind: string) => pair.filter(name => name === kind).length
    expect(await over(failing).send(hi)).toEqual([undefined, { sent: count("sent"), gone: count("gone"), failed: 2 - count("sent") - count("gone") }])
    expect((await client.execute("select 1 from vitehub_web_push_subscriptions")).rows).toHaveLength(2 - count("gone"))
  }
})

const name = fc.constantFrom("ada", "Ada", "ada ", "a'; --", "%", "ünï", "😀")
const step = fc.record({ act: fc.constantFrom("save", "save", "save", "remove", "removeEndpoint"), user: name, id: fc.constantFrom("a", "A", "b%", "c"), session: fc.option(name, { nil: undefined }), device: fc.option(name, { nil: undefined }) })

it("SQLite and Postgres both match one owner for each endpoint, so no user sees, reaches or removes the device of another", async () => {
  const postgres = new PGlite()
  for (const statement of webPushPostgresTables) await postgres.query(statement)
  const { client, db } = await sqlite()
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 10 }), step, async (steps, probe) => {
    for (const run of [(sql: string) => client.execute(sql), (sql: string) => postgres.query(sql)]) await run("delete from vitehub_web_push_subscriptions")
    const model = new Map<string, typeof probe>()
    const matches = (row: typeof probe, to: typeof probe) => row.user === to.user && (to.device === undefined || row.device === to.device)
    for (const now of steps) {
      if (now.act === "save") model.set(now.id, now)
      if (now.act === "remove") for (const [id, row] of model) if (matches(row, now)) model.delete(id)
      if (now.act === "removeEndpoint" && model.get(now.id)?.user === now.user) model.delete(now.id)
    }
    const owner = model.get(probe.id)
    for (const push of [over(db), over(drizzlePostgres({ client: postgres }))]) {
      for (const { act, device, id, session, user } of steps) {
        if (act === "save") await push.save(subscription(id), { user, session, device })
        else if (act === "remove") await push.remove({ user, device })
        else await push.removeEndpoint(subscription(id).endpoint, user)
      }
      expect(await push.has(subscription(probe.id).endpoint, probe.user, probe.session ?? "")).toEqual([undefined, owner?.user === probe.user && (owner.session === undefined || owner.session === probe.session)])
      pushes = []
      await push.send({ ...hi, to: { user: probe.user, device: probe.device } })
      expect(pushes.map(({ url }) => url).sort()).toEqual([...model].filter(([, row]) => matches(row, probe)).map(([id]) => subscription(id).endpoint).sort())
    }
  }), { numRuns: 30 })
})

it("an endpoint with characters that a URL parser folds, drops or splits on only passes for a listed host over https", async () => {
  const trick = fc.constantFrom(".", "..", "@", ":", ":443", ":8443", "/", "\\", "\t", "\n", " ", "#", "?", "%2e", "%2F", "%00", "。", "．", "ｆ", "ſ", "K", "­", "​", "[::1]", "evil.com", "evil.com/", "@evil.com", "evil.com\\@", "\0")
  const host = fc.constantFrom("fcm.googleapis.com", "jmt17.google.com", "a.push.services.mozilla.com", "web.push.apple.com", "a.notify.windows.com")
  let passed = 0
  await fc.assert(fc.asyncProperty(host, fc.constantFrom("https:", "HTTPS:", "http:", "ftp:"), fc.array(fc.tuple(trick, fc.nat(40)), { maxLength: 3 }), async (base, scheme, tricks) => {
    let endpoint = `${scheme}//${base}/x`
    for (const [text, at] of tricks) endpoint = endpoint.slice(0, at) + text + endpoint.slice(at)
    if (!await isPushSubscription({ endpoint, ...keys })) return
    passed++
    const { host: reached, protocol } = new URL(endpoint)
    const suffix = ["push.services.mozilla.com", "push.apple.com", "notify.windows.com"].some(end => reached.endsWith(`.${end}`) || (reached === end && end !== "notify.windows.com"))
    expect([protocol, suffix || reached === "fcm.googleapis.com" || reached === "jmt17.google.com"]).toEqual(["https:", true])
  }), { numRuns: 20_000 })
  expect(passed).toBeGreaterThan(500)
})

it("a receiver written from RFC 8291 and RFC 8188 reads any payload that fits, with the keys in any base64 form that validation takes", async () => {
  const vapid = { ...await generateVapidKeys(), subject: "https://example.com" }
  const authorize = await createVapidSigner(vapid)
  const spellings: ((text: string) => string)[] = [text => text, text => text.replaceAll("-", "+").replaceAll("_", "/"), text => text.padEnd(Math.ceil(text.length / 4) * 4, "="), text => `${text.slice(0, 5)} \n${text.slice(5)}`, text => ` ${text}`]
  let taken = 0
  await fc.assert(fc.asyncProperty(fc.uint8Array({ maxLength: maxPayloadBytes, size: "max" }), fc.constantFrom(...spellings), fc.constantFrom(...spellings), async (payload, spellKey, spellAuth) => {
    const device = createECDH("prime256v1")
    const point = device.generateKeys()
    const auth = randomBytes(16)
    const row = { endpoint: subscription("phone").endpoint, p256dh: spellKey(point.toString("base64url")), auth: spellAuth(auth.toString("base64url")) }
    if (!await isPushSubscription(row)) return
    taken++
    await sendWebPush(row, new Uint8Array(payload), authorize, 60)
    const push = pushes.at(-1)!
    const body = Buffer.from(push.body)
    const [salt, size, length] = [body.subarray(0, 16), body.readUInt32BE(16), body[20]!]
    const sender = body.subarray(21, 21 + length)
    const record = body.subarray(21 + length)
    expect(body.length).toBeLessThanOrEqual(4096)
    expect(record.length).toBeLessThanOrEqual(size)
    const secret = Buffer.from(hkdfSync("sha256", device.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), point, sender]), 32))
    const derive = (info: string, size: number) => Buffer.from(hkdfSync("sha256", secret, salt, Buffer.from(`Content-Encoding: ${info}\0`), size))
    const open = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12)).setAuthTag(record.subarray(-16))
    const plain = Buffer.concat([open.update(record.subarray(0, -16)), open.final()])
    expect(plain.equals(Buffer.concat([payload, Buffer.from([2])]))).toBe(true)
    expect(signedWith(push)).toBe(vapid.publicKey)
  }), { examples: [[new Uint8Array(maxPayloadBytes), spellings[0]!, spellings[0]!]], numRuns: 60 })
  expect(taken).toBeGreaterThan(20)
})

const permissions = [["default", "default"], ["default", "granted"], ["default", "denied"], ["granted", "granted"], ["denied", "denied"]] as const
const starts = permissions.flatMap(([permission, reply]) => (["none", "current", "other key"] as const).flatMap(held => [true, false].flatMap(saved => (["subscribe", "unsubscribe"] as const).map(act => ({ act, held, permission, reply, saved })))))

it("subscribe and unsubscribe leave the browser, the server and status() in agreement from all 60 start states", async () => {
  const serverKey = Buffer.from(Uint8Array.from({ length: 65 }, (_, i) => i * 3)).toString("base64url")
  const make = (id: string, key: string) => ({ endpoint: id, options: { applicationServerKey: new Uint8Array(bytes(key)).buffer }, toJSON: () => ({ endpoint: id }) })
  vi.stubGlobal("location", { origin: "https://example.com" })
  vi.stubGlobal("window", { Notification: 1, PushManager: 1 })
  expect(starts).toHaveLength(60)
  for (const { act, held, permission, reply, saved } of starts) {
    const notification = { permission: String(permission), requestPermission: async () => { notification.permission = reply } }
    const server = new Set(saved && held !== "none" ? ["old"] : [])
    let current = held === "none" ? null : make("old", held === "current" ? serverKey : "AAAA")
    const pushManager = {
      getSubscription: async () => current && { ...current, unsubscribe: async () => { current = null } },
      subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) => current = make("new", applicationServerKey),
    }
    const registration = { scope: "https://example.com/_vitehub/web-push/", active: { state: "activated" }, pushManager }
    vi.stubGlobal("Notification", notification)
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => registration, register: async () => registration } })
    vi.stubGlobal("fetch", async (path: string, { body, method }: { body?: string, method: string }) => {
      const endpoint = body && JSON.parse(body).endpoint
      if (path.endsWith("/status")) return Response.json({ saved: server.has(endpoint) })
      if (method === "GET") return Response.json({ publicKey: serverKey })
      server[method === "POST" ? "add" : "delete"](endpoint)
      return new Response(null, { status: 204 })
    })
    expect(await browserPush.status()).toBe(permission === "denied" ? "blocked" : permission === "granted" && held === "current" && saved ? "on" : "off")
    const result = await browserPush[act]()
    const allowed = notification.permission === "granted"
    expect(result).toBe(notification.permission === "denied" ? "blocked" : act === "subscribe" && allowed ? "on" : "off")
    expect(await browserPush.status()).toBe(result)
    if (result === "on") expect([...server]).toEqual([current!.endpoint])
    if (act === "unsubscribe" && result === "off") expect([current, server.size]).toEqual([null, 0])
  }
})

it("the service worker shows a message exactly when it has a title, and a click never opens another origin", async () => {
  const url = fc.oneof(fc.webUrl(), fc.string({ unit: "binary" }), fc.constantFrom("//evil.example", "\\\\evil.example", "/\\evil.example", "https:evil.example", "javascript:alert(1)", "data:text/html,x", "https://example.com@evil.example/", "/builds/42", "\t//evil.example"))
  const listeners: Record<string, (event: object) => void> = {}
  const shown: { data: object, renotify: boolean, tag?: string }[] = []
  const opened: string[] = []
  const tasks: unknown[] = []
  const waitUntil = (task: unknown) => tasks.push(task)
  const self = {
    addEventListener: (type: string, run: (event: object) => void) => { listeners[type] = run },
    clients: { matchAll: async () => [], openWindow: async (href: string) => { opened.push(href) } },
    location: { origin: "https://example.com" },
    registration: { scope: "https://example.com/app/_vitehub/web-push/", showNotification: (_: string, options: typeof shown[number]) => shown.push(options) },
  }
  runInNewContext(workerSource, { self, URL })
  await fc.assert(fc.asyncProperty(fc.record({ title: fc.option(fc.string(), { nil: undefined }), url: fc.option(url, { nil: undefined }), tag: fc.option(fc.string(), { nil: undefined }) }), async (message) => {
    shown.length = 0
    listeners.push!({ data: { json: () => JSON.parse(JSON.stringify(message)) }, waitUntil })
    expect(shown).toHaveLength(message.title ? 1 : 0)
    for (const { data, renotify, tag } of shown) {
      expect(renotify && !tag).toBe(false)
      const click = () => listeners.notificationclick!({ notification: { close() {}, data }, waitUntil })
      if (URL.canParse(message.url ?? "/", self.registration.scope)) click()
      else expect(click).toThrow("Invalid URL")
    }
    await Promise.all(tasks)
  }), { numRuns: 1000 })
  expect(opened.length).toBeGreaterThan(50)
  for (const href of opened) expect(new URL(href).origin).toBe("https://example.com")
})
