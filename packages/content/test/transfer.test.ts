import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { blob } from "@vite-hub/blob"
import { setBlobRuntimeConfig } from "@vite-hub/blob/runtime/state"
import { bindConsoleContentAccess } from "@vite-hub/internal/console"
import { consoleCallerHeader, createConsoleKeyPair } from "@vite-hub/internal/console-signature"
import { consoleTeamHeader, createOperationRegistry, operationConfirmationHeader, operationResultOf } from "@vite-hub/internal/operations"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { blobOperations } from "../../blob/src/operations.ts"
import { operationRpcBody, operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { createFakeGitHub } from "../../workspace/test/fake-github.ts"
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setBlobRuntimeConfig(undefined)
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function app(beforeCall?: (operation: string) => Promise<void>, workspaceName?: string) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-transfer-"))
  cleanup.push(() => rm(root, { force: true, recursive: true }))
  const store = { base: join(root, "blobs"), driver: "fs" } as const
  setBlobRuntimeConfig({ store, stores: { default: store } })
  const workspace = workspaceName ?? await historyWorkspace(cleanup)
  const content = defineContent({
    authorize: "console",
    workspace,
    logger: false,
    collections: {
      posts: documents({ path: "posts/**/*.md", fields: { title: z.string(), cover: optional(image()) } }),
      settings: singleton({ path: "settings.json", fields: { name: z.string() } }),
    },
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const consoleRoute = vi.fn(async () => ({ authorization: "Bearer example", target: "https://console.example.com/p/site", team: "editors" }))
  const sections = ["content", "blob:default"]
  const env: NodeJS.ProcessEnv = { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" }
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(init?.body)
    await beforeCall?.(operation)
    if (String(url).startsWith("https:")) {
      const headers = new Headers(init?.headers)
      const member = String(url) === "https://console.example.com/p/site/_vitehub/rpc" && headers.get("authorization") === "Bearer example" && headers.get(consoleTeamHeader) === "editors"
      const user = member ? { id: "editor" } : null
      if (user) bindConsoleContentAccess(user, "write")
      return operationRpcResponse(init?.body, await registry.call(operation, input, { app: { access: { mode: "token", sections, via: member ? "console" : "cli" }, user }, caller: "cli" }).then(operationResultOf))
    }
    return operationRpcResponse(init?.body, await registry.call(operation, input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null }, caller: "cli" }).then(operationResultOf))
  })
  const run = async (...args: string[]) => {
    let stdout = ""
    let stderr = ""
    const code = await runContentCli(args, {
      consoleRoute, cwd: root, env, rootDir: "/app",
      stderr: { write: chunk => !!(stderr += String(chunk)) },
      stdout: { write: chunk => !!(stdout += String(chunk)) },
    }, { fetch })
    return { code, stderr, stdout }
  }
  return { consoleRoute, content, env, fetch, sections, workspace, file: join(root, "transfer.json"), posts: content.collection("posts"), run }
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

it("skips matching published files added or updated on main after the draft branch forked", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const github = createFakeGitHub()
  vi.stubGlobal("fetch", github.fetch)
  github.commit("main", { "posts/a.md": "---\ntitle: Old\n---\n" })
  const workspace = `transfer-github-${process.pid}`
  registerWorkspace(workspace, {
    store: { driver: "github", repo: "onmax/repo", token: "token", branch: "main", root: "", refs: { published: "main", draft: "vitehub/content" } },
    rules: { "**": { write: false } },
  })
  const { file, posts, run } = await app(undefined, workspace)
  await posts.save("b", { data: { title: "Pending" } })
  const draft = github.head("vitehub/content")
  github.commit("main", { "posts/a.md": "---\ntitle: Updated\n---\n", "posts/c.md": "---\ntitle: New\n---\n" })
  vi.advanceTimersByTime(6_000)
  const published = github.head("main")
  expect(await posts.raw("a", { ref: "draft" })).toMatchObject({ text: expect.stringContaining("Old") })
  expect(await posts.raw("c", { ref: "draft" })).toBeNull()
  expect(await run("export", file)).toMatchObject({ code: 0 })
  expect(await run("load", file)).toMatchObject({ code: 0, stdout: expect.stringContaining("Checked 0 documents") })
  expect(await run("load", file, "--yes")).toMatchObject({ code: 0, stdout: expect.stringContaining("Loaded 0 documents") })
  expect(github.head("main")).toBe(published)
  expect(github.head("vitehub/content")).toBe(draft)
  github.commit("main", { "posts/a.md": "---\ntitle: Another edit\n---\n" })
  vi.advanceTimersByTime(6_000)
  expect(await run("load", file, "--yes")).toMatchObject({ code: 1, stderr: expect.stringContaining("Conflicting document posts/a") })
})

it("refuses a real edit or deletion of a matching published document", async () => {
  const { content, file, posts, run } = await app()
  await posts.save("a", { data: { title: "Published" } })
  await content.publish()
  expect(await run("export", file)).toMatchObject({ code: 0 })
  await posts.save("a", { data: { title: "Pending" } })
  expect(await run("load", file, "--yes")).toMatchObject({ code: 1, stderr: expect.stringContaining("Conflicting document posts/a") })
  await posts.remove("a")
  expect(await run("load", file, "--yes")).toMatchObject({ code: 1, stderr: expect.stringContaining("Conflicting document posts/a") })
  expect(await posts.status("a")).toMatchObject({ state: "deleted" })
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
  const result = await registry.call("content.snapshot", {}, { app: { access: { mode: "user", sections: "all" }, user: null }, caller: "mcp" }).then(operationResultOf)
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

it("routes every transfer call through the signed-in Console member and confirms only an explicit load", async () => {
  const file = await exported()
  const { consoleRoute, fetch, run, file: next } = await app()
  const remote = ["--url", "https://app.example.com", ...media]
  expect(await run("load", file, ...remote)).toMatchObject({ code: 0 })
  expect(fetch.mock.calls.every(([, init]) => new Headers(init?.headers).get(operationConfirmationHeader) === "required")).toBe(true)
  fetch.mockClear()
  expect(await run("load", file, ...remote, "--yes")).toMatchObject({ code: 0, stderr: "" })
  expect(fetch.mock.calls.every(([, init]) => new Headers(init?.headers).get(operationConfirmationHeader) === "confirmed")).toBe(true)
  expect(fetch.mock.calls.map(([, init]) => operationRpcRequest(init?.body).operation)).toEqual(expect.arrayContaining(["content.schema", "content.snapshot", "blob.get", "blob.put", "content.save", "content.publish"]))
  expect(await run("export", next, ...remote)).toMatchObject({ code: 0 })
  expect(consoleRoute).toHaveBeenCalledTimes(3)
  expect(consoleRoute).toHaveBeenCalledWith("https://app.example.com", expect.any(AbortSignal))
  expect(fetch.mock.calls.every(([url]) => String(url) === "https://console.example.com/p/site/_vitehub/rpc")).toBe(true)
})

it("refuses a member who has Content access without access to the selected Blob store", async () => {
  const file = await exported()
  const { content, run, sections } = await app()
  sections.pop()
  const result = await run("load", file, ...media, "--url", "https://app.example.com", "--yes", "--json")
  expect(result).toMatchObject({ code: 1, stdout: expect.stringContaining("blob:default") })
  expect(await content.head("draft")).toBeNull()
  expect(await blob.get(cover.pathname)).toEqual([undefined, null])
})

it("keeps a direct CLI signature separate from a Console member", async () => {
  const { consoleRoute, env, fetch, run, file } = await app()
  env.VITEHUB_CONSOLE_PRIVATE_KEY_TEST = (await createConsoleKeyPair()).privateKey
  const result = await run("export", file, "--url", "https://app.example.com", "--json")
  expect(result).toMatchObject({ code: 1, stdout: expect.stringContaining("CONTENT_FORBIDDEN") })
  expect(consoleRoute).not.toHaveBeenCalled()
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get(consoleCallerHeader)).toBe(Buffer.from('{"via":"cli"}').toString("base64url"))
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" })
})

it("rejects published files that no longer match the source schema instead of omitting them", async () => {
  const { content, file, posts, run, workspace } = await app()
  await posts.save("old", { data: { title: "Formerly valid" } })
  await content.publish()
  const changed = defineContent({ workspace, logger: false, collections: { posts: documents({ path: "posts/**/*.md", fields: { required: z.string() } }) } })
  cleanup.push(() => changed.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: changed }))
  expect(await run("export", file)).toMatchObject({ code: 1, stderr: expect.stringContaining("posts/old") })
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" })
})

it("accepts a thousand publish expectations and rejects oversized transfers before any write", async () => {
  const expectList = Array.from({ length: 1_000 }, (_, i) => ({ collection: "posts", id: String(i), digest: `sha256-${"0".repeat(64)}` }))
  const bytes = Buffer.byteLength(operationRpcBody("content.publish", { expect: expectList, ifHead: null }))
  expect(registry.get("content.publish")?.maxRequestBytes).toBeGreaterThan(bytes)
  const { content, file, run } = await app()
  const documents = [{ collection: "posts", id: "big", text: "é".repeat(600_000) }]
  const payload = { version: 1, content: { documents, revision: "published" }, files: [] }
  const sha256 = createHash("sha256").update(JSON.stringify(payload)).digest("hex")
  await writeFile(file, JSON.stringify({ payload, sha256 }))
  expect(await run("load", file, "--yes")).toMatchObject({ code: 1, stderr: expect.stringContaining("request limit") })
  expect(await content.head("draft")).toBeNull()
})
