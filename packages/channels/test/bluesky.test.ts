import { AtpAgent, BlobRef, RichText } from "@atproto/api"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { bluesky as blueskyProvider } from "../../connections/src/bluesky.ts"
import { defineConnection } from "../../connections/src/definition.ts"
import { createDatabaseConnectionStore } from "../../connections/src/store.ts"
import { getConnectionsRuntime, setConnectionsRuntimeConfig } from "../../connections/src/runtime/state.ts"
import { bluesky } from "../src/adapters.ts"
import { detectFacets } from "../src/bluesky-facets.ts"
import { createChannel, defineChannel } from "../src/index.ts"

import { CREATED_AT, DID, HANDLE, OWNER, PASSWORD, STRANGER, fakePds, postCid } from "./conformance/fake-pds.ts"

import type { ChannelHandler, ChannelStore } from "../src/index.ts"

let pds: ReturnType<typeof fakePds>

function useConnections(): void {
  const store = createDatabaseConnectionStore({ activityRetention: false, db: drizzle({ client: createClient({ url: ":memory:" }) }), encryptionKeys: [new Uint8Array(32).fill(3)] })
  setConnectionsRuntimeConfig({ definitions: { bluesky: defineConnection({ provider: blueskyProvider({ handle: HANDLE, service: pds.origin }) }) }, store, fetch: pds.fetch })
}

beforeEach(async () => {
  pds = fakePds()
  useConnections()
  await getConnectionsRuntime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
  pds.hits.length = 0
})

afterEach(() => {
  setConnectionsRuntimeConfig(undefined)
  vi.restoreAllMocks()
})

function created(): Array<{ collection: string, record: unknown, repo: string }> {
  return pds.hits.filter(hit => hit.path === "com.atproto.repo.createRecord").map(hit => JSON.parse(hit.body.toString()))
}

function channel(options: { maxReplay?: "30m", replyTo?: { dids: string[] } } = {}, on: Record<string, ChannelHandler> = {}, store?: ChannelStore) {
  return createChannel("bluesky", defineChannel({ adapter: bluesky({ connection: "bluesky", ...options }), on }), store ? { store } : undefined)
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

  it("reads links from the post text that have no link facet, once each", async () => {
    const { jetstream } = mentionFixtures()
    const text = "@alice.test look at https://vitehub.dev, then (https://example.com/a?b=1). Also https://vitehub.dev"
    const record = { ...mentionRecord, text, facets: mentionRecord.facets.slice(0, 1) }
    const seen: Array<{ data: { links: string[] } }> = []
    await channel({}, { mention: event => void seen.push(event as never) }).receive({ ...jetstream, commit: { ...jetstream.commit, record } })

    expect(seen[0]?.data.links).toEqual(["https://vitehub.dev", "https://example.com/a?b=1"])
  })

  it("keeps the facet URI of a shortened link and adds plain links after it", async () => {
    const { notification } = mentionFixtures()
    const text = "@alice.test vitehub.dev/report... and https://example.com"
    const record = { ...mentionRecord, text, facets: [mentionRecord.facets[0], { index: { byteStart: 12, byteEnd: 33 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://vitehub.dev/report?a=1" }] }] }
    const seen: Array<{ data: { links: string[] } }> = []
    await channel({}, { mention: event => void seen.push(event as never) }).receive({ ...notification, record } as never)

    expect(seen[0]?.data.links).toEqual(["https://vitehub.dev/report?a=1", "https://example.com"])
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

  it("skips firehose posts without a mention facet before it reads the Connection", async () => {
    const { jetstream } = mentionFixtures()
    const inspect = vi.spyOn(getConnectionsRuntime(), "inspect")
    const mentions = channel({}, { mention: () => {} })
    const record = { ...mentionRecord, facets: mentionRecord.facets.slice(1) }
    const plain = [
      { ...jetstream, commit: { ...jetstream.commit, record } },
      { ...jetstream, commit: { ...jetstream.commit, record: { ...mentionRecord, facets: undefined } } },
    ]
    for (const raw of plain) expect(await mentions.receive(raw as never)).toEqual([undefined, { channel: "bluesky", status: "ignored" }])
    expect(inspect).not.toHaveBeenCalled()
  })

  it("ignores firehose mentions while the Connection has no account, and warns once with the fix", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      useConnections()
      const mentions = channel({}, { mention: () => {} })
      for (let index = 0; index < 3; index++) {
        expect(await mentions.receive(mentionFixtures().jetstream)).toEqual([undefined, { channel: "bluesky", status: "ignored" }])
      }
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain("vitehub connections set-key bluesky")

      await getConnectionsRuntime().setKey({ actor: "user:admin", key: PASSWORD, name: "bluesky" })
      vi.advanceTimersByTime(60_000)
      expect((await mentions.receive(mentionFixtures().jetstream))[1]).toMatchObject({ name: "mention", status: "handled" })
      expect(warn).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe("pull()", () => {
  const item = (rkey: string, indexedAt: string, reason = "mention") => ({ ...mentionFixtures().notification, uri: `at://${OWNER}/app.bsky.feed.post/${rkey}`, reason, indexedAt })
  const listed = () => pds.hits.filter(hit => hit.path === "app.bsky.notification.listNotifications")

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-06T10:10:00.000Z") })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("starts at now on the first pull and keeps the cursor for the next one", async () => {
    pds.state.notifications = [item("3kold", "2026-12-06T09:30:00.000Z"), item("3kolder", "2026-12-05T10:00:00.000Z")]
    const seen: string[] = []
    const mentions = channel({}, { mention: event => void seen.push(event.id.split("/").at(-1) ?? "") })

    const [error, first] = await mentions.pull()
    expect(error).toBeUndefined()
    expect(first).toEqual({ channel: "bluesky", cursor: expect.any(String), results: [] })
    expect(listed()).toHaveLength(0)

    vi.setSystemTime(new Date("2026-12-06T10:12:00.000Z"))
    pds.state.notifications.unshift(item("3knew", "2026-12-06T10:11:00.000Z"))
    const [secondError, second] = await mentions.pull()
    expect(secondError).toBeUndefined()
    expect(seen).toEqual(["3knew"])
    expect(second?.cursor).not.toBe(first?.cursor)

    const [, third] = await mentions.pull()
    expect(third?.results.map(result => result.status)).toEqual(["duplicate"])
  })

  it("keeps the startup floor across restarts without missing late mentions after startup", async () => {
    const values = new Map<string, string>()
    const store: ChannelStore = {
      withIdempotency: async (_key, fn) => [undefined, await fn()],
      cursors: { get: async key => values.get(key), set: async (key, value) => void values.set(key, value) },
    }
    const seen: string[] = []
    const restart = () => channel({}, { mention: event => void seen.push(event.id.split("/").at(-1) ?? "") }, store)
    pds.state.notifications = [item("3kbefore", "2026-12-06T10:09:00.000Z")]
    expect((await restart().pull())[0]).toBeUndefined()
    expect(listed()).toHaveLength(0)

    vi.setSystemTime(new Date("2026-12-06T10:12:00.000Z"))
    pds.state.notifications.unshift(item("3knew", "2026-12-06T10:11:00.000Z"))
    expect((await restart().pull())[0]).toBeUndefined()
    expect(seen).toEqual(["3knew"])

    vi.setSystemTime(new Date("2026-12-06T10:13:00.000Z"))
    pds.state.notifications.splice(1, 0, item("3klate", "2026-12-06T10:10:30.000Z"))
    seen.length = 0
    expect((await restart().pull())[0]).toBeUndefined()
    expect(seen).toEqual(["3klate", "3knew"])
  })

  it("reads at most maxReplay back after a long stop", async () => {
    pds.state.notifications = [item("3kwin", "2026-12-06T09:40:00.000Z"), item("3kfar", "2026-12-06T08:50:00.000Z")]
    const seen: string[] = []
    const mentions = channel({ maxReplay: "30m" }, { mention: event => void seen.push(event.id.split("/").at(-1) ?? "") })

    const [error] = await mentions.pull({ cursor: "2026-12-06T08:00:00.000Z" })
    expect(error).toBeUndefined()
    expect(seen).toEqual(["3kwin"])
  })

  it("reads late and equal-time mentions oldest first and deduplicates what it saw", async () => {
    pds.state.notifications = [item("3kc", "2026-12-06T10:03:00.000Z"), item("3kl", "2026-12-06T10:02:30.000Z", "like"), item("3kb", "2026-12-06T10:02:00.000Z"), item("3ka", "2026-12-06T10:01:00.000Z")]
    const seen: string[] = []
    const mentions = channel({}, { mention: event => void seen.push(event.id) })

    const [error, first] = await mentions.pull({ cursor: "2026-12-06T10:00:30.000Z" })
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

  it("continues a long backlog and delivers a late mention above the saved page boundary", async () => {
    pds.state.notificationTimeCursor = true
    const times = ["09:00", "08:30", "08:00", "07:00", "06:00", "05:00", "04:00", "03:00", "02:00", "01:00", "00:30", "00:00"]
    pds.state.notifications = times.map((time, index) => item(`3k${index}`, `2026-12-06T10:${time}.000Z`))
    const values = new Map([["bluesky", "2026-12-06T10:02:00.000Z"]])
    const handled = new Map<string, unknown>()
    const store: ChannelStore = {
      withIdempotency: async <T>(key: string, fn: () => Promise<T>) => {
        if (handled.has(key)) return [undefined, handled.get(key) as T]
        const result = await fn()
        handled.set(key, result)
        return [undefined, result]
      },
      cursors: { get: async () => values.get("bluesky"), set: async (_key, value) => void values.set("bluesky", value) },
    }
    const seen: string[] = []
    const pull = () => channel({}, { mention: event => void seen.push(event.id.split("/").at(-1) ?? "") }, store).pull({ limit: 1 })

    const [error, first] = await pull()
    expect(error).toBeUndefined()
    expect(listed()).toHaveLength(10)
    expect(seen).toEqual(["3k9", "3k8", "3k7", "3k6", "3k5", "3k4", "3k3", "3k2", "3k1", "3k0"])
    expect(values.get("bluesky")).toBe(first?.cursor)

    pds.state.notifications.splice(9, 0, item("3klate", "2026-12-06T10:01:30.000Z"))
    seen.length = 0
    const [secondError] = await pull()
    expect(secondError).toBeUndefined()
    expect(listed()).toHaveLength(12)
    expect(listed()[10]?.query.get("cursor")).toBe("2026-12-06T10:01:00.000Z")
    expect(seen).toEqual(["3k11", "3k10"])

    const [thirdError] = await pull()
    expect(thirdError).toBeUndefined()
    expect(seen).toEqual(["3k11", "3k10", "3klate"])
    expect(listed()[12]?.query.has("cursor")).toBe(false)
    expect(listed()).toHaveLength(22)
    expect(values.get("bluesky")).not.toBe("2026-12-06T10:09:00.000Z")

    const [fourthError] = await pull()
    expect(fourthError).toBeUndefined()
    expect(listed()).toHaveLength(25)
    expect(listed()[22]?.query.get("cursor")).toBe("2026-12-06T10:01:30.000Z")
    expect(seen).toEqual(["3k11", "3k10", "3klate"])
    expect(values.get("bluesky")).toBe("2026-12-06T10:09:00.000Z")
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
    const [error] = await channel().pull({ cursor: "2026-12-06T10:05:00.000Z" })
    expect(error).toMatchObject({ code: "CHANNEL_PULL_FAILED" })
  })

  it("returns CHANNEL_OPERATION_UNSUPPORTED for an adapter without pull()", async () => {
    const [error] = await createChannel("plain", defineChannel({ adapter: { kind: "plain" } })).pull()
    expect(error).toMatchObject({ code: "CHANNEL_OPERATION_UNSUPPORTED", data: { operation: "pull" } })
  })
})

describe("detectFacets()", () => {
  it("resolves repeated mentions of the same handle once per post", async () => {
    const resolveHandle = vi.fn(async (handle: string) => (handle.toLowerCase() === "bob.test" ? "did:plc:bob" : undefined))
    const text = "@bob.test @bob.test @Bob.Test @bob.test (@bob.test) @bob.test"
    const facets = await detectFacets(text, resolveHandle)
    expect(resolveHandle).toHaveBeenCalledTimes(1)
    expect(facets).toHaveLength(6)
    expect(facets?.every(facet => facet.features[0]?.$type === "app.bsky.richtext.facet#mention" && facet.features[0].did === "did:plc:bob")).toBe(true)
  })
})
