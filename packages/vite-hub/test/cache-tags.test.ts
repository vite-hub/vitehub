import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { H3 } from "nitro/h3"
import type { CacheOptions, CachedEventHandlerOptions, EventHandler as OcacheEventHandler, HTTPEvent, StorageInterface } from "ocache"
import { createStorage, prefixStorage, type Driver, type Storage } from "unstorage"
import fsLite from "unstorage/drivers/fs-lite"
import * as v from "valibot"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { documents } from "../../content/src/collections.ts"
import { defineContent } from "../../content/src/index.ts"
import { historyWorkspace } from "../../content/test/history-workspace.ts"
import { defineCachedFunction, defineCachedHandler, invalidateTag } from "../src/cache.ts"

const kvState = vi.hoisted(() => ({ root: undefined as Storage | undefined }))

function root(): Storage {
  if (!kvState.root) throw new TypeError("The test KV store is not set.")
  return kvState.root
}

vi.mock("nitro/kv", () => ({
  useKV: (base = "") => base ? prefixStorage(root(), base) : root(),
}))

vi.mock("nitro/cache", async () => {
  const ocache = await import("ocache")
  const { defineHandler, toResponse } = await import("nitro/h3")
  const storage = (): StorageInterface => ({
    get: <T>(key: string) => root().getItem(key) as Promise<T | null>,
    set: (key, value, opts) => root().setItem(key, JSON.parse(JSON.stringify(value)), opts?.ttl ? { ttl: opts.ttl } : undefined),
  })
  return {
    defineCachedFunction: <T, ArgsT extends unknown[]>(fn: (...args: ArgsT) => T | Promise<T>, opts: CacheOptions<T, ArgsT> = {}) =>
      ocache.defineCachedFunction(fn, { group: "nitro/functions", storage, ...opts }),
    defineCachedHandler: (handler: OcacheEventHandler, opts: CachedEventHandlerOptions = {}) => {
      const cached = ocache.defineCachedHandler(handler, { group: "nitro/handlers", storage, toResponse: (value, event) => toResponse(value, event as never), ...opts })
      return defineHandler(event => cached(event as HTTPEvent))
    },
  }
})

function fakeKV(): Driver {
  const data = new Map<string, string>()
  const noScan = () => {
    throw new TypeError("fake-kv cannot list keys")
  }
  return {
    name: "fake-kv",
    hasItem: key => data.has(key),
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
    getKeys: noScan,
    clear: noScan,
  }
}

const pending: Promise<unknown>[] = []
const waitUntil = (promise: Promise<unknown>) => void pending.push(promise)
async function settle() {
  while (pending.length) await Promise.all(pending.splice(0))
}

function tick(ms = 10) {
  vi.setSystemTime(Date.now() + ms)
}

const dirs: string[] = []

afterAll(async () => {
  for (const dir of dirs) await rm(dir, { force: true, recursive: true })
})

describe.each([
  ["fs-lite", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vitehub-cache-tags-"))
    dirs.push(dir)
    return fsLite({ base: dir })
  }],
  ["fake KV", async () => fakeKV()],
])("cache tags on %s", (_name, driver) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    kvState.root = createStorage()
    kvState.root.mount("cache", await driver())
  })

  afterEach(async () => {
    await settle()
    vi.useRealTimers()
  })

  it("runs a tagged function again after invalidateTag() and keeps untagged entries", async () => {
    let posts = 0
    let users = 0
    const getPosts = defineCachedFunction(async () => ++posts, { maxAge: 3600, name: "posts", tags: ["posts"], waitUntil })
    const getUsers = defineCachedFunction(async () => ++users, { maxAge: 3600, name: "users", waitUntil })

    expect(await getPosts()).toBe(1)
    expect(await getUsers()).toBe(1)
    await settle()
    tick()
    expect(await getPosts()).toBe(1)

    await invalidateTag("posts")
    tick()
    expect(await getPosts()).toBe(2)
    expect(await getUsers()).toBe(1)
    await settle()
    tick()
    expect(await getPosts()).toBe(2)
  })

  it("computes tags from the arguments", async () => {
    const calls: string[] = []
    const getPost = defineCachedFunction(async (id: string) => {
      calls.push(id)
      return `post ${id} v${calls.length}`
    }, { getKey: id => id, maxAge: 3600, name: "post", tags: id => ["posts", `post:${id}`], waitUntil })

    await getPost("1")
    await getPost("2")
    await settle()
    tick()
    await invalidateTag(["post:1"])
    tick()
    expect(await getPost("1")).toBe("post 1 v3")
    expect(await getPost("2")).toBe("post 2 v2")
    expect(calls).toEqual(["1", "2", "1"])
  })

  it("does not serve a stale value of an invalidated swr entry", async () => {
    let version = 0
    const getPage = defineCachedFunction(async () => ++version, { maxAge: 3600, name: "page", swr: true, tags: ["pages"], waitUntil })

    expect(await getPage()).toBe(1)
    await settle()
    tick()
    expect(await getPage()).toBe(1)

    await invalidateTag("pages")
    tick()
    expect(await getPage()).toBe(2)
    await settle()
    tick()
    expect(await getPage()).toBe(2)
  })

  it.each([false, true])("keeps a result out of the cache when its tag is invalidated during a run (swr: %s)", async (swr) => {
    let version = 0
    let release = () => {}
    let started = () => {}
    const running = new Promise<void>(done => (started = done))
    const getPost = defineCachedFunction(async () => {
      const value = ++version
      if (value === 1) {
        started()
        await new Promise<void>(done => (release = done))
      }
      return value
    }, { maxAge: 3600, name: "slow", swr, tags: ["posts"], waitUntil })

    const first = getPost()
    await running
    tick()
    await invalidateTag("posts")
    tick()
    release()
    expect(await first).toBe(1)
    await settle()
    tick()
    expect(await getPost()).toBe(2)
  })

  it.each(["function", "handler"])("fences overlapping %s calls after invalidation", async (kind) => {
    let version = "old"
    let runs = 0
    let release = () => {}
    let started = () => {}
    const running = new Promise<void>(done => (started = done))
    const compute = async () => {
      const value = version
      if (++runs === 1) {
        started()
        await new Promise<void>(done => (release = done))
      }
      return value
    }
    const options = { maxAge: 3600, name: "overlap", tags: ["posts"], waitUntil }
    const fn = defineCachedFunction(compute, options)
    const app = new H3().get("/", defineCachedHandler(compute, options))
    const call = async () => kind === "function" ? fn() : (await app.fetch(new Request("http://test/"))).text()
    const first = call()
    await running
    tick()
    version = "new"
    await invalidateTag("posts")
    tick()
    const second = call()
    release()
    expect(await first).toBe("old")
    expect(await second).toBe("new")
    await settle()
    tick()
    expect(await call()).toBe("new")
    expect(runs).toBe(2)
  })

  it("caches a tagged handler response, runs it again after invalidateTag(), and hides the tag header", async () => {
    let tagged = 0
    let untagged = 0
    const app = new H3()
      .get("/posts/:id", defineCachedHandler(event => `post ${event.context.params?.id} v${++tagged}`, {
        maxAge: 3600,
        tags: event => ["posts", `post:${event.context.params?.id}`],
        waitUntil,
      }))
      .get("/about", defineCachedHandler(() => `about v${++untagged}`, { maxAge: 3600, waitUntil }))
    const get = async (path: string) => {
      const response = await app.fetch(new Request(`http://localhost${path}`))
      expect(response.headers.has("x-vitehub-cache-tags")).toBe(false)
      return response.text()
    }

    expect(await get("/posts/1")).toBe("post 1 v1")
    expect(await get("/posts/2")).toBe("post 2 v2")
    expect(await get("/about")).toBe("about v1")
    await settle()
    tick()
    expect(await get("/posts/1")).toBe("post 1 v1")

    await invalidateTag("post:1")
    tick()
    expect(await get("/posts/1")).toBe("post 1 v3")
    expect(await get("/posts/2")).toBe("post 2 v2")
    expect(await get("/about")).toBe("about v1")
    await settle()
    tick()
    expect(await get("/posts/1")).toBe("post 1 v3")

    await invalidateTag(["posts"])
    tick()
    expect(await get("/posts/2")).toBe("post 2 v4")
    expect(await get("/about")).toBe("about v1")
  })

  it("shares in-flight runs across interleaved dynamic tags", async () => {
    const runs: Record<string, number> = {}
    const getPost = defineCachedFunction(async (id: string) => {
      runs[id] = (runs[id] ?? 0) + 1
      await new Promise(resolve => setTimeout(resolve, 20))
      return `post ${id}`
    }, { getKey: id => id, maxAge: 3600, name: "post-inflight", tags: id => ["posts", `post:${id}`], waitUntil })

    await Promise.all(["1", "2", "1", "2", "1"].map(id => getPost(id)))

    expect(runs).toEqual({ 1: 1, 2: 1 })
  })

  it("shares in-flight handler runs across interleaved dynamic tags", async () => {
    const runs: Record<string, number> = {}
    const app = new H3().get("/posts/:id", defineCachedHandler(async (event) => {
      const id = String(event.context.params?.id)
      runs[id] = (runs[id] ?? 0) + 1
      await new Promise(resolve => setTimeout(resolve, 20))
      return `post ${id}`
    }, { maxAge: 3600, name: "post-inflight", tags: event => ["posts", `post:${event.context.params?.id}`], waitUntil }))

    await Promise.all(["1", "2", "1", "2", "1"].map(id => app.fetch(new Request(`http://localhost/posts/${id}`))))

    expect(runs).toEqual({ 1: 1, 2: 1 })
  })

  it.each([false, true])("batches tag reads into one lookup on a warm hit (swr: %s)", async (swr) => {
    const getPost = defineCachedFunction(async (id: string) => `post ${id}`, { getKey: id => id, maxAge: 3600, name: "post-reads", swr, tags: id => ["posts", `post:${id}`], waitUntil })

    await getPost("1")
    await settle()
    tick()

    const getItemSpy = vi.spyOn(root(), "getItem")
    const getItemsSpy = vi.spyOn(root(), "getItems")
    expect(await getPost("1")).toBe("post 1")
    const singleTagReads = getItemSpy.mock.calls.filter(([key]) => String(key).includes("tags:")).length
    const batchTagReads = getItemsSpy.mock.calls.filter(([items]) => items.some(item => String(typeof item === "string" ? item : item.key).includes("tags:")))
    getItemSpy.mockRestore()
    getItemsSpy.mockRestore()

    expect(singleTagReads).toBe(0)
    expect(batchTagReads).toHaveLength(1)
    expect(batchTagReads[0]![0]).toHaveLength(2)
  })

  it("rechecks shared tags when serializing a response spans milliseconds", async () => {
    const app = new H3().get("/stream", defineCachedHandler(() => new Response(new ReadableStream({
      pull(controller) {
        tick()
        controller.enqueue(new TextEncoder().encode("page"))
        controller.close()
      },
    }, { highWaterMark: 0 })), { maxAge: 3600, tags: ["posts", "pages"], waitUntil }))
    const reads = vi.spyOn(root(), "getItems")
    expect(await (await app.fetch(new Request("http://localhost/stream"))).text()).toBe("page")
    await settle()
    expect(reads).toHaveBeenCalledTimes(2)
    reads.mockRestore()
  })

  it("batches multi-tag handler lookups and avoids double-fetching unchanged tags", async () => {
    const tags = Array.from({ length: 10 }, (_, index) => `tag-${index}`)
    let runs = 0
    const app = new H3().get("/page", defineCachedHandler(() => `page v${++runs}`, { maxAge: 3600, tags, waitUntil }))

    const getItemSpy = vi.spyOn(root(), "getItem")
    const getItemsSpy = vi.spyOn(root(), "getItems")

    expect(await (await app.fetch(new Request("http://localhost/page"))).text()).toBe("page v1")
    await settle()
    expect(getItemSpy.mock.calls.filter(([key]) => String(key).includes("tags:"))).toHaveLength(0)
    expect(getItemsSpy).toHaveBeenCalledTimes(1)

    tick()
    getItemSpy.mockClear()
    getItemsSpy.mockClear()
    expect(await (await app.fetch(new Request("http://localhost/page"))).text()).toBe("page v1")
    expect(getItemSpy.mock.calls.filter(([key]) => String(key).includes("tags:"))).toHaveLength(0)
    expect(getItemsSpy).toHaveBeenCalledTimes(1)

    getItemSpy.mockRestore()
    getItemsSpy.mockRestore()
  })

  it("rejects empty tags with a diagnostic", async () => {
    await expect(invalidateTag("")).rejects.toThrow("Cache tags must be non-empty strings")
    const broken = defineCachedFunction(async () => 1, { name: "broken", tags: () => [""], waitUntil })
    await expect(broken()).rejects.toMatchObject({ code: "VITE_HUB_CACHE_TAG_INVALID" })
  })

  it("runs a function tagged with content.tags() again after a Content publish", async () => {
    const cleanup: Array<() => Promise<void> | void> = []
    const content = defineContent({
      workspace: await historyWorkspace(cleanup),
      collections: { posts: documents({ path: "posts/*.md", fields: { title: v.string() } }) },
      invalidate: invalidateTag,
      logger: false,
    })
    const posts = content.collection("posts")
    let computed = 0
    const readPost = defineCachedFunction(async () => ++computed, { maxAge: 3600, name: "content-post", tags: content.tags("posts", "a"), waitUntil })
    try {
      const first = await posts.save("a", { data: { title: "One" }, body: "One" })
      await content.publish({ expect: [{ collection: "posts", id: "a", digest: first.digest }] })
      tick()
      expect(await readPost()).toBe(1)
      await settle()
      tick()
      expect(await readPost()).toBe(1)

      tick()
      const second = await posts.save("a", { data: { title: "Two" }, body: "Two" })
      const result = await content.publish({ expect: [{ collection: "posts", id: "a", digest: second.digest }] })
      expect(result.cache?.dropped).toEqual(["content:posts", "content:posts:a"])
      tick()
      expect(await readPost()).toBe(2)
    }
    finally {
      await content.dispose()
      for (const dispose of cleanup.splice(0).reverse()) await dispose()
    }
  })
})
