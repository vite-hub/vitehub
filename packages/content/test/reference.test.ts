import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { z } from "zod"

import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"

import { runContentCli } from "../src/cli.ts"
import { documents, optional, reference } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const authorFields = { name: z.string().min(1) }
const postFields = { title: z.string().min(1), author: reference("authors"), related: optional(reference("posts", { many: true })) }

async function setup() {
  const workspace = await historyWorkspace(cleanup, { sessions: true })
  const content = defineContent({
    workspace,
    collections: {
      authors: documents({ path: "authors/*.json", fields: authorFields }),
      posts: documents({ path: "posts/*.md", fields: postFields }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { content, authors: content.collection("authors"), posts: content.collection("posts") }
}

function cli(content: unknown) {
  vi.stubEnv("NODE_ENV", "development")
  const registry = createOperationRegistry([{ operations: contentOperations }])
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(init?.body)
    return operationRpcResponse(init?.body, await runOperation(registry, operation, input, { access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null }))
  })
  return async (...args: string[]) => {
    let stdout = ""
    let stderr = ""
    const write = (append: (chunk: string) => void) => ({ write: (chunk: string | Uint8Array) => (append(String(chunk)), true) })
    const code = await runContentCli(args, { cwd: "/app", env: { VITEHUB_DEV_SERVER_URL: "http://localhost:5173" }, rootDir: "/app", stderr: write(chunk => stderr += chunk), stdout: write(chunk => stdout += chunk) }, { fetch })
    return { code, stderr, stdout }
  }
}

describe("reference()", { timeout: 30_000 }, () => {
  it("stores document ids and marks them in the JSON Schema", async () => {
    const { posts } = await setup()
    expect(posts.schema.properties).toMatchObject({
      author: { type: "string", minLength: 1, "x-vitehub-document": { collection: "authors" } },
      related: { type: "array", items: { type: "string", minLength: 1, "x-vitehub-document": { collection: "posts" } } },
    })
    expect(posts.schema.required).toEqual(["title", "author"])
    expectTypeOf<Awaited<ReturnType<typeof posts.get>>>().toEqualTypeOf<import("../src/collections-runtime.ts").ContentDocument<{ title: string, author: string, related?: string[] | undefined }> | null>()

    const saved = await posts.save("hello", { data: { title: "Hello", author: "ada", related: ["intro", ""] } })
    expect(saved.issues).toEqual([{ field: "related", path: [1], message: "Reference to posts must be a document id, such as \"ada\"." }])
    expect((await posts.save("hello", { data: { title: "Hello", author: 1 as unknown as string } })).issues).toEqual([{ field: "author", path: [], message: "Reference to authors must be a document id, such as \"ada\"." }])
  })

  it("rejects a reference to a collection that is not defined", async () => {
    const workspace = await historyWorkspace(cleanup)
    expect(() => defineContent({ workspace, collections: { posts: documents({ path: "posts/*.md", fields: { author: reference("people") } }) }, logger: false }))
      .toThrow(expect.objectContaining({ code: "CONTENT_REFERENCE_COLLECTION_UNKNOWN", message: expect.stringContaining("Field \"author\" of Content collection \"posts\" references collection \"people\"") }))
    expect(() => reference("")).toThrow(expect.objectContaining({ code: "CONTENT_REFERENCE_FIELD_INVALID" }))
  })

  it("keeps a document with a missing target valid and reports the target as missing", async () => {
    const { authors, content, posts } = await setup()
    await authors.save("ada", { data: { name: "Ada" } })
    await posts.save("hello", { data: { title: "Hello", author: "ada" } })
    await posts.save("ghosted", { data: { title: "Ghosted", author: "ghost", related: ["hello", "gone"] } })
    expect((await posts.status("ghosted"))?.issues).toBeUndefined()
    await content.publish()

    const listed = await posts.list()
    expect(listed.items.map(item => item.id)).toEqual(["ghosted", "hello"])
    expect(await content.references("posts", "ghosted")).toEqual([
      { field: "author", collection: "authors", id: "ghost", missing: true },
      { field: "related", collection: "posts", id: "hello", missing: false },
      { field: "related", collection: "posts", id: "gone", missing: true },
    ])
    expect(await content.missingReferences()).toEqual([
      { collection: "posts", id: "ghosted", field: "author", target: { collection: "authors", id: "ghost" } },
      { collection: "posts", id: "ghosted", field: "related", target: { collection: "posts", id: "gone" } },
    ])
    expect(await content.missingReferences({ collection: "authors" })).toEqual([])
  })

  it("lists the documents that use a document", async () => {
    const { authors, content, posts } = await setup()
    await authors.save("ada", { data: { name: "Ada" } })
    await authors.save("adam", { data: { name: "Adam" } })
    await posts.save("hello", { data: { title: "Hello", author: "ada" } })
    await posts.save("other", { data: { title: "Other", author: "ADA", related: ["hello"] } })
    await posts.save("draft-only", { data: { title: "Draft", author: "adam" } })

    expect(await content.usedIn("authors", "ada", { ref: "draft" })).toEqual([{ collection: "posts", id: "hello", field: "author" }])
    expect(await content.usedIn("posts", "hello", { ref: "draft" })).toEqual([{ collection: "posts", id: "other", field: "related" }])
    expect(await content.usedIn("authors", "ada")).toEqual([])
  })

  it("shows references in vitehub content status, get, and publish --dry-run", async () => {
    const { authors, content, posts } = await setup()
    await authors.save("ada", { data: { name: "Ada" } })
    await posts.save("hello", { data: { title: "Hello", author: "ada" } })
    await posts.save("ghosted", { data: { title: "Ghosted", author: "ghost" } })
    await content.publish()
    const run = cli(content)

    const status = await run("status")
    expect(status).toMatchObject({ code: 0, stderr: "" })
    expect(status.stdout).toContain("warning  posts/ghosted  author: authors/ghost does not exist on draft\n")
    expect(JSON.parse((await run("status", "posts", "ghosted", "--json")).stdout).warnings).toEqual([{ collection: "posts", id: "ghosted", field: "author", target: { collection: "authors", id: "ghost" } }])
    expect(JSON.parse((await run("status", "authors", "--json")).stdout).warnings).toBeUndefined()

    expect((await run("schema", "posts")).stdout).toContain("author   string    required, references authors\nrelated  string[]  optional, references posts\n")
    expect(JSON.parse((await run("get", "authors", "ada", "--json")).stdout)).toMatchObject({ usedIn: [{ collection: "posts", id: "hello", field: "author" }] })
    expect(JSON.parse((await run("get", "posts", "ghosted", "--json")).stdout)).toMatchObject({ references: [{ field: "author", collection: "authors", id: "ghost", missing: true }], usedIn: [] })

    await authors.remove("ada")
    const plan = await run("publish", "--dry-run")
    expect(plan.code).toBe(0)
    expect(plan.stdout).toMatch(/delete {2}authors\/ada {2}deleted {2}\(still used by posts\/hello\)\n/)
    expect(JSON.parse((await run("publish", "--dry-run", "--json")).stdout).documents).toEqual([
      { change: "delete", collection: "authors", id: "ada", digest: null, usedIn: [{ collection: "posts", id: "hello", field: "author" }] },
    ])
  })
})
