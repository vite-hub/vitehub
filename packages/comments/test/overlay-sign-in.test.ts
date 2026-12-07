// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest"

import { api } from "../src/overlay/api.ts"
import start from "../src/overlay/index.ts"

import type { CommentsSession } from "../src/overlay/api.ts"
import type { ViteHubPageToolContext } from "@vite-hub/internal/runtime/page-tools-loader"

vi.mock("@vite-hub/realtime/client", () => ({ connectRealtimeRoom: vi.fn() }))

const denied: CommentsSession = {
  user: null,
  can: { read: false, comment: false, resolve: false },
  signIn: { provider: "github", url: "/_vitehub/comments/auth/github" },
  realtime: false,
  content: false,
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.querySelector("vitehub-comments")?.remove()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const actions = vi.fn<ViteHubPageToolContext["actions"]>()

async function open(search: string, session = denied) {
  history.replaceState(null, "", `/page${search}`)
  vi.spyOn(api, "session").mockResolvedValue([undefined, session])
  const pill = document.createElement("vitehub-pill")
  const bar = document.createElement("vitehub-tool")
  bar.slot = "comments"
  pill.append(bar)
  document.body.append(pill)
  start({
    bar, tool: { id: "comments", label: "Comments", icon: "", script: "/overlay.js" },
    signal: new AbortController().signal, open: true, linked: false, exit: vi.fn(),
    createWindow: () => { throw new Error("Unexpected retained window") },
    createTab: () => { throw new Error("Unexpected tab") },
    openTool: vi.fn(async () => false), onOpen: vi.fn(), beforeExit: vi.fn(), actions, menu: vi.fn(), notice: vi.fn(),
  })
  const overlay = document.querySelector("vitehub-comments")!
  await vi.waitFor(() => expect(overlay.shadowRoot?.querySelector(".toast, [data-slot='comment-layer']")).toBeTruthy())
  return overlay
}

it("keeps the sign-in prompt available when the shared session allowed the tool through the hint cookie", async () => {
  const overlay = await open("")
  expect(overlay.shadowRoot?.querySelector("a")?.textContent).toBe("Sign in with GitHub")
})

it("brings the person back to Comments after sign-in, after the loader dropped ?vitehub", async () => {
  const overlay = await open("?tab=2#plans")
  expect(overlay.shadowRoot?.querySelector("a")?.getAttribute("href")).toBe(`${denied.signIn!.url}?return=${encodeURIComponent("/page?tab=2&vitehub=comments#plans")}`)
})

it("offers GitHub sign-in when the person explicitly requests Comments", async () => {
  const overlay = await open("?vitehub=comments")
  expect(overlay.isConnected).toBe(true)
  const link = overlay.shadowRoot?.querySelector("a")
  expect(link?.textContent).toBe("Sign in with GitHub")
  expect(link?.getAttribute("href")).toBe(`${denied.signIn!.url}?return=${encodeURIComponent("/page?vitehub=comments")}`)
})

it("opens hosted sign-in in a new tab without changing its URL", async () => {
  const url = "https://console.vitehub.dev/comments/project/authorize?origin=https%3A%2F%2Fexample.com"
  const overlay = await open("?tab=2#plans", { ...denied, signIn: { provider: "console", url } })
  const link = overlay.shadowRoot?.querySelector("a")
  expect(link?.textContent).toBe("Sign in to ViteHub")
  expect(link?.getAttribute("href")).toBe(url)
  expect(link?.target).toBe("_blank")
})

it("offers account switching while keeping the denied segment hidden", async () => {
  const overlay = await open("", {
    ...denied,
    github: { login: "ada", repository: "vite-hub/vitehub", write: false },
    signOut: "/_vitehub/comments/auth/sign-out",
  })
  expect(overlay.shadowRoot?.textContent).toContain("@ada cannot push to vite-hub/vitehub")
  expect(overlay.shadowRoot?.querySelector("button")?.textContent).toBe("Use another account")
  expect(document.querySelector<HTMLElement>("vitehub-tool")?.hidden).toBe(true)
})

it("renders GitHub sign-out in the pill segment with no separate exit", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })))
  const overlay = await open("", {
    ...denied,
    user: { id: "ada", name: "Ada" },
    can: { read: true, comment: true, resolve: false },
    github: { login: "ada", repository: "vite-hub/vitehub", write: true },
    signOut: "/_vitehub/comments/auth/sign-out",
  })
  const bar = document.querySelector<HTMLElement>("vitehub-tool")!
  expect(bar.hidden).toBe(false)
  await vi.waitFor(() => expect(actions.mock.lastCall?.[0].map(item => item.label)).toContain("Sign out @ada"))
  expect(bar.shadowRoot?.querySelector('[aria-label="Sign out @ada"]')).toBeNull()
  expect(overlay.shadowRoot?.querySelector('[aria-label="Sign out @ada"]')).toBeNull()
  expect(bar.shadowRoot?.querySelector('[aria-label="Leave comment mode"]')).toBeNull()
})

it("waits for a press of the tool's button before it asks a visitor to sign in", async () => {
  history.replaceState(null, "", "/page")
  vi.spyOn(api, "session").mockResolvedValue([undefined, denied])
  const pill = document.createElement("vitehub-pill")
  const bar = document.createElement("vitehub-tool")
  bar.slot = "comments"
  pill.append(bar)
  document.body.append(pill)
  start({
    bar, tool: { id: "comments", label: "Comments", icon: "", script: "/overlay.js" },
    signal: new AbortController().signal, open: false, linked: false, exit: vi.fn(),
    createWindow: () => { throw new Error("Unexpected retained window") },
    createTab: () => { throw new Error("Unexpected tab") },
    openTool: vi.fn(async () => false), onOpen: vi.fn(), beforeExit: vi.fn(), actions: vi.fn(), menu: vi.fn(), notice: vi.fn(),
  })
  const overlay = document.querySelector("vitehub-comments")!
  const launch = () => bar.shadowRoot?.querySelector<HTMLButtonElement>("button:not([aria-busy])")
  await vi.waitFor(() => expect(launch()?.textContent).toBe("Comments"))
  expect(bar.hidden).toBe(false)
  expect(overlay.shadowRoot?.querySelector(".toast")).toBeNull()
  launch()!.click()
  await vi.waitFor(() => expect(overlay.shadowRoot?.querySelector("a")?.textContent).toBe("Sign in with GitHub"))
})
