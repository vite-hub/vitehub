import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { blob } from "@vite-hub/blob"
import { setBlobRuntimeConfig } from "@vite-hub/blob/runtime/state"
import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"

import { blobOperations } from "../../blob/src/operations.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { runContentCli } from "../src/cli.ts"
import { documents, singleton } from "../src/collections.ts"
import { defineContent, image, optional } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []
const registry = createOperationRegistry([{ operations: [...contentOperations, ...blobOperations] }])
const media = ["--media", "default:covers/"]
const cover = { pathname: "covers/post.png", contentType: "image/png" }

afterEach(async () => {
  vi.unstubAllGlobals()
  setBlobRuntimeConfig(undefined)
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function app(beforeCall?: (operation: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-transfer-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  const store = { base: join(root, "blobs"), driver: "fs" } as const
  setBlobRuntimeConfig({ store, stores: { default: store } })
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    logger: false,
    collections: {
      posts: documents({ path: "posts/**/*.md", fields: { title: z.string(), cover: optional(image()) } }),
      settings: singleton({ path: "settings.json", fields: { name: z.string() } }),
    },
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(init?.body)
    await beforeCall?.(operation)
    return operationRpcResponse(init?.body, await runOperation(registry, operation, input, { access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null }))
  })
  const run = async (...args: string[]) => {
    let stdout = ""
    let stderr = ""
    const code = await runContentCli(args, {
      cwd: root, env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" }, rootDir: "/app",
      stderr: { write: chunk => !!(stderr += String(chunk)) },
      stdout: { write: chunk => !!(stdout += String(chunk)) },
    }, { fetch })
    return { code, stderr, stdout }
  }
  return { content, fetch, file: join(root, "transfer.json"), posts: content.collection("posts"), run }
}

async function exported() {
  const { content, file, posts, run } = await app()
  await blob.put(cover.pathname, "pixels", { contentType: cover.contentType })
  await blob.put("covers/private.png", "private")
  await posts.save("one", { data: { title: "Live", cover }, body: "Article" })
  await content.collection("settings").save({ data: { name: "Site" } })
  await content.publish()
  await posts.save("one", { data: { title: "Unpublished edit" } })
  await posts.save("draft", { data: { title: "Secret" } })
  expect(await run("export", file, ...media)).toMatchObject({ code: 0, stderr: "" })
  return file
}

it("moves only published documents and referenced media, leaving unrelated drafts alone on repeated loads", { timeout: 60_000 }, async () => {
  const file = await exported()
  const archive = await readFile(file, "utf8")
  expect(archive).not.toMatch(/Secret|Unpublished edit|private.png/)
  const { content, posts, run } = await app()
  await posts.save("local", { data: { title: "Pending" } })
  const load = () => run("load", file, ...media, "--yes")
  expect(await load()).toMatchObject({ code: 0, stderr: "" })
  expect(await posts.get("one")).toMatchObject({ data: { title: "Live", cover }, body: "Article" })
  expect(await content.collection("settings").get()).toMatchObject({ data: { name: "Site" } })
  expect(await posts.get("local")).toBeNull()
  expect(await (await blob.get(cover.pathname))[1]?.text()).toBe("pixels")
  const published = await content.head("published")
  expect(await load()).toMatchObject({ code: 0 })
  expect(await content.head("published")).toBe(published)
})

it("verifies the archive before a write and checks without --yes", async () => {
  const file = await exported()
  const { content, run } = await app()
  expect(await run("load", file, ...media)).toMatchObject({ code: 0, stdout: expect.stringContaining("Checked 2 documents and 1 file") })
  await writeFile(file, (await readFile(file, "utf8")).replace("Live", "Edited"))
  expect(await run("load", file, ...media, "--yes", "--json")).toMatchObject({ code: 1, stdout: expect.stringContaining("CONTENT_INVALID") })
  expect(await content.head("draft")).toBeNull()
  expect(await blob.get(cover.pathname)).toEqual([undefined, null])
})

it("requires a matching operator grant before reading Blob files on either end", async () => {
  const { content, fetch, file, posts, run } = await app()
  await posts.save("one", { data: { title: "Bad reference", cover: { ...cover, pathname: "private/secret.png" } } })
  await content.publish()
  expect(await run("export", file, ...media)).toMatchObject({ code: 1, stderr: expect.stringContaining("--media") })
  expect(fetch.mock.calls.map(([, request]) => operationRpcRequest(request?.body).operation)).not.toContain("blob.get")
  const archive = await exported()
  const target = await app()
  expect(await target.run("load", archive, "--yes")).toMatchObject({ code: 1, stderr: expect.stringContaining("--media") })
  expect(await target.content.head("published")).toBeNull()
})

it("refuses conflicting assets, drafts and published documents before copying anything", async () => {
  const file = await exported()
  const { posts, content, run } = await app()
  const load = () => run("load", file, ...media, "--yes")
  await blob.put(cover.pathname, "different")
  expect(await load()).toMatchObject({ code: 1, stderr: expect.stringContaining("Conflicting Blob") })
  expect(await (await blob.get(cover.pathname))[1]?.text()).toBe("different")
  expect(await content.head("draft")).toBeNull()
  await blob.delete(cover.pathname)
  await posts.save("one", { data: { title: "My edit" } })
  expect(await load()).toMatchObject({ code: 1, stderr: expect.stringContaining("Conflicting document") })
  await content.publish()
  expect(await load()).toMatchObject({ code: 1, stderr: expect.stringContaining("Conflicting document") })
  expect(await posts.get("one")).toMatchObject({ data: { title: "My edit" } })
  expect(await blob.get(cover.pathname)).toEqual([undefined, null])
})

it("denies a snapshot when the caller cannot read every document", async () => {
  const { content, posts } = await app()
  await posts.save("one", { data: { title: "Live" } })
  await content.publish()
  vi.spyOn(content, "can").mockImplementation(async ({ id }) => id === undefined)
  const result = await runOperation(registry, "content.snapshot", {}, { access: { mode: "user", sections: "all" }, surface: "mcp", user: null })
  expect(result).toMatchObject({ ok: false, code: "CONTENT_FORBIDDEN" })
})

it("pins the destination head and resumes interrupted loads without publishing other changes", { timeout: 60_000 }, async () => {
  const file = await exported()
  let race = true
  const destination = await app(async operation => {
    if (operation !== "content.publish" || !race) return
    race = false
    const { digest } = await destination.posts.save("other", { data: { title: "Another editor" } })
    await destination.content.publish({ expect: [{ collection: "posts", id: "other", digest }] })
  })
  const load = () => destination.run("load", file, ...media, "--yes", "--json")
  expect(await load()).toMatchObject({ code: 1, stdout: expect.stringContaining("WORKSPACE_CONFLICT") })
  expect(await destination.posts.get("one")).toBeNull()
  expect(await load()).toMatchObject({ code: 0 })
  expect(await destination.posts.get("one")).toMatchObject({ data: { title: "Live" } })
  expect(await destination.posts.get("other")).toMatchObject({ data: { title: "Another editor" } })
})
