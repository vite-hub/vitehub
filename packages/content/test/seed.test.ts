import { ViteHubError } from "@vite-hub/runtime"
import { registerWorkspacePlugin } from "@vite-hub/workspace"
import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"

import { documents, singleton } from "../src/collections.ts"
import { defineContent, defineContentHandler } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const initial = {
  "posts/first.md": "---\ntitle: First\n---\nHello\n",
  "settings.json": '{"title":"Journal"}',
}

function site(workspace: string, seed?: Record<string, string>) {
  const fields = { title: v.string() }
  const content = defineContent({
    workspace,
    collections: { posts: documents({ path: "posts/*.md", fields }), settings: singleton({ path: "settings.json", fields }) },
    seed,
    access: "public",
    authorize: "console",
  })
  cleanup.push(() => content.dispose())
  return content
}

describe("initial Content files", { timeout: 30_000 }, () => {
  it("starts from one published revision and never restores deleted documents", async () => {
    const workspace = await historyWorkspace(cleanup)
    const content = site(workspace, initial)
    const posts = content.collection("posts")
    const read = async () => (await defineContentHandler(content).fetch(new Request("https://example.test/api/content/get/posts/first"))).json()
    await expect(read()).resolves.toMatchObject({ data: { title: "First" } })
    const post = await posts.get("first", { ref: "draft" })
    expect(post?.body).toBe("Hello\n")
    expect((await content.collection("settings").get())?.revision).toBe(post?.revision)
    await posts.save("first", { data: { title: "New" }, body: "Updated" }, { ifDigest: post!.digest })
    await expect(read()).resolves.toMatchObject({ data: { title: "First" } })
    await content.publish()
    await expect(read()).resolves.toMatchObject({ data: { title: "New" } })
    await posts.remove("first")
    await content.collection("settings").remove()
    await content.publish()
    const restarted = site(workspace, initial)
    await expect(restarted.collection("posts").get("first")).resolves.toBeNull()
    await expect(restarted.collection("settings").get()).resolves.toBeNull()
  })

  it("leaves existing drafts alone even before the first publish", async () => {
    const workspace = await historyWorkspace(cleanup)
    await site(workspace).collection("posts").save("draft", { data: { title: "Private" } })
    const posts = site(workspace, initial).collection("posts")
    await expect(posts.get("first")).resolves.toBeNull()
    await expect(posts.get("draft", { ref: "draft" })).resolves.toMatchObject({ data: { title: "Private" } })
  })

  it("resolves concurrent first reads to the same revision", async () => {
    const workspace = await historyWorkspace(cleanup)
    const other = { "posts/first.md": "---\ntitle: Alternative\n---\n" }
    const [first, second] = await Promise.all([initial, other].map(seed => site(workspace, seed).collection("posts").get("first")))
    expect(first?.revision).toBeTruthy()
    expect(second?.revision).toBe(first?.revision)
  })

  it("validates the whole seed before any document is published", async () => {
    const workspace = await historyWorkspace(cleanup)
    const invalid = site(workspace, { ...initial, "settings.json": "{}" })
    await expect(invalid.collection("posts").get("first")).rejects.toMatchObject({ code: "CONTENT_INVALID" })
    await expect(site(workspace).collection("posts").get("first")).resolves.toBeNull()
    const unknown = site(workspace, { ...initial, "other.txt": "Unknown" })
    await expect(unknown.collection("posts").get("first")).rejects.toMatchObject({ code: "CONTENT_SEED_INVALID" })
  })

  it("retries when the store rejects the first commit without creating either ref", async () => {
    const workspace = await historyWorkspace(cleanup, {
      wrap(store) {
        vi.spyOn(store.history!, "commit").mockRejectedValueOnce(new ViteHubError("WORKSPACE_CONFLICT", "Retry"))
      },
    })
    const posts = site(workspace, initial).collection("posts")
    await expect(posts.get("first")).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    await expect(posts.get("first")).resolves.toMatchObject({ data: { title: "First" } })
  })

  it("lets Workspace hooks read the initial revision", async () => {
    const workspace = await historyWorkspace(cleanup)
    const posts = site(workspace, initial).collection("posts")
    let title: string | undefined
    cleanup.push(registerWorkspacePlugin(workspace, {
      id: "index-first-post",
      hooks: { "write:after": async () => { title = (await posts.get("first"))?.data.title } },
    }))
    await posts.get("first")
    expect(title).toBe("First")
  })
})
