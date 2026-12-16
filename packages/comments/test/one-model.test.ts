// @vitest-environment node
import { createOperationRegistry } from "@vite-hub/internal/operations"
import { H3 } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineComments, defineCommentSubject } from "../src/index.ts"
import { installComments } from "../src/install.ts"
import { commentsOperations } from "../src/operations-core/operations.ts"
import { installCommentsRuntime } from "../src/operations-core/server.ts"
import { createCommentsHandler } from "../src/runtime/handler.ts"
import { ada, createDatabase, grace, outcome } from "./harness.ts"

import type { OperationApp } from "@vite-hub/internal/operations"
import type { DefineCommentsOptions } from "../src/types.ts"
import type { InstallCommentsOptions } from "../src/install.ts"

const registry = createOperationRegistry([{ operations: commentsOperations }])
const page = { kind: "page", id: "/pricing" }
const png = btoa(String.fromCharCode(0x89, 0x50, 0x4E, 0x47))

afterEach(() => {
  installCommentsRuntime(() => { throw new Error("not installed") })
})

async function setup(options: DefineCommentsOptions = {}, install: Partial<InstallCommentsOptions> = {}) {
  const comments = defineComments({ authorize: () => true, ...options })
  installComments(comments, { database: await createDatabase(), ...install })
  return comments
}

function call(name: string, input: unknown, context: Partial<OperationApp> = {}) {
  return registry.call(name, input, { app: { access: { mode: "auth", sections: "all" }, user: ada, ...context }, caller: "http" }).then(outcome)
}

describe("attachments", () => {
  it("stores an upload with storeAttachment, and a message keeps its key without text", async () => {
    const storeAttachment = vi.fn(async (file: { name: string, type: string, size: number, data: Uint8Array }) => `drops/${file.name}`)
    await setup({ storeAttachment })
    const uploaded = await call("comments.upload", { name: "shot 1.png", type: "image/png", data: png, subject: page })
    expect(uploaded).toEqual({ ok: true, output: { key: "drops/shot-1.png", name: "shot-1.png", size: 4, type: "image/png" } })
    expect(storeAttachment).toHaveBeenCalledWith(expect.objectContaining({ data: new Uint8Array([0x89, 0x50, 0x4E, 0x47]) }), { user: ada, subject: page })
    const created = await call("comments.create", { subject: page, anchor: { kind: "page" }, body: "", attachments: ["drops/shot-1.png"] })
    expect(created).toMatchObject({ ok: true, output: { messages: [{ body: "", attachments: ["drops/shot-1.png"] }] } })
  })

  it("stores an upload in the Blob store by default", async () => {
    const put = vi.fn(async () => [undefined, {}] as const)
    await setup({}, { attachments: { put } })
    const uploaded = await call("comments.upload", { name: "notes.txt", type: "text/plain; charset=utf-8", data: btoa("hello") })
    expect(uploaded).toMatchObject({ ok: true, output: { key: expect.stringMatching(/^comments\/[\w-]+\/notes\.txt$/), type: "text/plain", size: 5 } })
    expect(put).toHaveBeenCalledWith(expect.stringMatching(/^comments\//), new TextEncoder().encode("hello"), { contentType: "text/plain" })
  })

  it.each(["private/payroll.txt", "comments/../private/payroll.txt", "comments/%2e%2e/private/payroll.txt"])("does not read an app Blob through a message reference: %s", async (key) => {
    const get = vi.fn(async () => [undefined, new Blob(["private contents"], { type: "text/plain" })] as const)
    const comments = await setup({}, { attachments: { put: vi.fn(), get } })
    await comments.create({ subject: page, body: "See attached", author: ada, attachments: [key] })
    expect(await call("comments.attachment", { key })).toMatchObject({ failure: { code: "COMMENTS_R0020", status: 404 }, ok: false })
    const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false }))
    expect((await app.fetch(new Request(`http://site.test/_vitehub/comments/attachments/${key}`))).status).toBe(404)
    expect(get).not.toHaveBeenCalled()
  })

  it.each(["operation", "HTTP"])("does not read an app Blob with a Comments-shaped key through %s", async (surface) => {
    const key = "comments/7d562079-28dd-4f92-920b-917357f74283/payroll.txt"
    const get = vi.fn(async (pathname: string) => [undefined, pathname === key ? new Blob(["private contents"], { type: "text/plain" }) : null] as const)
    const comments = await setup({}, { attachments: { put: vi.fn(), get } })
    await comments.create({ subject: page, body: "See attached", author: ada, attachments: [key] })
    if (surface === "operation") {
      expect(await call("comments.attachment", { key })).toMatchObject({ failure: { code: "COMMENTS_R0020", status: 404 }, ok: false })
    }
    else {
      const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false }))
      expect((await app.fetch(new Request(`http://site.test/_vitehub/comments/attachments/${key}`))).status).toBe(404)
    }
    expect(get).not.toHaveBeenCalledWith(key)
  })

  it("reads a default upload after runtime reinstallation, but not app files that replace it or share its directory", async () => {
    const files = new Map<string, Blob>()
    const install: InstallCommentsOptions = { database: await createDatabase(), attachments: {
      put: async (key, data, options) => {
        files.set(key, new Blob([data.slice()], { type: options.contentType }))
        return [undefined, {}]
      },
      get: async key => [undefined, files.get(key)],
    } }
    const comments = await setup({}, install)
    const uploaded = await call("comments.upload", { name: "notes.txt", type: "text/plain", data: btoa("hello") })
    expect(uploaded.ok).toBe(true)
    if (!uploaded.ok) throw new Error("Upload failed")
    const key = String(Reflect.get(Object(uploaded.output), "key"))
    await comments.create({ subject: page, body: "", author: ada, attachments: [key] })
    const restarted = defineComments({ authorize: () => true })
    installComments(restarted, install)
    expect(await call("comments.attachment", { key })).toMatchObject({ ok: true, output: { key, data: btoa("hello"), type: "text/plain" } })
    const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments: restarted, realtime: false }))
    const response = await app.fetch(new Request(`http://site.test/_vitehub/comments/attachments/${key}`))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("hello")

    const sibling = key.replace("notes.txt", "payroll.txt")
    files.set(sibling, new Blob(["private contents"], { type: "text/plain" }))
    await restarted.create({ subject: page, body: "", author: ada, attachments: [sibling] })
    expect(await call("comments.attachment", { key: sibling })).toMatchObject({ failure: { code: "COMMENTS_R0020", status: 404 }, ok: false })
    files.set(key, files.get(sibling)!)
    expect(await call("comments.attachment", { key })).toMatchObject({ failure: { code: "COMMENTS_R0020", status: 404 }, ok: false })
    expect((await app.fetch(new Request(`http://site.test/_vitehub/comments/attachments/${key}`))).status).toBe(404)
  })

  it("fails an upload when its ownership record cannot be saved and leaves the file unreadable", async () => {
    const files = new Map<string, Blob>()
    const comments = await setup({}, { attachments: {
      put: async (key, data, options) => {
        if (key.endsWith("/.upload.json")) return [new Error("Record write failed"), undefined]
        files.set(key, new Blob([data.slice()], { type: options.contentType }))
        return [undefined, {}]
      },
      get: async key => [undefined, files.get(key)],
    } })
    expect(await call("comments.upload", { name: "notes.txt", type: "text/plain", data: btoa("hello") })).toMatchObject({ ok: false })
    expect(files.size).toBe(1)
    const key = [...files.keys()][0]!
    await comments.create({ subject: page, body: "", author: ada, attachments: [key] })
    expect(await call("comments.attachment", { key })).toMatchObject({ failure: { code: "COMMENTS_R0020", status: 404 }, ok: false })
  })

  it("refuses files it cannot store, of other types, or over 5 MB", async () => {
    await setup()
    expect(await call("comments.upload", { name: "a.png", type: "image/png", data: png })).toMatchObject({ failure: { code: "COMMENTS_R0014", status: 501 }, ok: false })
    await setup({ storeAttachment: () => "key" })
    expect(await call("comments.upload", { name: "a.svg", type: "image/svg+xml", data: png })).toMatchObject({ failure: { code: "COMMENTS_R0017", status: 415 }, ok: false })
    expect(await call("comments.upload", { name: "a.png", type: "image/png", data: "not base64!" })).toMatchObject({ failure: { code: "COMMENTS_R0017" }, ok: false })
    const large = btoa("x".repeat(5 * 1024 * 1024 + 3))
    expect(await call("comments.upload", { name: "a.png", type: "image/png", data: large })).toMatchObject({ failure: { status: 413 }, ok: false })
  })

  it("needs text without attachments", async () => {
    await setup()
    expect(await call("comments.create", { subject: page, anchor: { kind: "page" }, body: " " })).toMatchObject({ failure: { code: "COMMENTS_R0005" }, ok: false })
  })
})

describe("people and mentions", () => {
  it("lets an explicit people option win, filtered by canMention", async () => {
    const team = [{ id: "ada", name: "Ada" }, { id: "grace", name: "Grace" }, { id: "lin", name: "Lin" }]
    const canMention = vi.fn(({ person }: { person: { id: string } }) => person.id !== "lin")
    await setup({ people: { search: query => team.filter(person => person.name.toLowerCase().includes(query)), byIds: ids => team.filter(person => ids.includes(person.id)) }, canMention })
    expect(await call("comments.users", { query: "a", limit: 10, subject: page })).toEqual({ ok: true, output: [] })
    expect(await call("comments.users", { query: "ra", subject: page })).toEqual({ ok: true, output: [{ id: "grace", name: "Grace" }] })
    expect(await call("comments.users", { query: "li", subject: page })).toEqual({ ok: true, output: [] })
    expect(canMention).toHaveBeenCalledWith(expect.objectContaining({ subject: page, user: ada }))
    expect(await call("comments.create", { subject: page, anchor: { kind: "page" }, body: "Hi @Lin", mentions: ["lin"] })).toMatchObject({ failure: { code: "COMMENTS_R0007" }, ok: false })
    expect(await call("comments.create", { subject: page, anchor: { kind: "page" }, body: "Hi @Grace", mentions: ["grace"] })).toMatchObject({ ok: true })
  })

  it("calls onMention once per message with the people and a link, and only for new mentions on edit", async () => {
    const onMention = vi.fn()
    const pending: Promise<unknown>[] = []
    const comments = await setup({ onMention, subjects: [defineCommentSubject({ kind: "doc", scope: id => `doc:${id}`, link: thread => `/docs/${thread.subject.id}?comment=${thread.n}` })] })
    await comments.create({ subject: page, body: "Earlier", author: grace })
    const created = await call("comments.create", { subject: { kind: "doc", id: "7" }, anchor: { kind: "page" }, body: "@Grace look", mentions: ["grace"] }, { waitUntil: task => { pending.push(task) } })
    await Promise.all(pending)
    expect(onMention).toHaveBeenCalledOnce()
    expect(onMention.mock.calls[0]![0]).toMatchObject({ users: [grace], link: "/docs/7?comment=1" })
    if (!created.ok) throw new Error(created.failure.why)
    const thread = created.output as { id: string, messages: Array<{ id: string }> }
    await call("comments.edit", { threadId: thread.id, messageId: thread.messages[0]!.id, body: "@Grace look again", mentions: ["grace"] }, { waitUntil: task => { pending.push(task) } })
    await Promise.all(pending)
    expect(onMention).toHaveBeenCalledOnce()
    await comments.flush()
  })
})

describe("guests through the operations", () => {
  it("lets a guest of the request write when the policy allows anonymous people, and never own a message", async () => {
    await setup({ authorize: ({ action }) => action !== "delete" })
    const request = new Request("https://example.com/", { headers: { "x-vitehub-comments-guest-id": "g1", "x-vitehub-comments-guest-name": "Lin" } })
    const created = await call("comments.create", { subject: page, anchor: { kind: "page" }, body: "Hi" }, { user: null, request })
    expect(created).toMatchObject({ ok: true, output: { author: { id: "guest:g1", name: "Lin", guest: true } } })
    if (!created.ok) throw new Error(created.failure.why)
    expect(await call("comments.delete", { threadId: (created.output as { id: string }).id }, { user: null, request })).toMatchObject({ failure: { status: 403 }, ok: false })
    expect(await call("comments.create", { subject: page, anchor: { kind: "page" }, body: "Hi" }, { user: null })).toMatchObject({ failure: { code: "COMMENTS_R0012" }, ok: false })
  })

  it("lets anonymous people in only on the development server without a policy", async () => {
    const comments = defineComments()
    installComments(comments, { database: await createDatabase() })
    await comments.create({ subject: page, body: "Hi", author: ada })
    expect(await call("comments.list", {}, { user: null })).toEqual({ ok: true, output: [] })
    expect(await call("comments.list", {}, { user: null, development: true })).toMatchObject({ ok: true, output: [{ subject: page }] })
    expect(await call("comments.list", {}, { user: grace })).toMatchObject({ ok: true, output: [{ subject: page }] })
  })
})
