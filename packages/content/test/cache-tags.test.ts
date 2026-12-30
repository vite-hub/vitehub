import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const fields = { title: z.string().min(1) }
const hello = { data: { title: "Hello" }, body: "# Hello\n" }

async function setup(invalidate: (tags: string[]) => Promise<void> | void, workspace?: string) {
  const name = workspace ?? await historyWorkspace(cleanup)
  const content = defineContent({
    workspace: name,
    collections: { posts: documents({ path: "posts/**/*.md", fields }), pages: documents({ path: "pages/**/*.md", fields }) },
    invalidate,
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { content, posts: content.collection("posts"), workspace: name }
}

describe("content.tags()", () => {
  it("returns the collection tag, and the document tag with an id", async () => {
    const { content } = await setup(() => {})
    expect(content.tags("posts")).toEqual(["content:posts"])
    expect(content.tags("posts", "a")).toEqual(["content:posts", "content:posts:a"])
  })

  it("encodes the id, so any id is one valid tag", async () => {
    const { content } = await setup(() => {})
    expect(content.tags("posts", "2026/a b:c")).toEqual(["content:posts", "content:posts:2026%2Fa%20b%3Ac"])
  })
})

describe("invalidate", () => {
  it("is called once after a publish, with the collection tag and one tag per document", async () => {
    const invalidate = vi.fn()
    const { content, posts } = await setup(invalidate)
    const a = await posts.save("a", hello)
    const b = await posts.save("b", hello)
    const result = await content.publish({ expect: [{ collection: "posts", id: "a", digest: a.digest }, { collection: "posts", id: "b", digest: b.digest }] })
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith(["content:posts", "content:posts:a", "content:posts:b"])
    expect(result.cache).toEqual({ dropped: ["content:posts", "content:posts:a", "content:posts:b"], failed: [] })
  })

  it("drops both ids of a rename", async () => {
    const invalidate = vi.fn()
    const { content, posts } = await setup(invalidate)
    const saved = await posts.save("hello", hello)
    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })
    invalidate.mockClear()
    await posts.rename("hello", "hi")
    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: null }, { collection: "posts", id: "hi", digest: saved.digest }] })
    expect(invalidate).toHaveBeenCalledWith(["content:posts", "content:posts:hello", "content:posts:hi"])
  })

  it("drops the document tag of a published deletion", async () => {
    const invalidate = vi.fn()
    const { content, posts } = await setup(invalidate)
    const saved = await posts.save("a", hello)
    await content.publish({ expect: [{ collection: "posts", id: "a", digest: saved.digest }] })
    invalidate.mockClear()
    await posts.remove("a")
    await content.publish({ expect: [{ collection: "posts", id: "a", digest: null }] })
    expect(invalidate).toHaveBeenCalledWith(["content:posts", "content:posts:a"])
  })

  it("is not called when nothing was published", async () => {
    const invalidate = vi.fn()
    const { content } = await setup(invalidate)
    expect(await content.publish()).toEqual({ revision: null, documents: [] })
    expect(invalidate).not.toHaveBeenCalled()
  })

  it("retries once, then keeps the publish and reports the tags it did not drop", async () => {
    const invalidate = vi.fn().mockRejectedValue(new Error("kv is down"))
    const { content, posts } = await setup(invalidate)
    const saved = await posts.save("a", hello)
    const result = await content.publish({ expect: [{ collection: "posts", id: "a", digest: saved.digest }] })
    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(result.revision).not.toBeNull()
    expect(await posts.get("a")).toMatchObject({ id: "a" })
    expect(result.cache).toMatchObject({ dropped: [], failed: ["content:posts", "content:posts:a"], warning: { code: "CONTENT_INVALIDATE_FAILED" } })
  })

  it("drops a large publish in batches of 100, and reports only the batch that failed", async () => {
    const invalidate = vi.fn((tags: string[]) => { if (tags.includes("content:posts:d110")) throw new Error("kv is down") })
    const { content, posts } = await setup(invalidate)
    const reviewed: Array<{ collection: string, id: string, digest: string }> = []
    for (let index = 0; index < 130; index++) {
      const saved = await posts.save(`d${index}`, hello)
      reviewed.push({ collection: "posts", id: `d${index}`, digest: saved.digest })
    }
    const result = await content.publish({ expect: reviewed })
    expect(invalidate.mock.calls.map(([tags]) => tags.length)).toEqual([100, 31, 31])
    expect(result.cache?.dropped).toHaveLength(100)
    expect(result.cache?.failed).toHaveLength(31)
    expect(result.cache?.failed).toContain("content:posts:d110")
    expect(result.cache?.warning?.code).toBe("CONTENT_INVALIDATE_FAILED")
  }, 30_000)

  it("succeeds when the retry works", async () => {
    const invalidate = vi.fn().mockRejectedValueOnce(new Error("blip")).mockResolvedValue(undefined)
    const { content, posts } = await setup(invalidate)
    const saved = await posts.save("a", hello)
    const result = await content.publish({ expect: [{ collection: "posts", id: "a", digest: saved.digest }] })
    expect(result.cache).toEqual({ dropped: ["content:posts", "content:posts:a"], failed: [] })
  })

  it("drops only the tags of the published document when the next read refreshes the other collections", async () => {
    const invalidate = vi.fn()
    const { content, posts } = await setup(invalidate)
    await content.list("posts")
    await content.list("pages")
    const saved = await posts.save("a", hello)
    await content.publish({ expect: [{ collection: "posts", id: "a", digest: saved.digest }] })
    await content.list("posts")
    await content.list("pages")
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith(["content:posts", "content:posts:a"])
  })

  it("drops the tags of the changed document when another writer moves the published head", async () => {
    const invalidate = vi.fn()
    const first = await setup(invalidate)
    await first.content.list("posts")
    await first.content.list("pages")
    const second = await setup(() => {}, first.workspace)
    const saved = await second.posts.save("a", hello)
    await second.content.publish({ expect: [{ collection: "posts", id: "a", digest: saved.digest }] })
    await first.content.list("posts")
    await first.content.list("pages")
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith(["content:posts", "content:posts:a"])
  })
})

describe("tenant cache tags", () => {
  async function tenantSetup(invalidate: (tags: string[]) => Promise<void> | void) {
    const content = defineContent({
      workspace: await historyWorkspace(cleanup),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { posts: documents({ path: "posts/**/*.md", fields }) },
      invalidate,
      logger: false,
    })
    cleanup.push(() => content.dispose())
    return content
  }

  it("puts the tenant in the tags of content.tenant(id) and keeps the base tags as they are", async () => {
    const content = await tenantSetup(() => {})
    expect(content.tenant("acme").tags("posts", "a b")).toEqual(["content@acme:posts", "content@acme:posts:a%20b"])
    expect(content.base.tags("posts", "a b")).toEqual(["content:posts", "content:posts:a%20b"])
  })

  it("gives the tags of the request's tenant, and none outside a request", async () => {
    const content = await tenantSetup(() => {})
    const request = (site?: string) => new Request("https://x.test/", { headers: site ? { "x-site": site } : {} })
    expect((await content.forRequest(request("a"))).tags("posts", "x")).toEqual(["content@a:posts", "content@a:posts:x"])
    expect((await content.forRequest(request())).tags("posts")).toEqual(["content:posts"])
    // @ts-expect-error A tenant is required for tags.
    expect(() => content.tags("posts")).toThrow(expect.objectContaining({ code: "CONTENT_TENANT_REQUIRED" }))
  })

  it("drops the tags of the tenant on a tenant publish, and the base tags on a base publish", async () => {
    const invalidate = vi.fn()
    const content = await tenantSetup(invalidate)
    const a = await content.tenant("a").collection("posts").save("hello", hello)
    const result = await content.tenant("a").publish({ expect: [{ collection: "posts", id: "hello", digest: a.digest }] })
    expect(invalidate).toHaveBeenCalledOnce()
    expect(invalidate).toHaveBeenLastCalledWith(["content@a:posts", "content@a:posts:hello"])
    expect(result.cache).toEqual({ dropped: ["content@a:posts", "content@a:posts:hello"], failed: [] })
    const base = await content.base.collection("posts").save("hello", hello)
    await content.base.publish({ expect: [{ collection: "posts", id: "hello", digest: base.digest }] })
    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(invalidate).toHaveBeenLastCalledWith(["content:posts", "content:posts:hello"])
  })
  it("adds the base tags in a collection that each tenant overrides, so a base publish drops the tenant's pages", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(cleanup),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { posts: documents({ path: "posts/**/*.md", fields }), pages: documents({ path: "pages/*.md", fields, tenants: "override" }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    expect(content.tenant("a").tags("pages", "about")).toEqual(["content@a:pages", "content@a:pages:about", "content:pages", "content:pages:about"])
    expect(content.tenant("a").tags("posts", "hello")).toEqual(["content@a:posts", "content@a:posts:hello"])
    expect(content.base.tags("pages", "about")).toEqual(["content:pages", "content:pages:about"])
  })
})
