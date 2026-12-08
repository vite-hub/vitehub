import { createHash } from "node:crypto"

import { AtpAgent, BlobRef, RichText } from "@atproto/api"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { bluesky as blueskyProvider } from "../../connections/src/bluesky.ts"
import { defineConnection } from "../../connections/src/definition.ts"
import { createDatabaseConnectionStore } from "../../connections/src/store.ts"
import { getConnectionsRuntime, setConnectionsRuntime } from "../../connections/src/runtime/state.ts"
import { bluesky } from "../src/adapters.ts"
import { createChannel, defineChannel } from "../src/index.ts"

import type { ChannelHandler } from "../src/index.ts"

const PASSWORD = "abcd-efgh-ijkl-mnop"
const DID = "did:plc:fakeaccount1"
const OWNER = "did:plc:owner"
const STRANGER = "did:plc:stranger"
const HANDLE = "alice.test"
const CREATED_AT = "2026-12-06T10:00:00.000Z"

interface Hit { body: Buffer, contentType?: string, method: string, path: string, query: URLSearchParams }

const postCid = "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a"
const blobCids = ["bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy", "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy", "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"]

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

function fakePds() {
  const hits: Hit[] = []
  const blobs = new Map<string, string>()
  const state = { notifications: [] as Array<Record<string, unknown>>, posts: 0, tokens: new Set<string>(), offline: false }
  const origin = "https://pds.test"
  const json = (status: number, body: unknown) => Response.json(body, { status })
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (state.offline) throw new TypeError("PDS offline")
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.origin !== origin) throw new Error(`Unexpected PDS origin: ${url.origin}`)
    const contentType = request.headers.get("content-type") ?? undefined
    const hit: Hit = { body: Buffer.from(await request.arrayBuffer()), method: request.method, path: url.pathname.replace("/xrpc/", ""), query: url.searchParams, contentType }
    hits.push(hit)
    if (hit.path === "com.atproto.server.createSession") {
      const body: { password?: string } = JSON.parse(hit.body.toString())
      if (body.password !== PASSWORD) return json(401, { error: "AuthenticationRequired" })
      const exp = Math.floor(Date.now() / 1000) + 7200
      const accessJwt = `${encode({ alg: "HS256" })}.${encode({ exp, scope: "access", sub: DID })}.sig`
      state.tokens.add(accessJwt)
      return json(200, { accessJwt, refreshJwt: `${encode({ alg: "HS256" })}.${encode({ exp: exp + 86_400, scope: "refresh", sub: DID })}.sig`, did: DID, handle: HANDLE, active: true })
    }
    if (!state.tokens.has(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "")) return json(400, { error: "ExpiredToken" })
    if (hit.path === "com.atproto.identity.resolveHandle") {
      return hit.query.get("handle") === "bob.test" ? json(200, { did: "did:plc:bob" }) : json(400, { error: "InvalidRequest" })
    }
    if (hit.path === "com.atproto.repo.uploadBlob") {
      const digest = createHash("sha256").update(hit.body).digest("hex")
      if (!blobs.has(digest)) blobs.set(digest, blobCids[blobs.size % blobCids.length]!)
      const cid = blobs.get(digest)
      return json(200, { blob: { $type: "blob", ref: { $link: cid }, mimeType: hit.contentType, size: hit.body.length } })
    }
    if (hit.path === "com.atproto.repo.createRecord") {
      state.posts += 1
      return json(200, { uri: `at://${DID}/app.bsky.feed.post/${state.posts}`, cid: postCid })
    }
    if (hit.path === "app.bsky.notification.listNotifications") {
      const reasons = hit.query.getAll("reasons")
      const items = state.notifications.filter(item => !reasons.length || reasons.includes(String(item.reason)))
      const offset = Number(hit.query.get("cursor") ?? 0)
      const limit = Number(hit.query.get("limit") ?? 50)
      const page = items.slice(offset, offset + limit)
      return json(200, { notifications: page, ...(offset + limit < items.length ? { cursor: String(offset + limit) } : {}) })
    }
    return json(404, { error: "MethodNotImplemented" })
  }
  return { fetch, hits, origin, state }
}

let pds: ReturnType<typeof fakePds>

beforeEach(async () => {
  pds = fakePds()
  const store = createDatabaseConnectionStore({ activityRetention: false, db: drizzle({ client: createClient({ url: ":memory:" }) }), encryptionKeys: [new Uint8Array(32).fill(3)] })
  setConnectionsRuntime({ definitions: { bluesky: defineConnection({ provider: blueskyProvider({ handle: HANDLE, service: pds.origin }) }) }, store, fetch: pds.fetch })
  await getConnectionsRuntime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
  pds.hits.length = 0
})

afterEach(() => {
  setConnectionsRuntime(undefined)
})

function created(): Array<{ collection: string, record: unknown, repo: string }> {
  return pds.hits.filter(hit => hit.path === "com.atproto.repo.createRecord").map(hit => JSON.parse(hit.body.toString()))
}

function channel(options: { replyTo?: { dids: string[] } } = {}, on: Record<string, ChannelHandler> = {}) {
  return createChannel("bluesky", defineChannel({ adapter: bluesky({ connection: "bluesky", ...options }), on }))
}

const png = (size: number, fill = 7) => new Blob([new Uint8Array(size).fill(fill)], { type: "image/png" })

async function atprotoAgent(): Promise<AtpAgent> {
  const agent = new AtpAgent({ service: pds.origin, fetch: pds.fetch })
  await agent.login({ identifier: HANDLE, password: PASSWORD })
  return agent
}

async function richText(agent: AtpAgent, text: string) {
  const rt = new RichText({ text })
  await rt.detectFacets(agent)
  return rt
}

const parent = { uri: `at://${OWNER}/app.bsky.feed.post/3kparent`, cid: postCid }
const root = { uri: `at://${OWNER}/app.bsky.feed.post/3kroot`, cid: postCid }

describe("send()", () => {
  it("builds the record that @atproto/api builds for a link card with a thumb, a link, and a mention", async () => {
    const text = "Scan result for https://vitehub.dev, thanks @bob.test! Report: https://vitehub.dev/report?a=1, done (https://vitehub.dev)."
    const agent = await atprotoAgent()
    const rt = await richText(agent, text)
    const thumb = await agent.uploadBlob(new Uint8Array(2048).fill(7), { encoding: "image/png" })
    await agent.post({ text: rt.text, facets: rt.facets, embed: { $type: "app.bsky.embed.external", external: { uri: "https://vitehub.dev", title: "ViteHub", description: "Server primitives", thumb: thumb.data.blob } }, createdAt: CREATED_AT })
    const [expected] = created()
    pds.hits.length = 0

    const [error, receipt] = await channel().send({ text, card: { uri: "https://vitehub.dev", title: "ViteHub", description: "Server primitives", thumb: png(2048) }, createdAt: CREATED_AT })

    expect(error).toBeUndefined()
    expect(receipt).toMatchObject({ id: `at://${DID}/app.bsky.feed.post/2` })
    const [actual] = created()
    expect(actual).toEqual(expected)
    expect(JSON.stringify(actual!.record)).toContain("did:plc:bob")
  })

  it("builds the record that @atproto/api builds for images with alt text", async () => {
    const agent = await atprotoAgent()
    const first = await agent.uploadBlob(new Uint8Array(100).fill(1), { encoding: "image/png" })
    const second = await agent.uploadBlob(new Uint8Array(200).fill(2), { encoding: "image/png" })
    await agent.post({ text: "Two screenshots", embed: { $type: "app.bsky.embed.images", images: [{ alt: "The report", image: first.data.blob }, { alt: "The score", image: second.data.blob, aspectRatio: { width: 4, height: 3 } }] }, createdAt: CREATED_AT })
    const [expected] = created()
    pds.hits.length = 0

    const [error] = await channel().send({ text: "Two screenshots", images: [{ alt: "The report", data: png(100, 1) }, { alt: "The score", data: png(200, 2), aspectRatio: { width: 4, height: 3 } }], createdAt: CREATED_AT })

    expect(error).toBeUndefined()
    expect(created()[0]).toEqual(expected)
  })

  it("builds the record that @atproto/api builds for self labels and reply refs", async () => {
    const agent = await atprotoAgent()
    await agent.post({ text: "Answer", labels: { $type: "com.atproto.label.defs#selfLabels", values: [{ val: "porn" }, { val: "graphic-media" }] }, reply: { root, parent }, langs: ["en"], createdAt: CREATED_AT })
    const [expected] = created()
    pds.hits.length = 0

    const [error] = await channel().send({ text: "Answer", labels: ["porn", "graphic-media"], reply: { root, parent }, langs: ["en"], createdAt: CREATED_AT })

    expect(error).toBeUndefined()
    expect(created()[0]).toEqual(expected)
  })

  it("posts plain text", async () => {
    const [error] = await channel().send("Hello")
    expect(error).toBeUndefined()
    expect(created()[0]).toMatchObject({ collection: "app.bsky.feed.post", repo: DID, record: { $type: "app.bsky.feed.post", text: "Hello" } })
  })

  it("replies only to DIDs in the allow-list, before any network call", async () => {
    const replies = channel({ replyTo: { dids: [OWNER] } })
    pds.hits.length = 0

    const [refused] = await replies.send({ text: "Hi", reply: { root, parent: { uri: `at://${STRANGER}/app.bsky.feed.post/3kx`, cid: postCid } }, images: [{ alt: "x", data: png(10) }] })

    expect(refused).toMatchObject({ code: "CHANNEL_SEND_FAILED", cause: { code: "BLUESKY_REPLY_NOT_ALLOWED" } })
    expect(refused?.cause).toHaveProperty("message", expect.stringContaining(STRANGER))
    expect(pds.hits).toEqual([])

    const [allowed] = await replies.send({ text: "Hi", reply: { root, parent } })
    expect(allowed).toBeUndefined()
    expect(created()).toHaveLength(1)
  })

  it("reads the allow-list from a function, and an empty list refuses every reply", async () => {
    const [refused] = await channel({ replyTo: { dids: () => [] } } as never).send({ text: "Hi", reply: { root, parent } })
    expect(refused).toMatchObject({ cause: { code: "BLUESKY_REPLY_NOT_ALLOWED" } })
  })

  it("refuses a post that Bluesky would reject, without a network call", async () => {
    pds.hits.length = 0
    const bluesky = channel()
    const cases = [
      { text: "x".repeat(301) },
      { text: "ok", card: { uri: "https://vitehub.dev", title: "t", thumb: png(1_000_001) } },
      { text: "ok", images: [{ alt: "a", data: png(1_000_001) }] },
      { text: "ok", images: Array.from({ length: 5 }, () => ({ alt: "a", data: png(1) })) },
      { text: "ok", images: [{ alt: "a", data: png(1) }], card: { uri: "https://vitehub.dev", title: "t" } },
      { text: "ok", labels: ["spicy" as never] },
    ]
    for (const message of cases) {
      const [error] = await bluesky.send(message)
      expect(error, JSON.stringify(message).slice(0, 60)).toMatchObject({ code: "CHANNEL_SEND_FAILED", cause: { code: "BLUESKY_POST_INVALID" } })
    }
    expect(pds.hits).toEqual([])
  })

  it("counts graphemes, not code units", async () => {
    const flag = "🇺🇸"
    expect((await channel().send(flag.repeat(300)))[0]).toBeUndefined()
    expect((await channel().send(flag.repeat(301)))[0]).toMatchObject({ cause: { code: "BLUESKY_POST_INVALID" } })
  })

  it("rejects text above 3,000 UTF-8 bytes before uploading media", async () => {
    const family = "👨‍👩‍👧"
    const [error] = await channel().send({ text: family.repeat(300), images: [{ data: png(16), alt: "Preview" }] })
    expect(error).toMatchObject({ code: "CHANNEL_SEND_FAILED", cause: { code: "BLUESKY_POST_INVALID" } })
    expect(pds.hits).toEqual([])
  })
})

const mentionRecord = {
  $type: "app.bsky.feed.post",
  text: "@alice.test look at https://vitehub.dev",
  createdAt: CREATED_AT,
  facets: [
    { index: { byteStart: 0, byteEnd: 11 }, features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }] },
    { index: { byteStart: 20, byteEnd: 39 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://vitehub.dev" }] },
  ],
}
let posts = 0

function mentionFixtures() {
  const rkey = `3kmention${++posts}`
  const uri = `at://${OWNER}/app.bsky.feed.post/${rkey}`
  const jetstream = { did: OWNER, time_us: 1, kind: "commit" as const, commit: { rev: "r", operation: "create", collection: "app.bsky.feed.post", rkey, cid: postCid, record: mentionRecord } }
  const notification = { uri, cid: postCid, author: { did: OWNER, handle: "owner.test" }, reason: "mention", record: mentionRecord, isRead: false, indexedAt: "2026-12-06T10:00:05.000Z" }
  return { jetstream, notification, uri }
}

describe("receive()", () => {
  it("turns a Jetstream post event into one mention event", async () => {
    const { jetstream, uri } = mentionFixtures()
    const seen: unknown[] = []
    const result = await channel({}, { mention: event => void seen.push(event) }).receive(jetstream as never)

    expect(result).toEqual([undefined, { channel: "bluesky", id: uri, name: "mention", status: "handled" }])
    expect(seen).toEqual([{
      name: "mention",
      id: uri,
      data: {
        uri: uri,
        cid: postCid,
        author: { did: OWNER },
        text: mentionRecord.text,
        links: ["https://vitehub.dev"],
        createdAt: CREATED_AT,
        reply: { root: { uri: uri, cid: postCid }, parent: { uri: uri, cid: postCid } },
      },
    }])
  })

  it("turns a listNotifications item into one mention event, and keeps the root of a thread", async () => {
    const { notification, uri } = mentionFixtures()
    const seen: Array<{ data: { reply: unknown } }> = []
    const inThread = { ...notification, record: { ...mentionRecord, reply: { root, parent } } }
    const result = await channel({}, { mention: event => void seen.push(event as never) }).receive(inThread as never)

    expect(result[1]).toMatchObject({ id: uri, status: "handled" })
    expect(seen[0]?.data.reply).toEqual({ root, parent: { uri: uri, cid: postCid } })
  })

  it("runs the handler once for the same post URI from either source", async () => {
    const { jetstream, notification, uri } = mentionFixtures()
    const seen: string[] = []
    const mentions = channel({}, { mention: event => void seen.push(event.id) })

    const results = [await mentions.receive(jetstream as never), await mentions.receive(notification as never), await mentions.receive(jetstream as never)]

    expect(results.map(([, result]) => result?.status)).toEqual(["handled", "duplicate", "duplicate"])
    expect(seen).toEqual([uri])
  })

  it("normalizes Firehose CIDs and deduplicates the same post from Jetstream", async () => {
    const { jetstream, uri } = mentionFixtures()
    const { collection, rkey, record } = jetstream.commit
    const cid = BlobRef.fromJsonRef({ cid: postCid, mimeType: "image/png" }).ref
    const firehose = { did: OWNER, event: "create", collection, rkey, record, cid, commit: cid }
    const seen: unknown[] = []
    const mentions = channel({}, { mention: event => void seen.push(event.data) })
    expect((await mentions.receive(firehose))[1]).toMatchObject({ id: uri, status: "handled" })
    expect((await mentions.receive(jetstream))[1]).toMatchObject({ id: uri, status: "duplicate" })
    expect(seen).toMatchObject([{ uri, cid: postCid, reply: { parent: { uri, cid: postCid } } }])
  })

  it("skips posts that do not mention the account, other collections, deletes, our own posts, and other notifications", async () => {
    const { jetstream, notification } = mentionFixtures()
    const mentions = channel({}, { mention: () => {} })
    const commit = (patch: object, record: object = mentionRecord) => ({ ...jetstream, commit: { ...jetstream.commit, record, ...patch } })
    const skipped = [
      commit({}, { ...mentionRecord, facets: [{ index: { byteStart: 0, byteEnd: 4 }, features: [{ $type: "app.bsky.richtext.facet#mention", did: STRANGER }] }] }),
      commit({ collection: "app.bsky.feed.like" }),
      commit({ operation: "delete" }),
      { ...jetstream, did: DID },
      { ...notification, reason: "like" },
    ]
    for (const raw of skipped) expect(await mentions.receive(raw as never)).toEqual([undefined, { channel: "bluesky", status: "ignored" }])
  })
})

describe("pull()", () => {
  const item = (rkey: string, indexedAt: string, reason = "mention") => ({ ...mentionFixtures().notification, uri: `at://${OWNER}/app.bsky.feed.post/${rkey}`, reason, indexedAt })

  it("reads late and equal-time mentions oldest first and deduplicates what it saw", async () => {
    pds.state.notifications = [item("3kc", "2026-12-06T10:03:00.000Z"), item("3kl", "2026-12-06T10:02:30.000Z", "like"), item("3kb", "2026-12-06T10:02:00.000Z"), item("3ka", "2026-12-06T10:01:00.000Z")]
    const seen: string[] = []
    const mentions = channel({}, { mention: event => void seen.push(event.id) })

    const [error, first] = await mentions.pull()
    expect(error).toBeUndefined()
    expect(first?.results.map(result => result.status)).toEqual(["handled", "handled", "handled"])
    expect(first?.cursor).toBe("2026-12-06T10:03:00.000Z")
    expect(seen.map(id => id.split("/").at(-1))).toEqual(["3ka", "3kb", "3kc"])

    pds.state.notifications.splice(1, 0, item("3kequal", "2026-12-06T10:03:00.000Z"), item("3klate", "2026-12-06T10:02:45.000Z"))
    const [, second] = await mentions.pull({ cursor: first?.cursor })
    expect(second?.results.map(result => result.status)).toEqual(["duplicate", "duplicate", "handled", "handled", "duplicate"])
    expect(second?.cursor).toBe(first?.cursor)
    expect(seen.map(id => id.split("/").at(-1))).toEqual(["3ka", "3kb", "3kc", "3klate", "3kequal"])
  })

  it("does not advance the cursor past an incomplete scan", async () => {
    pds.state.notifications = Array.from({ length: 11 }, (_, index) => item(`3k${index}`, "2026-12-06T10:03:00.000Z"))
    const seen: string[] = []
    const mentions = channel({}, { mention: event => void seen.push(event.id) })
    const cursor = "2026-12-06T10:00:30.000Z"

    const [error, incomplete] = await mentions.pull({ cursor, limit: 1 })
    expect(error).toMatchObject({ code: "CHANNEL_PULL_FAILED", cause: { code: "BLUESKY_PULL_INCOMPLETE" } })
    expect(incomplete).toBeUndefined()
    expect(seen).toEqual([])
    expect(pds.hits.filter(hit => hit.path === "app.bsky.notification.listNotifications")).toHaveLength(10)

    const [retryError, complete] = await mentions.pull({ cursor, limit: 2 })
    expect(retryError).toBeUndefined()
    expect(complete?.cursor).toBe("2026-12-06T10:03:00.000Z")
    expect(seen).toHaveLength(11)
  })

  it("includes the overlap boundary and stops at older notifications across pages", async () => {
    pds.state.notifications = [8, 3, 3, 2, 1].map((minute, index) => item(`3k${index}`, `2026-12-06T10:0${minute}:00.000Z`))
    const [, result] = await channel({}, { mention: () => {} }).pull({ cursor: "2026-12-06T10:08:00.000Z", limit: 1 })
    expect(result?.results.map(event => event.id?.split("/").at(-1))).toEqual(["3k2", "3k1", "3k0"])
    expect(pds.hits.filter(hit => hit.path === "app.bsky.notification.listNotifications")).toHaveLength(4)
  })

  it("rejects an invalid cursor before calling the PDS", async () => {
    const [error, result] = await channel().pull({ cursor: "not a timestamp" })
    expect(error).toMatchObject({ code: "CHANNEL_PULL_FAILED", cause: { code: "BLUESKY_PULL_CURSOR_INVALID" } })
    expect(result).toBeUndefined()
    expect(pds.hits).toHaveLength(0)
  })

  it("returns CHANNEL_PULL_FAILED when the PDS fails", async () => {
    pds.state.offline = true
    const [error] = await channel().pull()
    expect(error).toMatchObject({ code: "CHANNEL_PULL_FAILED" })
  })

  it("returns CHANNEL_OPERATION_UNSUPPORTED for an adapter without pull()", async () => {
    const [error] = await createChannel("plain", defineChannel({ adapter: { kind: "plain" } })).pull()
    expect(error).toMatchObject({ code: "CHANNEL_OPERATION_UNSUPPORTED", data: { operation: "pull" } })
  })
})
