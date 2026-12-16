import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { z } from "zod"

import { createOperationRegistry, operationResultOf } from "@vite-hub/internal/operations"
import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import { runContentCli } from "../src/cli.ts"
import { documents, optional, reference } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { historyWorkspace } from "./history-workspace.ts"

import type { ContentAuthorize } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const authorFields = { name: z.string().min(1) }
const postFields = { title: z.string().min(1), author: reference("authors"), related: optional(reference("posts", { many: true })) }

async function setup(options: { authorize?: ContentAuthorize, draftFiles?: Record<string, string>, localized?: boolean } = {}) {
  const workspace = await historyWorkspace(cleanup, { sessions: true })
  if (options.draftFiles) {
    await openWorkspaceFiles(workspace as never, { mode: "write" }).history.commit({
      ref: "draft", ifHead: null, changes: { put: options.draftFiles },
    })
  }
  const content = defineContent({
    workspace,
    ...options.authorize ? { authorize: options.authorize } : {},
    collections: {
      authors: documents({ path: "authors/*.json", fields: authorFields }),
      posts: options.localized
        ? documents({ path: "posts/{locale}/*.md", locales: ["en", "es", "fr"], fields: postFields })
        : documents({ path: "posts/*.md", fields: postFields }),
      notes: documents({ path: "notes/*.json", fields: { author: optional(reference("authors")), "editor.author": optional(reference("authors")) } }),
      links: documents({ path: "links/*.json", fields: { note: reference("notes") } }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { content, authors: content.collection("authors"), posts: content.collection("posts"), notes: content.collection("notes") }
}

function cli(content: unknown, surface: "cli" | "http" = "cli") {
  vi.stubEnv("NODE_ENV", "development")
  const registry = createOperationRegistry([{ operations: contentOperations }])
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { input, operation } = operationRpcRequest(init?.body)
    return operationRpcResponse(init?.body, await registry.call(operation, input, { app: { access: { mode: surface === "cli" ? "local" : "open", sections: "all" }, development: true, user: null }, caller: surface }).then(operationResultOf))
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

  it("only returns reference metadata the caller is allowed to read", async () => {
    const { authors, content, notes, posts } = await setup({
      authorize: ({ collection, id }) => !(collection === "notes" && id === undefined) && id !== "hidden",
    })
    await authors.save("ada", { data: { name: "Ada" } })
    await authors.save("hidden", { data: { name: "Hidden" } })
    await posts.save("visible", { data: { title: "Visible", author: "ada" } })
    await posts.save("hidden", { data: { title: "Hidden", author: "ada", related: ["never-saved"] } })
    await notes.save("private-note", { data: { author: "ada" } })
    await content.collection("links").save("one", { data: { note: "private-note" } })
    await posts.save("links", { data: { title: "Links", author: "hidden", related: ["visible", "hidden", "missing"] } })
    await content.publish()

    const run = cli(content, "http")
    const visibleUse = [{ collection: "posts", id: "visible", field: "author" }]
    expect(await content.usedIn("authors", "ada")).toHaveLength(3)
    expect(JSON.parse((await run("get", "authors", "ada", "--json")).stdout).usedIn).toEqual(visibleUse)
    const links = async () => JSON.parse((await run("get", "posts", "links", "--json")).stdout).references
    const warnings = async () => JSON.parse((await run("status", "posts", "--json")).stdout).warnings
    const visibleLinks = [
      { field: "related", collection: "posts", id: "visible", missing: false },
      { field: "related", collection: "posts", id: "missing", missing: true },
    ]
    const visibleWarnings = [{ collection: "posts", id: "links", field: "related", target: { collection: "posts", id: "missing" } }]
    expect(await links()).toEqual(visibleLinks)
    expect(await warnings()).toEqual(visibleWarnings)
    expect(JSON.parse((await run("get", "links", "one", "--json")).stdout).references).toEqual([])
    expect(JSON.parse((await run("status", "links", "--json")).stdout).warnings).toBeUndefined()
    await authors.remove("hidden")
    await notes.remove("private-note")
    expect(await links()).toEqual(visibleLinks)
    expect(await warnings()).toEqual(visibleWarnings)
    expect(JSON.parse((await run("get", "links", "one", "--json")).stdout).references).toEqual([])
    expect(JSON.parse((await run("status", "links", "--json")).stdout).warnings).toBeUndefined()
    await authors.remove("ada")
    expect(JSON.parse((await run("publish", "--dry-run", "--json")).stdout).documents).toEqual([
      { change: "delete", collection: "authors", id: "ada", digest: null, usedIn: visibleUse },
    ])
  })

  it("returns raw malformed drafts with their issues", async () => {
    const text = "---\ntitle: [unclosed\n---\n"
    const { content } = await setup({ draftFiles: { "posts/bad.md": text } })
    const run = cli(content)
    const result = await run("get", "posts", "bad", "--json")
    expect(result).toMatchObject({ code: 0, stderr: "" })
    const document = JSON.parse(result.stdout)
    expect(document).toMatchObject({ text, issues: [expect.any(Object)] })
    expect(document.references).toBeUndefined()
  })

  it("scans stored translations, not fallbacks, and warns when a rename removes a target", async () => {
    const { authors, content, posts } = await setup({ localized: true })
    for (const id of ["ada", "bea"]) await authors.save(id, { data: { name: id } })
    await posts.save("hello", { data: { title: "Hello", author: "bea" } })
    await posts.save("hello", { data: { title: "Hola", author: "ada" } }, { locale: "es" })
    await posts.save("only-es", { data: { title: "Solo", author: "ghost" } }, { locale: "es" })
    await content.publish()
    const translatedUse = { collection: "posts", id: "hello", field: "author", locale: "es" }
    expect(await content.usedIn("authors", "ada")).toEqual([translatedUse])
    expect(await content.usedIn("authors", "bea")).toEqual([{ ...translatedUse, locale: "en" }])
    await authors.rename("ada", "ada-new")
    const run = cli(content)
    const preview = await run("publish", "--dry-run")
    expect(preview.stdout).toMatch(/rename {2}authors\/ada to authors\/ada-new .*\(still used by posts\/hello \(es\)\)/)
    expect(JSON.parse((await run("publish", "--dry-run", "--json")).stdout).documents).toContainEqual({
      change: "delete", collection: "authors", id: "ada", digest: null, usedIn: [translatedUse],
    })
    const missing = [
      { ...translatedUse, target: { collection: "authors", id: "ada" } },
      { ...translatedUse, id: "only-es", target: { collection: "authors", id: "ghost" } },
    ]
    expect(await content.missingReferences({ ref: "draft" })).toEqual(missing)
    expect(JSON.parse((await run("status", "posts", "--json")).stdout).warnings).toEqual(missing)
  })

  it("matches literal field names and finds targets stored only in translations", async () => {
    const { content, notes, posts } = await setup({ localized: true })
    await notes.save("note", { data: { "editor.author": "ada" } })
    await posts.save("only-es", { data: { title: "Solo", author: "ada" } }, { locale: "es" })
    expect(await cli(content)("status", "posts")).toEqual({
      code: 0, stderr: "", stdout: "warning  posts/only-es (es)  author: authors/ada does not exist on draft\n",
    })
    await posts.save("hello", { data: { title: "Hello", author: "ada", related: ["only-es"] } })
    expect(await content.usedIn("authors", "ada", { ref: "draft" })).toContainEqual({ collection: "notes", field: "editor.author", id: "note" })
    expect(await content.references("posts", "hello", { ref: "draft" })).toContainEqual({ collection: "posts", field: "related", id: "only-es", missing: false })
  })
})
