// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { commentsButton, pageTools, serveComments, startOverlay } from "./overlay-harness.ts"

import type { CommentsHandlerOptions } from "../src/runtime/handler.ts"

const room = vi.hoisted(() => ({
  notice: undefined as ((body: unknown) => void) | undefined,
  noticeStatus: undefined as ("connected" | "connecting" | "disconnected") | undefined,
  noticeUpdate: undefined as (() => void) | undefined,
  people: [] as { id: string, name: string, color: string, clientId: number }[],
  status: undefined as ("connected" | "connecting" | "disconnected") | undefined,
  update: undefined as (() => void) | undefined,
}))

vi.mock("@vite-hub/realtime/client", () => ({
  connectRealtimeRoom: vi.fn((definition: string) => ({
    states: () => new Map(),
    people: () => room.people,
    status: () => definition === "comments-notices" ? room.noticeStatus : room.status,
    onUpdate: (listener: () => void) => {
      if (definition === "comments-notices") room.noticeUpdate = listener
      else room.update = listener
      queueMicrotask(listener)
    },
    onChange: vi.fn(),
    onNotice: (listener: (body: unknown) => void) => {
      room.notice = listener
    },
    notify: vi.fn(),
    setLocal: vi.fn(),
    destroy: vi.fn(),
  })),
}))

const ada = { id: "ada", name: "Ada Lovelace" }

beforeEach(() => {
  room.status = undefined
  room.update = undefined
  room.notice = undefined
  room.noticeStatus = undefined
  room.noticeUpdate = undefined
  localStorage.clear()
  history.replaceState(null, "", "/pricing")
  document.body.innerHTML = "<main><h1>Pricing</h1></main>"
  room.people = [
    { id: "ada", name: "Ada Lovelace", color: "#2563eb", clientId: 1 },
    { id: "ada", name: "Ada Lovelace", color: "#2563eb", clientId: 2 },
    { id: "grace", name: "Grace Hopper", color: "#db2777", clientId: 3 },
    { id: "grace", name: "Grace Hopper", color: "#db2777", clientId: 4 },
  ]
})

afterEach(() => {
  for (const element of document.querySelectorAll("vitehub-comments, vitehub-pill")) element.remove()
  document.documentElement.className = ""
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function signedIn(handler: Partial<Omit<CommentsHandlerOptions, "comments">> = {}) {
  await serveComments({ identify: () => ada, authorize: () => true }, { realtime: true, ...handler })
  const tools = pageTools()
  await startOverlay(tools)
  await vi.waitFor(() => expect(commentsButton(tools.bar)).not.toBeNull())
  await vi.waitFor(() => expect(room.update).toBeDefined())
  return tools.bar
}

const faces = (bar: HTMLElement) => bar.shadowRoot!.querySelector(".people")

describe("the toolbar's faces", () => {
  it("leave out the person themselves without a GitHub sign-in, and show each other person once", async () => {
    const bar = await signedIn()
    await vi.waitFor(() => expect(faces(bar)).not.toBeNull())
    const avatars = [...faces(bar)!.querySelectorAll(".avatar")]
    expect(avatars.map(avatar => avatar.getAttribute("title"))).toEqual(["Grace Hopper · 2 tabs"])
    expect(faces(bar)!.getAttribute("aria-label")).toBe("1 other person on this page")
  })

  it("name a person with one tab without a tab count", async () => {
    room.people = room.people.slice(0, 3)
    const bar = await signedIn()
    await vi.waitFor(() => expect(faces(bar)?.querySelector(".avatar")?.getAttribute("title")).toBe("Grace Hopper"))
  })

  it("stay out of the toolbar with `presence: false`", async () => {
    const bar = await signedIn({ presence: false })
    room.update!()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(faces(bar)).toBeNull()
  })
})

describe("a server write", () => {
  it("reaches a joined page through a room notice", async () => {
    const server = await serveComments({ identify: () => ada, authorize: () => true }, { realtime: true })
    const tools = pageTools()
    document.documentElement.append(tools.pill)
    await startOverlay(tools)
    await vi.waitFor(() => expect(room.notice).toBeDefined())
    const reads = () => server.requests.filter(request => request.path.includes("/threads?")).length
    const before = reads()
    await server.comments.create({ page: "/pricing", anchor: { kind: "element", selector: "h1", x: 500, y: 500 }, body: "From the MCP", author: ada })
    expect(commentsButton(tools.bar)?.textContent).toBe("Comments")
    room.notice!({ type: "comments" })
    room.notice!({ type: "comments" })
    await vi.waitFor(() => expect(reads()).toBe(before + 1))
    await vi.waitFor(() => expect(commentsButton(tools.bar)?.getAttribute("aria-label")).toBe("Comments, 1 open"))
  })

  it("catches up on writes before the notice socket first connects", async () => {
    room.status = "connected"
    room.noticeStatus = "connecting"
    const server = await serveComments({ identify: () => ada, authorize: () => true }, { realtime: true })
    const tools = pageTools()
    document.documentElement.append(tools.pill)
    await startOverlay(tools)
    await vi.waitFor(() => expect(room.noticeUpdate).toBeDefined())
    expect(commentsButton(tools.bar)?.textContent).toBe("Comments")

    await server.comments.create({ page: "/pricing", anchor: { kind: "element", selector: "h1", x: 500, y: 500 }, body: "Before the socket opened", author: ada })
    room.noticeStatus = "connected"
    room.noticeUpdate!()

    await vi.waitFor(() => expect(commentsButton(tools.bar)?.getAttribute("aria-label")).toBe("Comments, 1 open"))
  })

  it("skips 30s HTTP polling while Realtime WebSocket is connected and refreshes on reconnect", async () => {
    vi.useFakeTimers()
    room.status = "connected"
    room.noticeStatus = "connected"
    const server = await serveComments({ identify: () => ada, authorize: () => true }, { realtime: true })
    const tools = pageTools()
    document.documentElement.append(tools.pill)
    await startOverlay(tools)
    await vi.waitFor(() => expect(room.noticeUpdate).toBeDefined())
    await vi.advanceTimersByTimeAsync(150)
    const reads = () => server.requests.filter(request => request.method === "GET" && request.path.includes("/threads")).length
    const before = reads()

    await vi.advanceTimersByTimeAsync(90_000)
    expect(reads()).toBe(before)

    room.status = "disconnected"
    room.update!()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads()).toBe(before + 1)

    room.status = "connected"
    room.update!()
    await vi.advanceTimersByTimeAsync(150)
    expect(reads()).toBe(before + 2)

    await vi.advanceTimersByTimeAsync(90_000)
    expect(reads()).toBe(before + 2)

    room.noticeStatus = "disconnected"
    room.noticeUpdate?.()
    room.noticeStatus = "connected"
    room.noticeUpdate?.()
    await vi.advanceTimersByTimeAsync(150)
    expect(reads()).toBe(before + 3)
  })
})
