// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { pageTools, serveComments, startOverlay } from "./overlay-harness.ts"

import type { CommentsUser } from "../src/types.ts"

vi.mock("@vite-hub/realtime/client", () => ({
  connectRealtimeRoom: vi.fn(() => ({ states: () => new Map(), people: () => [], onUpdate: vi.fn(), onChange: vi.fn(), onNotice: vi.fn(), notify: vi.fn(), setLocal: vi.fn(), destroy: vi.fn() })),
}))

const ada = { id: "ada", name: "Ada Lovelace" }
const note = "A note on the whole page"

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, "", "/pricing")
  document.body.innerHTML = "<main><h1>Pricing</h1></main>"
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 200, 40))
})

afterEach(() => {
  for (const element of document.querySelectorAll("vitehub-comments, vitehub-pill")) element.remove()
  document.documentElement.className = ""
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function siteWithHeldAnswers(user: CommentsUser | null, options: Parameters<typeof serveComments>[0] = {}, answer?: (path: string) => Response | undefined) {
  const server = await serveComments({ identify: () => user, ...options })
  await server.comments.create({ page: "/pricing", anchor: { kind: "page" }, body: note, author: ada })
  const sent: string[] = []
  let answered = 0
  let release = () => {}
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), location.href)
    sent.push(`${url.pathname}${url.search}`)
    await opened
    answered++
    return answer?.(url.pathname) ?? await server.fetch(input, init)
  })
  const tools = pageTools()
  const { shadow } = await startOverlay(tools)
  return {
    ...tools,
    shadow,
    sent,
    answered: () => answered,
    threadRequests: () => sent.filter(path => path.startsWith("/_vitehub/comments/threads?")),
    release,
  }
}

async function bothInFlight(site: Awaited<ReturnType<typeof siteWithHeldAnswers>>) {
  await vi.waitFor(() => expect(site.sent).toEqual(expect.arrayContaining([
    expect.stringMatching(/^\/_vitehub\/comments\/session\?page=%2Fpricing$/),
    expect.stringMatching(/^\/_vitehub\/comments\/threads\?page=%2Fpricing&/),
  ])))
  expect(site.answered()).toBe(0)
}

const islandState = (shadow: ShadowRoot) => shadow.querySelector('[data-slot="comment-page-island"]')?.getAttribute("data-state")

it("asks for the session and the page's threads together, and lists the threads once", async () => {
  const site = await siteWithHeldAnswers(ada)
  await bothInFlight(site)
  site.release()
  await vi.waitFor(() => expect(islandState(site.shadow)).toBe("count"))
  expect(site.threadRequests()).toHaveLength(1)
})

it("shows no thread to a reader that the session refuses", async () => {
  const site = await siteWithHeldAnswers(null, { authorize: ({ user }) => Boolean(user) })
  await bothInFlight(site)
  site.release()
  await vi.waitFor(() => expect(site.bar.hidden).toBe(true))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(site.shadow.innerHTML).not.toContain(note)
  expect(site.shadow.querySelector("[data-thread-id]")).toBeNull()
  expect(site.threadRequests()).toHaveLength(1)
})

it("shows no thread from a threads answer when the session refuses", async () => {
  const [, threads] = await (await serveComments({ identify: () => ada })).comments.create({ page: "/pricing", anchor: { kind: "page" }, body: note, author: ada })
  const site = await siteWithHeldAnswers(null, { authorize: ({ user }) => Boolean(user) }, path => path.endsWith("/threads") ? Response.json({ data: [threads], people: [] }) : undefined)
  await bothInFlight(site)
  site.release()
  await vi.waitFor(() => expect(site.bar.hidden).toBe(true))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(site.shadow.innerHTML).not.toContain(note)
  expect(site.shadow.querySelector("[data-thread-id]")).toBeNull()
})
