import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

import { runIdempotent } from "../../database/src/runtime/idempotency.ts"
import { createChannel, defineChannel } from "../src/index.ts"
import { runChannelEvent, setChannelRuntimeRegistry, useChannel } from "../src/server.ts"

import type { IdempotencyDatabase } from "../../database/src/runtime/idempotency.ts"
import type { ChannelEventJob, ChannelHandler, ChannelStore } from "../src/index.ts"

interface Post { uri: string, text: string }

function newPost(): Post {
  return { uri: `at://did:plc:alice/app.bsky.feed.post/${crypto.randomUUID()}`, text: "@bot look at https://vitehub.dev" }
}

function firehose(mention: ChannelHandler<Post>) {
  return defineChannel({
    adapter: { kind: "firehose", receive: (raw: Post) => ({ name: "mention", id: raw.uri, data: raw }) },
    on: { mention },
  })
}

afterEach(() => {
  setChannelRuntimeRegistry(undefined)
})

describe("receive()", () => {
  it("runs the handler once for the same event twice", async () => {
    const mention = vi.fn<ChannelHandler>()
    const channel = createChannel("bluesky", firehose(mention))
    const post = newPost()

    const first = await channel.receive(post)
    const second = await channel.receive(post)

    expect(first).toEqual([undefined, { channel: "bluesky", id: post.uri, name: "mention", status: "handled" }])
    expect(second).toEqual([undefined, { channel: "bluesky", id: post.uri, name: "mention", status: "duplicate" }])
    expect(mention).toHaveBeenCalledTimes(1)
    expect(mention).toHaveBeenCalledWith({ name: "mention", id: post.uri, data: post }, { channel: "bluesky" })
  })

  it("takes { name, id, data } when the adapter has no receive()", async () => {
    const paid = vi.fn<ChannelHandler>()
    const channel = createChannel("billing", defineChannel({ adapter: { kind: "billing" }, on: { paid } }))

    const [error, receipt] = await channel.receive({ name: "paid", id: "invoice-42", data: { total: 42 } })

    expect(error).toBeUndefined()
    expect(receipt?.status).toBe("handled")
    expect(paid).toHaveBeenCalledWith({ name: "paid", id: "invoice-42", data: { total: 42 } }, { channel: "billing" })
  })

  it("ignores an event without a handler, and an event that the adapter skips", async () => {
    const channel = createChannel("bluesky", defineChannel({
      adapter: { kind: "firehose", receive: (raw: Post) => raw.text.includes("@bot") ? { name: "like", id: raw.uri, data: raw } : undefined },
      on: { mention: vi.fn<ChannelHandler>() },
    }))
    const post = newPost()

    expect(await channel.receive(post)).toEqual([undefined, { channel: "bluesky", id: post.uri, name: "like", status: "ignored" }])
    expect(await channel.receive({ ...post, text: "hello" })).toEqual([undefined, { channel: "bluesky", status: "ignored" }])
  })

  it("rejects an event without a name or an id", async () => {
    const channel = createChannel("billing", defineChannel({ adapter: { kind: "billing" }, on: { paid: vi.fn<ChannelHandler>() } }))

    const [error] = await channel.receive({ name: "paid", id: "", data: {} })

    expect(error?.code).toBe("CHANNEL_INVALID_RECEIVE")
  })

  it.each([false, true])("rejects non-JSON data before claiming the ID (Queue: %s)", async (queued) => {
    const paid = vi.fn<ChannelHandler>()
    const enqueue = vi.fn(async (_job: ChannelEventJob) => undefined)
    const id = crypto.randomUUID()
    const definition = defineChannel({
      adapter: { kind: "billing", receive: (createdAt: Date | string) => ({ name: "paid", id, data: { createdAt } }) },
      on: { paid },
    })
    setChannelRuntimeRegistry({ billing: async () => ({ default: definition }) }, undefined, queued ? { enqueue } : {})
    const channel = useChannel("billing" as string)
    const [error] = await channel.receive(new Date())

    expect(error?.code).toBe("CHANNEL_INVALID_RECEIVE")
    expect(enqueue).not.toHaveBeenCalled()
    expect(paid).not.toHaveBeenCalled()
    const [, receipt] = await channel.receive("2026-01-01")
    expect(receipt?.status).toBe(queued ? "queued" : "handled")
  })

  it("frees the event id when the handler throws, so the next receive runs it again", async () => {
    let calls = 0
    const channel = createChannel("bluesky", firehose(() => {
      calls += 1
      if (calls === 1) throw new Error("model is down")
    }))
    const post = newPost()

    const [error] = await channel.receive(post)
    const [, retried] = await channel.receive(post)

    expect(error?.code).toBe("CHANNEL_RECEIVE_FAILED")
    expect(retried?.status).toBe("handled")
    expect(calls).toBe(2)
  })

  it("sends the event to the Queue, and a throw in the Queue job retries the handler", async () => {
    const jobs: ChannelEventJob[] = []
    let calls = 0
    const definition = firehose(() => {
      calls += 1
      if (calls === 1) throw new Error("model is down")
    })
    setChannelRuntimeRegistry({ bluesky: async () => ({ default: definition }) }, undefined, {
      enqueue: async (job) => { jobs.push(structuredClone(job)) },
    })
    const post = newPost()

    const first = await useChannel("bluesky" as string).receive(post)
    const second = await useChannel("bluesky" as string).receive(post)

    expect(first[1]?.status).toBe("queued")
    expect(second[1]?.status).toBe("duplicate")
    expect(jobs).toEqual([{ channel: "bluesky", event: { name: "mention", id: post.uri, data: post } }])
    await expect(runChannelEvent(jobs[0]!)).rejects.toThrow("model is down")
    await runChannelEvent(jobs[0]!)
    expect(calls).toBe(2)
  })

  it("retries a handler that returns a failed Result", async () => {
    const failure = { code: "QUEUE_SEND_FAILED", message: "queue is down" }
    const definition = firehose(() => [failure, undefined])
    setChannelRuntimeRegistry({ bluesky: async () => ({ default: definition }) })
    const post = newPost()

    await expect(runChannelEvent({ channel: "bluesky", event: { name: "mention", id: post.uri, data: post } })).rejects.toBe(failure)
  })
})

const directory = await mkdtemp(join(tmpdir(), "vitehub-channels-receive-"))
afterAll(async () => {
  await rm(directory, { force: true, recursive: true })
})

function databaseStore(db: IdempotencyDatabase): ChannelStore {
  return { withIdempotency: (key, fn, options) => runIdempotent(db, key, fn, options) }
}

describe("receive() across two servers", () => {
  it("runs the handler once when both servers get the same event", async () => {
    const db = drizzleLibsql({ client: createClient({ url: `file:${join(directory, "keys.sqlite")}` }) })
    const mention = vi.fn<ChannelHandler>()
    const servers = [createChannel("bluesky", firehose(mention), { store: databaseStore(db) }), createChannel("bluesky", firehose(mention), { store: databaseStore(db) })]
    const post = newPost()

    const results = await Promise.all(servers.map(channel => channel.receive(post)))
    const repeats = await Promise.all(servers.map(channel => channel.receive(post)))

    expect(mention).toHaveBeenCalledTimes(1)
    expect(results.filter(([, receipt]) => receipt?.status === "handled")).toHaveLength(1)
    expect(repeats.map(([, receipt]) => receipt?.status)).toEqual(["duplicate", "duplicate"])
  })
})
