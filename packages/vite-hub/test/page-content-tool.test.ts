// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { contentDraftCheckEvent, contentDraftHoldAttribute, contentDraftSessionKey } from "@vite-hub/internal/runtime/page-tools-shared"

import start from "../src/page/content.ts"

import type { ViteHubPageToolContext } from "@vite-hub/internal/runtime/page-tools-loader"

const page = "https://app.example.com/blog/hello"
const script = "https://console.example.com/page/1/content-tool.js"
const draftUrl = "https://console.example.com/open?project=https%3A%2F%2Fapp.example.com&path=%2Fcontent%2Fposts%2Fhello%3Fdraft"
const consoleMethods = ["debug", "error", "info", "log", "warn"] as const

function open(search: string) {
  const assign = vi.fn()
  vi.stubGlobal("location", { href: `${page}${search}`, origin: "https://app.example.com", pathname: "/blog/hello", search, assign })
  return assign
}

const stops: AbortController[] = []

function context(given: Partial<ViteHubPageToolContext> = {}) {
  const stop = new AbortController()
  stops.push(stop)
  const bar = document.createElement("vitehub-tool")
  document.body.append(bar)
  const notice = vi.fn()
  const value: ViteHubPageToolContext = {
    tool: { id: "content", label: "Content", icon: "i-lucide-file-pen-line", script: "/content-tool.js" },
    bar,
    signal: stop.signal,
    open: false,
    linked: false,
    createWindow: () => { throw new Error("The Content tool opens no window.") },
    createTab: () => { throw new Error("The Content tool draws no tab.") },
    notice,
    openTool: async () => false,
    actions: vi.fn(),
    menu: () => {},
    onOpen: () => {},
    beforeExit: () => {},
    exit: () => {},
    ...given,
  }
  return { bar, notice, value }
}

function withoutActions(value: ViteHubPageToolContext) {
  const { actions: _actions, ...older } = value
  return older
}

function views(bar: HTMLElement) {
  const group = bar.shadowRoot!.querySelector("[role=group]")!
  const buttons = [...group.querySelectorAll("button")]
  return {
    label: group.getAttribute("aria-label"),
    buttons,
    state: buttons.map(button => [button.textContent, button.getAttribute("aria-pressed"), button.hasAttribute("data-chosen"), button.querySelector("i") !== null]),
  }
}

beforeEach(() => {
  document.body.innerHTML = `<h1 data-content-field="posts:hello#title">Hello</h1>`
  sessionStorage.clear()
})

afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the Draft action of the Content tool", () => {
  it("reopens the Content tool on each saved draft without putting its token in the URL", async () => {
    vi.useFakeTimers()
    const search = "?lang=en&vitehub-content-preview="
    const session = { token: "frame-token", etag: "first", collection: "posts", id: "hello" }
    sessionStorage.setItem(contentDraftSessionKey, JSON.stringify(session))
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204, headers: { etag: "second" } }))
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { etag: "third" } }))
    vi.stubGlobal("fetch", fetch)
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {})
    for (const [index, etag] of ["first", "second"].entries()) {
      open(search)
      start(context().value, script)
      await vi.advanceTimersByTimeAsync(3000)
      expect(fetch).toHaveBeenNthCalledWith(index + 1, `${page}${search}`, expect.objectContaining({ headers: { "if-none-match": etag } }))
      const form = document.forms[index]!
      expect(form.action).toBe(`${page}${search}&vitehub=content`)
      expect(new FormData(form).get("vitehub-content-preview")).toBe(JSON.stringify({ token: session.token }))
    }
    open("?vitehub-content-published=")
    start(context().value, script)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("holds its checks while the editor window is open, and checks at once when the window asks", async () => {
    vi.useFakeTimers()
    const search = "?vitehub-content-preview="
    sessionStorage.setItem(contentDraftSessionKey, JSON.stringify({ token: "frame-token", etag: "first", collection: "posts", id: "hello" }))
    const fetch = vi.fn(async () => new Response(null, { status: 304 }))
    vi.stubGlobal("fetch", fetch)
    document.documentElement.setAttribute(contentDraftHoldAttribute, "")
    try {
      open(search)
      start(context().value, script)
      await vi.advanceTimersByTimeAsync(9000)
      expect(fetch).not.toHaveBeenCalled()
      document.documentElement.removeAttribute(contentDraftHoldAttribute)
      dispatchEvent(new Event(contentDraftCheckEvent))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(3000)
      expect(fetch).toHaveBeenCalledTimes(2)
    }
    finally {
      document.documentElement.removeAttribute(contentDraftHoldAttribute)
    }
  })

  it("checks again by itself when the hold ends without the event", async () => {
    vi.useFakeTimers()
    sessionStorage.setItem(contentDraftSessionKey, JSON.stringify({ token: "frame-token", etag: "first", collection: "posts", id: "hello" }))
    const fetch = vi.fn(async () => new Response(null, { status: 304 }))
    vi.stubGlobal("fetch", fetch)
    document.documentElement.setAttribute(contentDraftHoldAttribute, "")
    open("?vitehub-content-preview=")
    start(context().value, script)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetch).not.toHaveBeenCalled()
    document.documentElement.removeAttribute(contentDraftHoldAttribute)
    await vi.advanceTimersByTimeAsync(3000)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("stops its checks when the tool stops", async () => {
    vi.useFakeTimers()
    sessionStorage.setItem(contentDraftSessionKey, JSON.stringify({ token: "frame-token", etag: "first", collection: "posts", id: "hello" }))
    const fetch = vi.fn(async () => new Response(null, { status: 304 }))
    vi.stubGlobal("fetch", fetch)
    open("?vitehub-content-preview=")
    const stop = new AbortController()
    start(context({ signal: stop.signal }).value, script)
    stop.abort()
    dispatchEvent(new Event(contentDraftCheckEvent))
    await vi.advanceTimersByTimeAsync(6000)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("gives the pill one Draft action, pressed in the draft view, and the notice", () => {
    open("?vitehub-content-preview=")
    const { bar, notice, value } = context()
    start(value, script)
    expect(vi.mocked(value.actions).mock.calls).toEqual([[[expect.objectContaining({ id: "draft", label: "Draft", named: true, pressed: true })]]])
    expect(vi.mocked(value.actions).mock.calls[0]![0][0]).not.toHaveProperty("bar")
    expect(bar.shadowRoot).toBeNull()
    expect(notice.mock.calls).toEqual([["This page shows a draft"]])
  })

  it("opens the published page from the pressed action and the draft from the other one", () => {
    const toPublished = open("?vitehub-content-preview=")
    const first = context()
    start(first.value, script)
    vi.mocked(first.value.actions).mock.calls[0]![0][0]!.press()
    expect(toPublished.mock.calls).toEqual([[`${page}?vitehub-content-published=&vitehub=content`]])

    const toDraft = open("?vitehub-content-published=")
    const second = context()
    start(second.value, script)
    const [draft] = vi.mocked(second.value.actions).mock.calls[0]![0]
    expect(draft!.pressed).toBe(false)
    draft!.press()
    expect(toDraft.mock.calls).toEqual([[draftUrl]])
  })
})

describe("the Draft and Published switch of the Content tool, with a loader that has no actions", () => {
  it("draws one switch in the bar, with Draft chosen, its dot, and the notice in the draft view", () => {
    open("?vitehub-content-preview=")
    const { bar, notice, value } = context()
    start(withoutActions(value), script)
    expect(views(bar).label).toBe("Content view")
    expect(views(bar).state).toEqual([["Draft", "true", true, true], ["Published", "false", false, false]])
    expect(notice.mock.calls).toEqual([["This page shows a draft"]])
  })

  it("reserves space for the Draft dot but sends no notice in the published view", () => {
    open("?vitehub-content-published=")
    const { bar, notice, value } = context()
    start(withoutActions(value), script)
    expect(views(bar).state).toEqual([["Draft", "false", false, true], ["Published", "true", true, false]])
    expect(notice).not.toHaveBeenCalled()
  })

  it("draws the switch with a loader that has no notice", () => {
    open("?vitehub-content-preview=")
    const { bar, value } = context()
    const { notice: _notice, ...older } = withoutActions(value)
    start(older, script)
    expect(views(bar).state).toEqual([["Draft", "true", true, true], ["Published", "false", false, false]])
  })

  it("opens the other view on a press, keeps the view on a press of the chosen one, and prints nothing", () => {
    const printed = consoleMethods.map(method => vi.spyOn(console, method).mockImplementation(() => {}))
    const toPublished = open("?vitehub-content-preview=")
    const first = context()
    start(withoutActions(first.value), script)
    const [draft, published] = views(first.bar).buttons
    draft!.click()
    expect(toPublished).not.toHaveBeenCalled()
    published!.click()
    expect(toPublished.mock.calls).toEqual([[`${page}?vitehub-content-published=&vitehub=content`]])

    const toDraft = open("?vitehub-content-published=")
    const second = context()
    start(withoutActions(second.value), script)
    views(second.bar).buttons[0]!.click()
    expect(toDraft.mock.calls).toEqual([[draftUrl]])
    for (const print of printed) expect(print).not.toHaveBeenCalled()
  })

  it("draws nothing on a page with marks for multiple documents", () => {
    document.body.insertAdjacentHTML("beforeend", '<h2 data-content-field="posts:other#title">Other</h2>')
    open("?vitehub-content-preview=")
    const { bar, notice, value } = context()
    start(value, script)
    expect(bar.shadowRoot).toBeNull()
    expect(notice).not.toHaveBeenCalled()
  })
})
