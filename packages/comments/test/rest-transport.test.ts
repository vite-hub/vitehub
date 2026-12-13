import { H3 } from "h3"
import { describe, expect, it, vi } from "vitest"

import { createCommentsClient, createMemoryOutboxStore, createRestTransport } from "../src/client.ts"
import { defineCommentSubject } from "../src/index.ts"
import { createCommentsHandler } from "../src/runtime/handler.ts"
import { anchor, createComments } from "./harness.ts"

import type { CommentsUser, DefineCommentsOptions } from "../src/types.ts"

const origin = "http://site.test"

async function setup(options: DefineCommentsOptions = {}, attachments?: Map<string, Blob>) {
  const comments = await createComments({
    subjects: [defineCommentSubject({ kind: "drop", scope: id => `drop:${id}` })],
    identify: ({ event }) => {
      const token = event["~standard"].req.headers.get("x-share-token")
      return token === "ada" ? { id: "ada", name: "Ada" } : token === "ben" ? { id: "ben", name: "Ben" } : null
    },
    ...(attachments
      ? {
          storeAttachment: (file) => {
            const key = `files/${attachments.size + 1}/${file.name}`
            attachments.set(key, new Blob([file.data.slice()], { type: file.type }))
            return key
          },
          readAttachment: key => attachments.get(key) ?? null,
        }
      : {}),
    ...options,
  })
  const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false }))
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input), origin), init)
    if (request.method !== "GET") request.headers.set("origin", origin)
    return await app.fetch(request)
  }) as typeof globalThis.fetch
  const as = (token: string | undefined, guest?: { id: string, name: string }) => createRestTransport({
    fetch,
    headers: (): HeadersInit => (token ? { "x-share-token": token } : {}),
    ...(guest ? { guest } : {}),
  })
  return { comments, as, app }
}

describe("createRestTransport", () => {
  it("runs every transport method against the Comments API, on an app subject", async () => {
    const { as } = await setup()
    const ada = as("ada")
    const ben = as("ben")
    const subject = { kind: "drop", id: "42" }
    const created = await ada.create({ subject, anchor: { kind: "page" }, body: "Hello @Ben", mentions: [] })
    expect(created).toMatchObject({ subject, scope: "drop:42", n: 1, author: { id: "ada", name: "Ada" }, messages: [{ body: "Hello @Ben" }] })

    const replied = await ben.reply({ threadId: created.id, body: "Hi @Ada", mentions: ["ada"] })
    expect(replied.messages).toHaveLength(2)
    expect(replied.messages[1]).toMatchObject({ author: { id: "ben" }, mentions: ["ada"] })

    const edited = await ben.edit({ threadId: created.id, messageId: replied.messages[1]!.id, body: "Hi again" })
    expect(edited.messages[1]).toMatchObject({ body: "Hi again", mentions: [] })
    await expect(ada.edit({ threadId: created.id, messageId: replied.messages[1]!.id, body: "Not mine" })).rejects.toMatchObject({ code: "COMMENTS_FORBIDDEN", status: 403 })

    expect((await ada.list({ subject })).map(thread => thread.id)).toEqual([created.id])
    expect(await ada.list({ subject: { kind: "drop", id: "7" } })).toEqual([])
    expect(await ada.get({ threadId: created.id })).toMatchObject({ id: created.id })
    expect(await ada.get({ scope: "drop:42", n: 1 })).toMatchObject({ id: created.id })
    expect(await ada.get({ threadId: "thread_missing" })).toBeNull()

    expect(await ada.users({ query: "Be", threadId: created.id })).toEqual([{ id: "ben", name: "Ben" }])
    expect(await ada.resolve({ threadId: created.id })).toMatchObject({ status: "resolved", resolvedBy: { id: "ada" } })
    expect(await ada.reopen({ threadId: created.id })).toMatchObject({ status: "open" })

    const afterDelete = await ben.delete({ threadId: created.id, messageId: replied.messages[1]!.id })
    expect(afterDelete?.messages).toHaveLength(1)
    expect(await ada.delete({ threadId: created.id })).toBeNull()
    expect(await ada.list({ subject })).toEqual([])
  })

  it("binds queued creates and uploads to the author of each request", async () => {
    const files = new Map<string, Blob>()
    const { as } = await setup({}, files)
    const subject = { kind: "drop", id: "42" }
    const draft = { subject, anchor: { kind: "page" } as const, body: "Saved offline", requestId: "saved" }
    const outbox = { account: "ada", uploaded: vi.fn(async () => {}) }
    const screenshot = new File(["image"], "shot.png", { type: "image/png" })
    await expect(as("ben").create({ ...draft, outbox, files: [screenshot] })).rejects.toMatchObject({ code: "COMMENTS_OUTBOX_ACCOUNT_CHANGED", status: 401 })
    expect(files.size).toBe(0)
    await expect(as("ben").create({ ...draft, outbox })).rejects.toMatchObject({ code: "COMMENTS_OUTBOX_ACCOUNT_CHANGED", status: 401 })
    const created = await as("ada").create({ ...draft, outbox, files: [screenshot] })
    expect(created.author.id).toBe("ada")
    expect(outbox.uploaded).toHaveBeenCalledWith(created.messages[0]?.attachments[0])
    expect(files.size).toBe(1)
  })

  it("resumes a guest's saved upload and reconciles a lost reply through REST", async () => {
    const files = new Map<string, Blob>()
    const { as } = await setup({ authorize: () => true, rateLimit: { limit: 1, window: "1m" } }, files)
    const rest = as(undefined, { id: "7", name: "Visitor" })
    const reply = vi.fn(rest.reply).mockImplementationOnce(async (input) => {
      await rest.reply(input)
      throw new TypeError("Lost response")
    })
    const subject = { kind: "drop", id: "42" }
    const store = createMemoryOutboxStore()
    const client = () => createCommentsClient({
      transport: { ...rest, reply },
      query: { subject },
      outbox: {
        account: "guest:7",
        store,
        environment: {
          isOnline: () => true,
          isVisible: () => true,
          listen: () => () => {},
          lock: (_name, task) => task(),
          lead(_name, task) {
            const controller = new AbortController()
            void task(controller.signal)
            return () => controller.abort()
          },
          receive: () => () => {},
          post: () => {},
          schedule: () => () => {},
          random: () => 0,
        },
      },
    })
    let now = Date.now()
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    const first = client()
    try {
      const screenshot = new File(["image"], "shot.png", { type: "image/png" })
      await first.create({ subject, anchor, body: "Screenshot", files: [screenshot] })
      await vi.waitFor(() => expect(first.outbox.entries[0]?.error?.status).toBe(429))
      expect(files.size).toBe(1)

      now += 60_000
      const reloaded = client()
      await reloaded.outbox.retry()
      await vi.waitFor(() => expect(reloaded.threads[0]?.messages[0]?.attachments).toEqual(["files/1/shot.png"]))
      expect(files.size).toBe(1)
      const threadId = reloaded.threads[0]!.id

      now += 60_000
      await reloaded.reply({ threadId, body: "Follow-up" })
      await vi.waitFor(() => expect(reloaded.outbox.entries[0]?.error?.status).toBe(0))
      expect((await reloaded.refresh())[0]?.messages.map(message => message.body)).toEqual(["Screenshot", "Follow-up"])
      await reloaded.outbox.retry()
      await vi.waitFor(() => expect(reloaded.outbox.entries).toHaveLength(0))
      expect(reply).toHaveBeenCalledTimes(2)
      expect((await rest.get({ threadId }))?.messages).toHaveLength(2)
    } finally {
      clock.mockRestore()
    }
  })

  it("keeps a new reply on the newer side of the REST page cursor", async () => {
    const { as } = await setup()
    const transport = as("ada")
    const subject = { kind: "drop", id: "42" }
    const thread = await transport.create({ subject, anchor, body: "First page" })
    const before = { id: thread.id, updatedAt: thread.updatedAt }
    const client = createCommentsClient({ transport, query: { subject, before } })
    expect(await client.refresh()).toEqual([])
    await client.reply({ threadId: thread.id, body: "New activity" })
    expect(await transport.list(client.query)).toEqual([])
    expect(client.threads).toEqual([])
  })

  it("paginates beyond the first 200 page threads", async () => {
    const { comments, as } = await setup()
    const subject = { kind: "page", id: "/many" }
    for (let index = 0; index < 205; index++) await comments.create({ subject, body: `Thread ${index}`, author: { id: "ada" } })
    const transport = as("ada")
    const first = await transport.list({ subject, limit: 200 })
    expect(first).toHaveLength(200)
    const last = first.at(-1)!
    const second = await transport.list({ subject, limit: 200, before: { id: last.id, updatedAt: last.updatedAt } })
    expect(second).toHaveLength(5)
    expect(new Set([...first, ...second].map(thread => thread.id)).size).toBe(205)
  })

  it("honours authorize for the user of each request", async () => {
    const { as } = await setup({ authorize: ({ user, action }) => action === "read" || user?.id === "ada" })
    const created = await as("ada").create({ subject: { kind: "drop", id: "1" }, anchor: { kind: "page" }, body: "Mine" })
    await expect(as("ben").reply({ threadId: created.id, body: "No" })).rejects.toMatchObject({ code: "COMMENTS_FORBIDDEN", status: 403 })
    await expect(as("ben").resolve({ threadId: created.id })).rejects.toMatchObject({ code: "COMMENTS_FORBIDDEN" })
    expect(await as("ben").list({ subject: { kind: "drop", id: "1" } })).toHaveLength(1)
  })

  it("lets a guest write with the guest headers when the policy lets anonymous people in, and never as a person", async () => {
    const { as } = await setup({ authorize: ({ action }) => action !== "delete" })
    const guest = as(undefined, { id: "7", name: "Visitor" })
    const created = await guest.create({ subject: { kind: "page", id: "/pricing" }, anchor, body: "From a share link" })
    expect(created.author).toEqual({ id: "guest:7", name: "Visitor", guest: true })
    await expect(guest.delete({ threadId: created.id })).rejects.toMatchObject({ code: "COMMENTS_FORBIDDEN" })
    await expect(as(undefined).reply({ threadId: created.id, body: "Who?" })).rejects.toMatchObject({ code: "COMMENTS_FORBIDDEN" })
  })

  it("keeps a client fresh through the transport", async () => {
    const { as } = await setup()
    const transport = as("ada")
    const user: CommentsUser = { id: "ada", name: "Ada" }
    const client = createCommentsClient({ transport, user, query: { subject: { kind: "drop", id: "9" } } })
    await client.create({ subject: { kind: "drop", id: "9" }, anchor: { kind: "page" }, body: "Through the client" })
    await client.refresh()
    expect(client.threads.map(thread => thread.messages[0]?.body)).toEqual(["Through the client"])
  })

  it("uploads a file, and serves it to readers of its thread with safe headers", async () => {
    const files = new Map<string, Blob>()
    const { as, app } = await setup({ authorize: ({ user, thread }) => !thread || thread.author.id === user?.id }, files)
    const ada = as("ada")
    const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])
    const stored = await ada.upload({ name: "shot.png", type: "image/png", data: Buffer.from(png).toString("base64"), subject: { kind: "drop", id: "1" } })
    expect(stored).toEqual({ key: "files/1/shot.png", name: "shot.png", type: "image/png", size: 7 })
    const url = ada.attachmentUrl(stored.key)
    expect(url).toBe("/_vitehub/comments/attachments/files/1/shot.png")

    const read = (token: string, path = url) => app.fetch(new Request(`${origin}${path}`, { headers: { "x-share-token": token } }))
    expect((await read("ada")).status).toBe(404)
    await ada.create({ subject: { kind: "drop", id: "1" }, anchor: { kind: "page" }, body: "", attachments: [stored.key] })

    const response = await read("ada")
    expect(response.status).toBe(200)
    expect(Object.fromEntries(["content-type", "content-disposition", "x-content-type-options", "content-security-policy"].map(name => [name, response.headers.get(name)]))).toEqual({
      "content-type": "image/png",
      "content-disposition": "inline; filename*=UTF-8''shot.png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    })
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png)
    const denied = await read("ben")
    expect(denied.status).toBe(404)
    expect(await denied.json()).toMatchObject({ error: { code: "COMMENTS_R0020" } })
  })

  it("reads an attachment beyond a full page of denied message references", async () => {
    const key = "files/shared.txt"
    const files = new Map([[key, new Blob(["Shared file"], { type: "text/plain" })]])
    const { comments, app } = await setup({ authorize: ({ thread }) => !thread || thread.subject.id === "/public" }, files)
    let sequence = 0
    const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`)
    try {
      const author = { id: "ada", name: "Ada" }
      const [, denied] = await comments.create({ page: "/private", anchor, body: "Private", attachments: [key], author })
      for (let index = 0; index < 205; index++) await comments.reply(denied!.id, { body: "Private reference", attachments: [key], author })
      const read = () => app.fetch(new Request(`${origin}/_vitehub/comments/attachments/${key}`, { headers: { "x-share-token": "ada" } }))
      expect((await read()).status).toBe(404)
      await comments.create({ page: "/public", anchor, body: "Readable reference", attachments: [key], author })
      const response = await read()
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("Shared file")
    }
    finally {
      uuid.mockRestore()
    }
  })

  it("serves a stored type that Comments does not attach, such as SVG from the app's hook, as a download", async () => {
    const files = new Map<string, Blob>([["files/evil.svg", new Blob(["<svg onload=alert(1)>"], { type: "image/svg+xml" })]])
    const { as, app } = await setup({}, files)
    await as("ada").create({ subject: { kind: "drop", id: "1" }, anchor: { kind: "page" }, body: "See", attachments: ["files/evil.svg"] })
    const response = await app.fetch(new Request(`${origin}/_vitehub/comments/attachments/files/evil.svg`, { headers: { "x-share-token": "ada" } }))
    expect(response.headers.get("content-type")).toBe("application/octet-stream")
    expect(response.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''evil.svg")
  })
})
