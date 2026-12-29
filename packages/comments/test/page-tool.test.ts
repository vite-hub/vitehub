// @vitest-environment happy-dom
import { loadViteHubPageTools, stopViteHubPageTools } from "@vite-hub/internal/runtime/page-tools-loader"
import { connectRealtimeRoom } from "@vite-hub/realtime/client"
import { commentIconPath } from "@vite-hub/ui/comments"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@vite-hub/realtime/client", () => ({
  connectRealtimeRoom: vi.fn(() => ({ onUpdate: vi.fn(), onChange: vi.fn(), onNotice: vi.fn(), destroy: vi.fn(), people: () => [], states: () => [] })),
}))

const tool = { id: "comments", label: "Comments", icon: "i-vitehub-comments", hotkey: "c", script: "/overlay.js" }

function site(can: { read: boolean, comment: boolean }, realtime = false) {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const path = new URL(String(input), location.href).pathname
    if (path === "/_vitehub/page/tools") return Response.json({ tools: [tool] })
    if (path === "/_vitehub/comments/session") {
      return Response.json({ data: { user: { id: "ada", name: "Ada Lovelace" }, can: { ...can, resolve: can.comment }, realtime, content: false } })
    }
    if (path.startsWith("/_vitehub/comments/threads")) return Response.json({ data: [] })
    return Response.json({ error: { code: "NOT_FOUND", why: `No route ${path}.` } }, { status: 404 })
  }))
}

async function start() {
  await loadViteHubPageTools({ load: () => import("../src/overlay/index.ts") })
  const pill = document.querySelector("vitehub-pill")!
  const bar = pill.querySelector<HTMLElement>("vitehub-actions")!
  const segment = pill.querySelector<HTMLElement>("vitehub-tool[slot=comments]")!
  return { pill, bar, segment }
}

const comment = (bar: HTMLElement) => bar.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="comments.comments"]')

beforeEach(() => {
  vi.clearAllMocks()
  history.replaceState(null, "", "/?vitehub")
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(async () => {
  document.querySelector("vitehub-pill")?.querySelector("vitehub-account")?.shadowRoot?.querySelector<HTMLButtonElement>("button[data-turn-off]")?.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  stopViteHubPageTools()
  for (const element of document.querySelectorAll("vitehub-pill, vitehub-comments, vitehub-tools-off")) element.remove()
  localStorage.removeItem("vitehub-tools-off")
  localStorage.removeItem("vitehub-pill-layout")
  document.documentElement.className = ""
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the Comments page tool", () => {
  it.each([
    ["session", "exit"],
    ["threads", "exit"],
    ["session", "disconnect"],
    ["threads", "disconnect"],
  ])("stops startup after %s is pending and the overlay receives %s", async (stage, action) => {
    site({ read: true, comment: true }, true)
    const serve = fetch
    let respond!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { respond = resolve })
    const request = vi.fn((input: string, init?: RequestInit) => {
      if (!input.startsWith(`/_vitehub/comments/${stage}`)) return serve(input)
      if (stage === "session" || !init?.signal) return pending
      return new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
        void pending.then(resolve)
      })
    })
    vi.stubGlobal("fetch", request)
    const originalPush = history.pushState
    const originalReplace = history.replaceState
    const { pill, bar, segment } = await start()
    await vi.waitFor(() => expect(request.mock.calls.some(([path]) => path.startsWith(`/_vitehub/comments/${stage}`))).toBe(true))
    if (stage === "threads") await vi.waitFor(() => expect(comment(bar)).toBeTruthy())
    if (action === "exit") pill.querySelector("vitehub-account")!.shadowRoot!.querySelector<HTMLButtonElement>("button[data-turn-off]")!.click()
    else document.querySelector("vitehub-comments")!.remove()
    await new Promise(resolve => setTimeout(resolve, 0))
    const threads = () => request.mock.calls.filter(([path]) => path.startsWith("/_vitehub/comments/threads"))
    expect(threads()).toHaveLength(1)
    expect(threads()[0]?.[1]?.signal?.aborted).toBe(true)

    const documentListeners = vi.spyOn(document, "addEventListener")
    const windowListeners = vi.spyOn(window, "addEventListener")
    const resize = vi.spyOn(ResizeObserver.prototype, "observe")
    const mutations = vi.spyOn(MutationObserver.prototype, "observe")
    const poll = vi.spyOn(globalThis, "setInterval")
    respond(stage === "session"
      ? Response.json({ data: { user: { id: "ada", name: "Ada" }, can: { read: true, comment: true, resolve: true }, realtime: true, content: false } })
      : Response.json({ data: [] }))
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(history.pushState).toBe(originalPush)
    expect(history.replaceState).toBe(originalReplace)
    expect(documentListeners).not.toHaveBeenCalled()
    expect(windowListeners).not.toHaveBeenCalled()
    expect(resize).not.toHaveBeenCalled()
    expect(mutations).not.toHaveBeenCalled()
    expect(poll).not.toHaveBeenCalled()
    expect(connectRealtimeRoom).not.toHaveBeenCalled()
    expect(document.querySelector("vitehub-comments")).toBeNull()
    expect(threads()).toHaveLength(1)
    if (stage === "session") expect(segment.hidden).toBe(true)
    expect(comment(bar)).toBeNull()
  })

  it("keeps the launch button's place, busy, until the session answers, so the pill does not shrink first", async () => {
    site({ read: true, comment: true })
    const serve = fetch
    let respond!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { respond = resolve })
    vi.stubGlobal("fetch", vi.fn((input: string) => new URL(String(input), location.href).pathname === "/_vitehub/comments/session" ? pending : serve(input)))
    const { bar, segment } = await start()
    await vi.waitFor(() => expect(document.querySelector("vitehub-comments")).not.toBeNull())
    const placeholder = segment.shadowRoot!.querySelector<HTMLButtonElement>("button")!
    expect(segment.hidden).toBe(false)
    expect(placeholder.querySelector("svg path")?.getAttribute("d")).toBe(commentIconPath())
    expect([placeholder.textContent, placeholder.disabled, placeholder.getAttribute("aria-busy")]).toEqual(["Comments", true, "true"])
    respond(Response.json({ data: { user: { id: "ada", name: "Ada" }, can: { read: true, comment: true, resolve: true }, realtime: false, content: false } }))
    await vi.waitFor(() => expect(comment(bar)).toBeTruthy())
    expect(segment.shadowRoot!.querySelector("button[aria-busy]")).toBeNull()
  })

  it("draws Comments in the shared actions bar, without its own exit button", async () => {
    site({ read: true, comment: true })
    const { pill, bar, segment } = await start()
    await vi.waitFor(() => expect(comment(bar)).toBeTruthy())
    expect(bar.hidden).toBe(false)
    expect(comment(bar)!.closest("[role=group]")!.getAttribute("aria-label")).toBe("Comments")
    expect(segment.shadowRoot!.querySelector("button")).toBeNull()
    expect(bar.shadowRoot!.querySelector("[aria-label=\"Leave comment mode\"]")).toBeNull()
    const overlay = document.querySelector("vitehub-comments")!
    expect(overlay.shadowRoot!.querySelector(".toolbar")).toBeNull()
    expect(pill.contains(overlay)).toBe(false)
  })

  it("enters comment mode with C and with its button", async () => {
    site({ read: true, comment: true })
    localStorage.setItem("vitehub-pill-layout", JSON.stringify({ named: { "comments.comments": false } }))
    const { bar } = await start()
    await vi.waitFor(() => expect(comment(bar)).toBeTruthy())
    const trigger = comment(bar)!
    expect(trigger.closest("[data-icon-only]")).not.toBeNull()
    expect(trigger.getAttribute("aria-label")).toBe("Comments")
    expect(trigger.hasAttribute("data-comment-trigger")).toBe(true)
    expect(trigger.querySelector("svg path")?.getAttribute("d")).toBe(commentIconPath())
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "c" }))
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(true)
    await vi.waitFor(() => expect(comment(bar)!.getAttribute("aria-pressed")).toBe("true"))
    expect(comment(bar)).toBe(trigger)
    expect(trigger.querySelector("svg")).toBeNull()
    expect(trigger.previousElementSibling?.getAttribute("aria-label")).toBe("Hide comments")
    comment(bar)!.click()
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
  })

  it("leaves comment mode and removes the overlay when the pill turns the page tools off", async () => {
    site({ read: true, comment: true })
    const { pill, bar } = await start()
    await vi.waitFor(() => expect(comment(bar)).toBeTruthy())
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "c" }))
    pill.querySelector("vitehub-account")!.shadowRoot!.querySelector<HTMLButtonElement>("button[data-turn-off]")!.click()
    expect(document.querySelector("vitehub-comments")).toBeNull()
    expect(document.documentElement.classList.contains("vitehub-comment-mode")).toBe(false)
    expect(location.search).toBe("")
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(document.querySelector("vitehub-pill")).toBeNull()
  })

  it("keeps its segment hidden when the Comments session does not allow reading", async () => {
    site({ read: false, comment: false })
    const { bar, segment } = await start()
    await vi.waitFor(() => expect(segment.hidden).toBe(true))
    expect(bar.hidden).toBe(true)
    expect(document.querySelector("vitehub-comments")!.shadowRoot!.querySelector(".toast")).toBeNull()
  })
})
