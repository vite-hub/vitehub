// @vitest-environment happy-dom
import type { HTMLElement, Window } from "happy-dom"
import { createApp, defineComponent, h, nextTick } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"
import { afterEach, describe, expect, it, vi } from "vitest"
import { decodeAgentRouteParam } from "../src/console/runtime/console-route"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", async importOriginal => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/request")>(),
  requestConsole: mocks.request,
}))

vi.mock("@vite-hub/ui", async () => {
  const { defineComponent, h } = await import("vue")
  return {
    ChatMessage: defineComponent({
      props: { message: { required: true, type: Object } },
      setup: (props, { slots }) => () => h("div", { "data-slot": "message" }, [slots.header?.(), (props.message as { parts: Array<{ text: string }> }).parts[0]!.text, slots.actions?.()]),
    }),
    Status: defineComponent({
      props: { label: String, tone: String },
      setup: props => () => h("span", { "data-status": props.tone }, props.label),
    }),
  }
})
vi.mock("../src/console/runtime/components/console-frame.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({ setup: (_props, { slots }) => () => h("div", [slots.default?.(), slots.right?.()]) }) }
})
vi.mock("../src/console/runtime/components/console-search.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({ setup: (_props, { slots }) => () => h("div", [slots.default?.(), slots.right?.()]) }) }
})
vi.mock("../src/console/runtime/components/console-page-header.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({ setup: (_props, { slots }) => () => h("div", [slots.default?.(), slots.right?.()]) }) }
})

import ConsoleChannels from "../src/console/runtime/components/console-channels.vue"

const data = Buffer.from("abc").toString("base64")
const retention = { durable: false, maxMessages: 100, mode: "provider-window", transcripts: false, ttlMs: 604_800_000, warning: "Transcripts are not durable." }

const answers: Record<string, unknown> = {
  "/api/c/channels": { channels: [{ agent: "support", channel: "telegram", conversations: true, provider: "telegram", retention }] },
  "/api/c/channels/threads": { threads: [{ invocationCount: 1, lastMessageAt: "2026-06-10T12:00:00.000Z", participants: ["Maxi"], thread: "telegram:1" }] },
  "/api/c/channels/conversation": {
    messages: [{
      attachments: [
        { name: "safe.pdf", url: "https://cdn.example.com/safe.pdf" },
        { name: "evil.pdf", url: "javascript:alert(1)" },
        { name: "data.html", url: "data:text/html,<b>x</b>" },
      ],
      at: "2026-06-10T12:00:00.000Z",
      author: { name: "Maxi" },
      id: "1",
      role: "user",
      source: "provider",
      text: "look",
    }],
    retention,
  },
  "/api/c/channels/export": {
    filename: "history.json",
    media: [{ base64: data, path: "media/0001-a.png" }, { base64: data, path: "media/0002-quoted.png" }],
    text: JSON.stringify({ messages: [{ attachments: [{ file: "media/0001-a.png", name: "a.png" }], id: "1", replyTo: { attachments: [{ file: "media/0002-quoted.png", name: "quoted.png" }], id: "0" } }] }),
  },
}

// SAFETY: This test runs in happy-dom, whose window is the global scope.
const page = () => globalThis as unknown as Pick<Window, "document" | "history">

const unmounts: Array<() => void> = []

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const passthrough = defineComponent({ setup: (_props, { slots }) => () => h("div", [slots.default?.(), slots.right?.(), slots.body?.()]) })
const button = defineComponent({
  props: { href: String, label: String, onClick: Function, target: String },
  setup: props => () => h("button", { "data-button": props.label, "data-href": props.href, "data-target": props.target, onClick: props.onClick as never }, props.label),
})
const badge = defineComponent({ props: { label: String }, setup: props => () => h("span", { "data-badge": "" }, props.label) })

async function mountPage(query: Record<string, string> = { agent: "support", channel: "telegram", thread: "telegram:1" }, ready = "[data-slot=message], li") {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ component: ConsoleChannels, name: "vitehub-console-channels", path: "/channels" }, { component: passthrough, name: "vitehub-console-invocation", path: "/agents/:agent/invocations/:invocation" }],
  })
  await router.push({ path: "/channels", query })
  const { document } = page()
  const host = document.createElement("div")
  document.body.append(host)
  const app = createApp(() => h(ConsoleChannels, { agentsBase: "/api/a", channelsBase: "/api/c/channels", definitionsBase: "/api/d", kvBase: "/api/k", searchBase: "/api/s", sectionsBase: "/api/sec" }))
  app.use(router)
  for (const name of ["ConsoleFrame", "ConsoleSearch", "ConsolePageHeader", "UDashboardPanel", "UAlert", "UEmpty", "USkeleton", "UTooltip", "UIcon", "UInput"]) app.component(name, passthrough)
  app.component("UButton", button)
  app.component("UBadge", badge)
  app.mount(host)
  unmounts.push(() => app.unmount())
  await vi.waitFor(() => expect(host.querySelector(ready)).not.toBeNull())
  return { host, router }
}

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount()
  page().document.body.innerHTML = ""
  page().history.replaceState({}, "", "/")
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  mocks.request.mockReset()
})

describe("Channels page", () => {
  it.each(["", "/portal"])("marks a simulated Channel and opens the Agent's chat page under mount '%s'", async mount => {
    page().history.replaceState({}, "", `${mount}/_vitehub/channels`)
    const route = "/_vitehub/agents/support/webhooks/slack"
    const channels = [
      { agent: "support", channel: "slack", conversations: true, provider: "slack", retention, simulated: true, simulator: route },
      { agent: "support", channel: "telegram", conversations: true, provider: "telegram", retention, simulated: false },
      // A path to another origin is not a chat page of this app.
      { agent: "support", channel: "discord", conversations: true, provider: "discord", retention, simulated: true, simulator: "//evil.example/chat" },
    ]
    mocks.request.mockImplementation(async (path: string) => path === "/api/c/channels" ? { channels } : { threads: [] })
    const { host, router } = await mountPage({ agent: "support", channel: "slack" }, "iframe")
    const nav = host.querySelector("nav[aria-label='Channels and threads']")!
    const rows = [...nav.querySelectorAll(":scope > div > button")]
    expect(rows.map(row => row.querySelector("[data-badge]")?.textContent ?? null)).toEqual(["Simulated", null, "Simulated"])
    expect(nav.textContent).toContain("telegram · provider window")
    expect(nav.textContent).not.toContain("slack · provider window")
    expect(nav.textContent).not.toContain("discord · provider window")
    const link = nav.querySelector("a")!
    expect(link.getAttribute("href")).toBe(`${mount}${route}`)
    expect(link.textContent).toContain("Chat page")
    expect(link.closest("button")).toBeNull()
    expect(nav.querySelectorAll("a")).toHaveLength(1)
    const open = host.querySelector("[data-button='Open chat']")
    expect(open?.getAttribute("data-href")).toBe(`${mount}${route}`)
    expect(open?.getAttribute("data-target")).toBe("_blank")
    expect(host.querySelector("iframe")?.getAttribute("src")).toBe(`${mount}${route}`)

    await router.push({ path: "/channels", query: { agent: "support", channel: "discord" } })
    await vi.waitFor(() => expect(host.querySelector("iframe")).toBeNull())
    expect(host.querySelector("[data-button='Open chat']")).toBeNull()
    await router.push({ path: "/channels", query: { agent: "support", channel: "telegram" } })
    await vi.waitFor(() => expect(host.querySelector("[aria-current='true']")?.textContent).toContain("telegram"))
    expect(host.querySelector("iframe")).toBeNull()
    expect(host.querySelector("[data-button='Open chat']")).toBeNull()
  })

  it("lists a Channel that runs without an Agent and asks for it by its name alone", async () => {
    const channels = [
      { channel: "builds", conversations: false, provider: "webhook", simulated: false },
      { agent: "support", channel: "telegram", conversations: true, provider: "telegram", retention, simulated: false },
      { channel: "alerts", conversations: false, deliveries: false, provider: "log", simulated: false },
    ]
    mocks.request.mockImplementation(async (path: string) => path === "/api/c/channels" ? { channels } : path === "/api/c/channels/deliveries" ? { deliveries: [] } : { threads: [] })
    const { host, router } = await mountPage({ channel: "builds" }, "[aria-current='true']")
    const nav = host.querySelector("nav[aria-label='Channels and threads']")!
    const labels = [...nav.querySelectorAll(":scope > div > button")].map(row => row.querySelector(".text-sm")?.textContent)
    expect(labels).toEqual(["builds", "support · telegram", "alerts"])
    expect(host.querySelector("[aria-current='true']")?.textContent).toContain("builds")
    expect(nav.textContent).not.toContain("log · provider window")
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/c/channels/deliveries", expect.objectContaining({ query: { channel: "builds" } })))
    ;(nav.querySelectorAll(":scope > div > button")[2] as unknown as { click(): void }).click()
    await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ channel: "alerts" }))
    await vi.waitFor(() => expect(host.querySelector('[title="Send-only Channel"]')).not.toBeNull())
    expect(nav.isConnected).toBe(true)
    expect(mocks.request).not.toHaveBeenCalledWith("/api/c/channels/deliveries", expect.objectContaining({ query: { channel: "alerts" } }))
  })

  it("shows the simulated chat page edge to edge and keeps it while a thread is open", async () => {
    const route = "/_vitehub/agents/support/webhooks/slack"
    const channels = [{ agent: "support", channel: "slack", conversations: true, provider: "slack", retention, simulated: true, simulator: route }]
    const threads = vi.fn(async () => ({ threads: [{ invocationCount: 1, participants: ["learner"], thread: "slack:learner:1" }] }))
    mocks.request.mockImplementation(async (path: string) => path === "/api/c/channels" ? { channels } : path === "/api/c/channels/threads" ? await threads() : answers[path])
    const { host, router } = await mountPage({ agent: "support", channel: "slack" }, "iframe")
    const row = host.querySelector("nav[aria-label='Channels and threads'] > div > button")
    expect(row?.textContent).toContain("slack · simulated")
    // The retention warning is about a transcript. Nothing is between the header and the chat page.
    const pane = host.querySelector("section[aria-label='Conversation']")!
    expect(pane.firstElementChild?.tagName).toBe("IFRAME")

    // The chat page posts a message at the end of each reply. Only a message from its own frame reloads the threads.
    const frame = host.querySelector("iframe")!
    // happy-dom does not load iframe pages, so the frame gets a stand-in window.
    // SAFETY: The Console compares the message source with the frame window by identity only.
    const chat = {} as unknown as Window
    Object.defineProperty(frame, "contentWindow", { value: chat })
    const window = page() as unknown as Window
    const calls = threads.mock.calls.length
    window.dispatchEvent(new window.MessageEvent("message", { data: { type: "vitehub:channel-reply" }, origin: window.location.origin, source: null }))
    window.dispatchEvent(new window.MessageEvent("message", { data: { type: "vitehub:channel-reply" }, origin: "https://evil.example", source: chat }))
    await new Promise(done => setTimeout(done, 10))
    expect(threads.mock.calls.length).toBe(calls)
    window.dispatchEvent(new window.MessageEvent("message", { data: { type: "vitehub:channel-reply" }, origin: window.location.origin, source: chat }))
    await vi.waitFor(() => expect(threads.mock.calls.length).toBe(calls + 1))

    // A thread hides the chat page but keeps it, so the chat is still there after the thread closes.
    await router.push({ path: "/channels", query: { agent: "support", channel: "slack", thread: "slack:learner:1" } })
    await vi.waitFor(() => expect(host.querySelector("[data-slot=message]")).not.toBeNull())
    expect(host.querySelector("iframe")).toBe(frame)
    expect(frame.style.display).toBe("none")
    // With a transcript open, the retention warning comes first.
    expect(pane.firstElementChild).not.toBe(frame)
    await router.push({ path: "/channels", query: { agent: "support", channel: "slack" } })
    await vi.waitFor(() => expect(frame.style.display).toBe(""))
    expect(host.querySelector("iframe")).toBe(frame)
  })

  it("lists what happened to each received message while no thread is open", async () => {
    const deliveries = [
      { events: [], id: "d3", invocationId: "sha256_run", receivedAt: "2026-11-18T10:02:00.000Z", sourceId: "1763460002", status: "completed" },
      { events: [], id: "d2", reason: "not-addressed", receivedAt: "2026-11-18T10:01:00.000Z", sourceId: "1763460001", status: "rejected" },
      { error: "Teams disconnected", events: [], id: "d1", receivedAt: "2026-11-18T10:00:00.000Z", sourceId: "1763460000", status: "failed" },
    ]
    mocks.request.mockImplementation(async (path: string, options?: { query?: Record<string, string> }) => {
      if (path === "/api/c/channels/deliveries") {
        expect(options?.query).toEqual({ agent: "support", channel: "telegram" })
        return { agent: "support", channel: "telegram", deliveries }
      }
      return answers[path]
    })
    const { host, router } = await mountPage({ agent: "support", channel: "telegram" }, "[aria-label='Received messages']")
    const rows = [...host.querySelectorAll(".vitehub-console__delivery")]
    expect(rows.map(row => row.querySelector("[data-status]")?.textContent)).toEqual(["completed", "rejected: not-addressed", "failed: Teams disconnected"])
    expect(rows.map(row => row.querySelector("[data-status]")?.getAttribute("data-status"))).toEqual(["success", "neutral", "error"])
    expect(rows[0]?.querySelector("a")?.getAttribute("href")).toBe(router.resolve({ name: "vitehub-console-invocation", params: { agent: "support", invocation: "sha256_run" } }).href)
    expect(rows[1]?.querySelector("a")).toBeNull()
    // A thread shows its conversation in place of the list.
    await router.push({ path: "/channels", query: { agent: "support", channel: "telegram", thread: "telegram:1" } })
    await vi.waitFor(() => expect(host.querySelector("[data-slot=message]")).not.toBeNull())
    expect(host.querySelector("[aria-label='Received messages']")).toBeNull()
  })

  it("opens a delivery run for a namespaced Agent", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/c/channels") return { channels: [{ agent: "team/support", channel: "telegram" }] }
      if (path === "/api/c/channels/deliveries") return { deliveries: [{ id: "delivery", invocationId: "run", status: "completed" }] }
      return answers[path]
    })
    const { host, router } = await mountPage({ agent: "team/support", channel: "telegram" }, ".vitehub-console__delivery a")
    const target = router.resolve(host.querySelector(".vitehub-console__delivery a")!.getAttribute("href")!)
    expect(decodeAgentRouteParam(target.params.agent)).toBe("team/support")
    expect(target.params.invocation).toBe("run")
  })

  it("does not show deliveries from another selection while loading or after a late response", async () => {
    const telegram = deferred<{ deliveries: { id: string; sourceId: string }[] }>()
    const teams = deferred<{ deliveries: { id: string; sourceId: string }[] }>()
    let telegramRequests = 0
    mocks.request.mockImplementation(async (path: string, options?: { query?: Record<string, string> }) => {
      if (path === "/api/c/channels") return { channels: [{ agent: "support", channel: "telegram" }, { agent: "billing", channel: "teams" }] }
      if (path === "/api/c/channels/deliveries") {
        if (options?.query?.agent === "billing") return teams.promise
        if (++telegramRequests > 1) return telegram.promise
        return { deliveries: [{ id: "original", sourceId: "Telegram original", invocationId: "run" }] }
      }
      return answers[path]
    })
    const { host, router } = await mountPage({ agent: "support", channel: "telegram" }, ".vitehub-console__delivery")
    const refresh = host.querySelector("[aria-label='Refresh']") as HTMLElement | null
    refresh?.click()
    await vi.waitFor(() => expect(telegramRequests).toBe(2))
    expect(host.querySelector(".vitehub-console__delivery")?.textContent).toContain("Telegram original")
    await router.push({ path: "/channels", query: { agent: "billing", channel: "teams" } })
    await nextTick()
    expect(host.querySelector(".vitehub-console__delivery")).toBeNull()
    teams.resolve({ deliveries: [{ id: "new", sourceId: "Teams new" }] })
    await vi.waitFor(() => expect(host.querySelector(".vitehub-console__delivery")?.textContent).toContain("Teams new"))
    telegram.resolve({ deliveries: [{ id: "late", sourceId: "Telegram late" }] })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(host.querySelector(".vitehub-console__delivery")?.textContent).toContain("Teams new")
  })

  it("links only http(s) attachments", async () => {
    mocks.request.mockImplementation(async (path: string) => answers[path])
    const { host } = await mountPage()
    await vi.waitFor(() => expect(host.textContent).toContain("evil.pdf"))
    const links = [...host.querySelectorAll("a")].map(link => link.getAttribute("href"))
    expect(links).toContain("https://cdn.example.com/safe.pdf")
    expect(links.some(href => href?.startsWith("javascript:") || href?.startsWith("data:"))).toBe(false)
    expect(host.textContent).toContain("data.html")
  })

  it("downloads the JSON archive with the data of every attachment, a quoted message too", async () => {
    mocks.request.mockImplementation(async (path: string) => answers[path])
    const blobs: Blob[] = []
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:test" }, revokeObjectURL: () => {} }))
    const { host } = await mountPage()
    await vi.waitFor(() => expect(host.querySelector("[data-button=JSON]")).not.toBeNull())
    ;(host.querySelector("[data-button=JSON]") as unknown as HTMLElement).click()
    await vi.waitFor(() => expect(blobs).toHaveLength(1))
    const archive = JSON.parse(await blobs[0]!.text())
    expect(archive.messages[0].attachments[0]).toEqual({ data, name: "a.png" })
    expect(archive.messages[0].replyTo.attachments[0]).toEqual({ data, name: "quoted.png" })
    expect(mocks.request).toHaveBeenCalledWith("/api/c/channels/export", { query: { agent: "support", channel: "telegram", format: "json", media: "true", thread: "telegram:1" } })
  })
})
