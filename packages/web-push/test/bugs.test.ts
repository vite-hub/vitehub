import { createClient } from "@libsql/client"
import { createSealing } from "@vite-hub/env/server"
import { drizzle } from "drizzle-orm/libsql"
import * as fc from "fast-check"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { webPushTables } from "../src/database.ts"
import { createWebPush } from "../src/index.ts"
import { contentKeys, fromBase64Url, generateVapidKeys, isPushSubscription, maxPayloadBytes, toBase64Url } from "../src/web-push.ts"
import { keys as browser, subscription } from "./browser.ts"

const { seal, unseal } = createSealing(async purpose => `${purpose}-secret`.padEnd(64, "0").replaceAll(/[^\da-f]/g, "0"))
const users = ["ada", "bob", "cy"]
const answers = [201, 201, 404, 410, 401, 403, 429, 500, 502]
const runs = { numRuns: 25 }

let replies: Record<string, number[]> = {}
const requests: { url: string, init: RequestInit }[] = []
const idOf = (url: string) => url.split("/").at(-1)!

beforeEach(() => {
  replies = {}
  requests.length = 0
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, init })
    const status = replies[idOf(url)]?.shift() ?? 201
    return new Response(status >= 400 ? url : null, { status })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function start(open?: Record<string, string[]>, subscribe = subscription) {
  const client = createClient({ url: ":memory:" })
  const sql = async (statement: string) => (await client.execute(statement)).rows.map(row => ({ ...row }))
  for (const statement of webPushTables) await sql(statement)
  const webPush = createWebPush({ database: () => drizzle({ client }), seal, unseal, subject: () => "https://example.com", ...open ? { sessions: async user => open[user] ?? [] } : {} })
  const stored = async () => (await sql("select endpoint from vitehub_web_push_subscriptions")).map(row => idOf(String(row.endpoint))).sort()
  const age = () => sql("update vitehub_web_push_subscriptions set created_at = 0")
  return { webPush, sql, stored, age, subscribe }
}

const row = fc.record({
  user: fc.constantFrom(...users),
  session: fc.option(fc.constantFrom("s1", "s2", "s3"), { nil: undefined }),
  device: fc.option(fc.constantFrom("d1", "d2"), { nil: undefined }),
})
const rows = fc.array(row, { maxLength: 8 })
const target = fc.record({ user: fc.constantFrom(...users), device: fc.option(fc.constantFrom("d1", "d2"), { nil: undefined }) })
const named = (list: { user: string, session?: string, device?: string }[]) => list.map((owner, i) => ({ owner, id: `e${i}` }))

async function fill(webPush: Awaited<ReturnType<typeof start>>["webPush"], list: ReturnType<typeof named>) {
  for (const { owner, id } of list) await webPush.save(subscription(id), owner)
}

it("an ended session never receives a push and loses its subscription, while an app and a live session keep both", async () => {
  await fc.assert(fc.asyncProperty(rows, fc.dictionary(fc.constantFrom(...users), fc.subarray(["s1", "s2", "s3"])), async (list, open) => {
    requests.length = 0
    const { webPush, stored } = await start(open)
    const all = named(list)
    await fill(webPush, all)
    const ended = (r: typeof all[number]) => r.owner.session !== undefined && !(open[r.owner.user] ?? []).includes(r.owner.session)
    for (const user of users) await webPush.send({ to: { user }, title: "Hi" })
    expect(requests.map(({ url }) => idOf(url)).sort()).toEqual(all.filter(r => !ended(r)).map(r => r.id).sort())
    expect(await stored()).toEqual(all.filter(r => !ended(r)).map(r => r.id).sort())
  }), runs)
})

it("without a session lookup no subscription ends with a session", async () => {
  await fc.assert(fc.asyncProperty(rows, async (list) => {
    requests.length = 0
    const { webPush } = await start()
    const all = named(list)
    await fill(webPush, all)
    for (const user of users) await webPush.send({ to: { user }, title: "Hi" })
    expect(requests).toHaveLength(all.length)
  }), runs)
})

it("a send or a removal reaches the apps and browsers of its user and device, and nobody else", async () => {
  await fc.assert(fc.asyncProperty(rows, target, async (list, to) => {
    requests.length = 0
    const { webPush, stored } = await start()
    const all = named(list)
    await fill(webPush, all)
    const hit = all.filter(r => r.owner.user === to.user && (to.device === undefined || r.owner.device === to.device)).map(r => r.id).sort()
    const [, report] = await webPush.send({ to, title: "Hi" })
    expect(report).toEqual({ sent: hit.length, gone: 0, failed: 0 })
    expect(requests.map(({ url }) => idOf(url)).sort()).toEqual(hit)
    await webPush.remove(to)
    expect(await stored()).toEqual(all.map(r => r.id).filter(id => !hit.includes(id)).sort())
  }), runs)
})

it("a subscription answers for the user who saved it last and for the session it belongs to", async () => {
  await fc.assert(fc.asyncProperty(fc.array(row, { minLength: 1, maxLength: 4 }), fc.constantFrom(...users), fc.constantFrom("s1", "s2", "s3"), async (owners, user, session) => {
    const { webPush } = await start()
    for (const owner of owners) await webPush.save(subscription("shared"), owner)
    const last = owners.at(-1)!
    const expected = last.user === user && (last.session === undefined || last.session === session)
    expect(await webPush.has(subscription("shared").endpoint, user, session)).toEqual([undefined, expected])
    await webPush.removeEndpoint(subscription("shared").endpoint, users.find(other => other !== last.user)!)
    expect(await webPush.has(subscription("shared").endpoint, last.user, last.session ?? session)).toEqual([undefined, true])
  }), runs)
})

const attempt = fc.record({ young: fc.boolean(), first: fc.constantFrom(...answers), second: fc.constantFrom(...answers) })
const isGone = (status: number) => status === 404 || status === 410

it("only a 404 or 410 removes a subscription, a young one gets a second try, and no log shows its endpoint", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] })
  await fc.assert(fc.asyncProperty(fc.array(attempt, { minLength: 1, maxLength: 5 }), async (list) => {
    requests.length = 0
    vi.mocked(console.error).mockClear()
    const { webPush, stored, sql } = await start()
    const all = list.map((a, i) => ({ ...a, id: `secret${i}` }))
    for (const { id } of all) await webPush.save(subscription(id), { user: "ada" })
    for (const { id, young } of all) if (!young) await sql(`update vitehub_web_push_subscriptions set created_at = 0 where endpoint like '%/${id}'`)
    replies = Object.fromEntries(all.map(a => [a.id, [a.first, a.second]]))
    let report: unknown
    const sending = webPush.send({ to: { user: "ada" }, title: "Hi" }).then(([, value]) => report = value)
    while (!report) await vi.advanceTimersByTimeAsync(1000)
    await sending
    const outcome = all.map((a) => {
      const retried = a.young && isGone(a.first)
      return { ...a, tries: retried ? 2 : 1, final: retried ? a.second : a.first }
    })
    expect(report).toEqual({
      sent: outcome.filter(o => o.final < 300).length,
      gone: outcome.filter(o => isGone(o.final)).length,
      failed: outcome.filter(o => o.final >= 300 && !isGone(o.final)).length,
    })
    for (const o of outcome) expect(requests.filter(({ url }) => idOf(url) === o.id)).toHaveLength(o.tries)
    expect(await stored()).toEqual(outcome.filter(o => !isGone(o.final)).map(o => o.id).sort())
    expect(vi.mocked(console.error).mock.calls.flat().map(String).join(" ")).not.toContain("secret")
  }), runs)
})

const hostPart = fc.constantFrom("fcm.googleapis.com", "jmt17.google.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns2.notify.windows.com", "push.example.com", "127.0.0.1", "localhost", "evil.com", "a.b")
const endpoint = fc.record({
  scheme: fc.constantFrom("https", "http"),
  userinfo: fc.constantFrom("", "x@", "fcm.googleapis.com@"),
  prefix: fc.constantFrom("", "evil", "evil.", "x-"),
  host: hostPart,
  suffix: fc.constantFrom("", ".evil.com", ".push.apple.com", "evil"),
  port: fc.constantFrom("", ":443", ":8443"),
}).map(({ scheme, userinfo, prefix, host, suffix, port }) => `${scheme}://${userinfo}${prefix}${host}${suffix}${port}/p`)
const allowed = /^(?:fcm\.googleapis\.com|jmt17\.google\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)*push\.apple\.com|[\w-]+(?:\.[\w-]+)*\.notify\.windows\.com)$/

it("a server never calls a host that is not the push service of a browser, and never follows a redirect", async () => {
  await fc.assert(fc.asyncProperty(endpoint, async (url) => {
    requests.length = 0
    const { webPush } = await start()
    const [error] = await webPush.save({ endpoint: url, keys: browser }, { user: "ada" })
    await webPush.send({ to: { user: "ada" }, title: "Hi" })
    const parsed = URL.canParse(url) ? new URL(url) : undefined
    const fine = !!parsed && parsed.href === url && parsed.protocol === "https:" && !parsed.port && !parsed.username && allowed.test(parsed.hostname)
    expect(error === undefined).toBe(fine)
    expect(requests).toHaveLength(fine ? 1 : 0)
    for (const { init } of requests) expect(init.redirect).toBe("manual")
    expect(await isPushSubscription({ endpoint: url, ...browser })).toBe(fine)
  }), { numRuns: 120, examples: [["https://evilfcm.googleapis.com/p"], ["https://evilpush.apple.com/p"], ["https://fcm.googleapis.com.evil.com/p"]] })
})

async function subscriber() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  const auth = crypto.getRandomValues(new Uint8Array(16))
  const keys = { p256dh: toBase64Url(uaPublic), auth: toBase64Url(auth) }
  const decrypt = async (body: Uint8Array<ArrayBuffer>) => {
    const asPublic = body.slice(21, 21 + body[20]!)
    const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, [])
    const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, pair.privateKey, 256))
    const { cek, nonce } = await contentKeys({ ecdhSecret, authSecret: auth, uaPublic, asPublic, salt: body.slice(0, 16) })
    const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"])
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aes, body.slice(21 + body[20]!)))
    expect(plain.at(-1)).toBe(2)
    return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)))
  }
  return { keys, decrypt }
}

const text = fc.string({ unit: "binary", minLength: 1, maxLength: 30 })
const message = fc.record({
  title: text,
  body: fc.option(text, { nil: undefined }),
  url: fc.option(text, { nil: undefined }),
  tag: fc.option(text, { nil: undefined }),
  data: fc.option(fc.dictionary(fc.constantFrom("a", "b", "kind"), fc.oneof(text, fc.integer(), fc.boolean())), { nil: undefined }),
  ttl: fc.constantFrom("30s", "10m", "1d"),
}, { requiredKeys: ["title", "ttl"] })

it("the device decrypts exactly the message that was sent, without the target or the ttl", async () => {
  const { keys, decrypt } = await subscriber()
  await fc.assert(fc.asyncProperty(message, async (sent) => {
    requests.length = 0
    const { webPush } = await start()
    await webPush.save({ endpoint: subscription("phone").endpoint, keys }, { user: "ada" })
    await webPush.send({ to: { user: "ada" }, ...sent } as never)
    const { ttl, data, ...notification } = sent
    expect(await decrypt(requests[0]!.init.body as Uint8Array<ArrayBuffer>)).toEqual(JSON.parse(JSON.stringify({ ...data, ...notification })))
    expect((requests[0]!.init.headers as Record<string, string>).ttl).toBe(String({ "30s": 30, "10m": 600, "1d": 86400 }[ttl]))
  }), runs)
})

it("a message is taken when its bytes fit in one push, never by its characters, and fills the body to its size", async () => {
  const limit = maxPayloadBytes - "{\"title\":\"\"}".length
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: Math.floor((limit - 2) / 3) }), fc.integer({ min: -2, max: 2 }), async (euros, delta) => {
    requests.length = 0
    const { webPush } = await start()
    await webPush.save(subscription("phone"), { user: "ada" })
    const title = "€".repeat(euros) + "a".repeat(limit + delta - 3 * euros)
    const [error] = await webPush.send({ to: { user: "ada" }, title })
    expect(error === undefined).toBe(delta <= 0)
    expect(requests).toHaveLength(error ? 0 : 1)
    if (!error) expect((requests[0]!.init.body as Uint8Array).length).toBe(4096 + delta)
  }), runs)
})

async function verified(authorization: string, publicKey: string, endpointUrl: string) {
  const [, token, k] = /^vapid t=(\S+), k=(\S+)$/.exec(authorization)!
  const [head, claims, signature] = token!.split(".")
  const key = await crypto.subtle.importKey("raw", fromBase64Url(k!), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromBase64Url(signature!), new TextEncoder().encode(`${head}.${claims}`))
  const parsed = JSON.parse(atob(claims!.replaceAll("-", "+").replaceAll("_", "/")))
  return valid && k === publicKey && parsed.aud === new URL(endpointUrl).origin && parsed.sub === "https://example.com"
}

it("concurrent first calls share one VAPID key pair, and a private key is never stored in plain text", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), fc.boolean(), async (calls, migrated) => {
    requests.length = 0
    const { webPush, sql } = await start()
    await webPush.save(subscription("phone"), { user: "ada" })
    const plain = migrated ? await generateVapidKeys() : undefined
    if (plain) await sql(`insert into vitehub_web_push_keys (id, public_key, private_key) values ('vapid', '${plain.publicKey}', '${plain.privateKey}')`)
    const results = await Promise.all(calls.map(send => send ? webPush.send({ to: { user: "ada" }, title: "Hi" }) : webPush.publicKey()))
    expect(results.filter(([error]) => error)).toEqual([])
    const stored = await sql("select public_key, private_key from vitehub_web_push_keys")
    expect(stored).toHaveLength(1)
    const [public_key, private_key] = [String(stored[0]!.public_key), String(stored[0]!.private_key)]
    if (!plain || calls.some(Boolean)) {
      expect(private_key).not.toBe(plain?.privateKey)
      expect(private_key.length).toBeGreaterThan(60)
    }
    if (plain) expect(public_key).toBe(plain.publicKey)
    for (const { url, init } of requests) expect(await verified((init.headers as Record<string, string>).authorization!, public_key, url)).toBe(true)
    expect(new Set(results.filter((_, i) => !calls[i]).map(([, key]) => key))).toEqual(calls.every(Boolean) ? new Set() : new Set([public_key]))
  }), runs)
})
