// @vitest-environment happy-dom
import { H3 } from "h3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createRestTransport } from "../src/client.ts"
import { createCommentsHandler } from "../src/runtime/handler.ts"
import { anchor, createComments } from "./harness.ts"
import { commentsButton, pageTools, serveComments, startOverlay } from "./overlay-harness.ts"

const ada = { id: "ada", name: "Ada Lovelace" }
const origin = "http://site.test"

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, "", "/pricing")
  document.body.innerHTML = "<main><h1>Pricing</h1></main>"
})

afterEach(() => {
  for (const element of document.querySelectorAll("vitehub-comments, vitehub-pill")) element.remove()
  document.documentElement.className = ""
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("Comments handler and REST transport ETag", () => {
  it("returns weak ETag and 304 Not Modified on unchanged GET /threads, then refreshes on mutation", async () => {
    const comments = await createComments({ identify: () => ada, authorize: () => true })
    await comments.create({ page: "/pricing", anchor, body: "First thread", author: ada })
    const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false }))

    const statuses: number[] = []
    const wireBytes: number[] = []
    const sentIfNoneMatch: Array<string | null> = []
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(new URL(String(input), origin), init)
      if (request.method !== "GET") request.headers.set("origin", origin)
      sentIfNoneMatch.push(request.headers.get("if-none-match"))
      const response = await app.fetch(request)
      statuses.push(response.status)
      wireBytes.push(new Uint8Array(await response.clone().arrayBuffer()).byteLength)
      return response
    }) as typeof globalThis.fetch

    const transport = createRestTransport({ fetch })
    const subject = { kind: "page", id: "/pricing" }

    const first = await transport.list({ subject })
    expect(first).toHaveLength(1)
    expect(statuses[0]).toBe(200)
    expect(sentIfNoneMatch[0]).toBeNull()
    expect(wireBytes[0]).toBeGreaterThan(0)

    const second = await transport.list({ subject })
    expect(second).toHaveLength(1)
    expect(second[0]?.id).toBe(first[0]?.id)
    expect(statuses[1]).toBe(304)
    expect(sentIfNoneMatch[1]).toMatch(/^W\/"[0-9a-f]+"$/)
    expect(wireBytes[1]).toBe(0)

    await transport.create({ subject, anchor, body: "Second thread" })
    const third = await transport.list({ subject })
    expect(third).toHaveLength(2)
    expect(statuses.at(-1)).toBe(200)
    expect(sentIfNoneMatch.at(-1)).toBeNull()
  })
})

describe("Comments overlay visibility polling", () => {
  it("pauses 30s polling while document is hidden and refreshes immediately when visible", async () => {
    vi.useFakeTimers()
    let hidden = false
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden })
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") })

    const server = await serveComments({ identify: () => ada, authorize: () => true }, { realtime: false })
    const tools = pageTools()
    document.documentElement.append(tools.pill)
    await startOverlay(tools)
    await vi.waitFor(() => expect(commentsButton(tools.bar)).not.toBeNull())

    const threadReads = () => server.requests.filter(request => request.method === "GET" && request.path.includes("/threads")).length
    const afterStart = threadReads()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(threadReads()).toBe(afterStart + 1)

    hidden = true
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.advanceTimersByTimeAsync(90_000)
    expect(threadReads()).toBe(afterStart + 1)

    hidden = false
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.waitFor(() => expect(threadReads()).toBe(afterStart + 2))
  })
})
