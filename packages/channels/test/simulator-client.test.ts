import { afterEach, expect, it, vi } from "vitest"

import { channelSimulatorClient } from "../src/simulator/client.injected.ts"
import { discordSkin } from "../src/simulator/discord.ts"
import { slackSkin } from "../src/simulator/slack.ts"
import { teamsSkin } from "../src/simulator/teams.ts"
import { telegramSkin } from "../src/simulator/telegram.ts"
import { useFakeTimers } from "./support/runtime.ts"

import type { SimulatorDocument, SimulatorEvent, SimulatorForm, SimulatorSkin, SimulatorTextArea, SimulatorView } from "../src/simulator/types.ts"

class Element implements SimulatorForm, SimulatorTextArea {
  hidden = false
  innerHTML = ""
  clientHeight = 0
  scrollHeight = 0
  scrollTop = 0
  textContent = ""
  value = ""
  listeners = new Map<string, (event: SimulatorEvent) => void>()
  addEventListener = (type: string, listener: (event: SimulatorEvent) => void) => { this.listeners.set(type, listener) }
  after = vi.fn()
  append = vi.fn()
  focus = vi.fn()
  remove = vi.fn()
  setAttribute = vi.fn()
  requestSubmit = () => { this.listeners.get("submit")?.({ preventDefault() {} }) }
}

function openPage(messages: { at: string, role: "assistant" | "user", text: string }[] = []) {
  const input = new Element()
  const form = new Element()
  const elements = new Map([["input", input], ["form", form], ["list", new Element()], ["scroll", new Element()]])
  const document: SimulatorDocument = {
    documentElement: { dataset: { embed: "" } },
    title: "",
    createElement: () => new Element(),
    getElementById: id => elements.get(id) ?? null,
  }
  const settled = vi.fn()
  const update = vi.fn()
  channelSimulatorClient(
    { agent: "support", messages, platform: "Discord", route: "/hooks/support", user: "You" },
    { message: (view, index) => view.markdown(view.messages[index].text), update },
    document,
    { location: { origin: "https://example.com" }, parent: { postMessage: settled } },
  )
  const send = (text: string) => {
    input.value = text
    form.requestSubmit()
  }
  send("hello")
  return { send, settled, update }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it.each(["finish", "[DONE]"])("does not cancel a successful reply after %s while its body is still open", async (lastFrame) => {
  const encoder = new TextEncoder()
  const cancel = vi.fn()
  const pull = vi.fn()
  let tail!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      tail = controller
      controller.enqueue(encoder.encode('data: {"type":"text-delta","delta":"hello back"}\n\ndata: {"type":"finish"}\n\n'
        + (lastFrame === "[DONE]" ? "data: [DONE]\n\n" : "")))
    },
    pull,
    cancel,
  }, { highWaterMark: 0 })
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body)))
  const { settled, update } = openPage()

  await vi.waitFor(() => { expect(pull.mock.calls.length + settled.mock.calls.length).toBeGreaterThan(0) })
  try {
    expect(cancel).not.toHaveBeenCalled()
    expect(settled).not.toHaveBeenCalled()
  }
  finally {
    if (!cancel.mock.calls.length) {
      if (lastFrame === "finish") tail.enqueue(encoder.encode("data: [DONE]\n\n"))
      tail.close()
    }
  }
  await vi.waitFor(() => { expect(settled).toHaveBeenCalledTimes(1) })
  expect(cancel).not.toHaveBeenCalled()
  expect(update.mock.lastCall?.[0]).toMatchObject({
    busy: false,
    messages: [{ role: "user", text: "hello" }, { role: "assistant", text: "hello back" }],
  })
})

it("shows the opening messages and turns the message box off without a route", () => {
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const input = new Element()
  const form = new Element()
  const elements = new Map([["input", input], ["form", form], ["list", new Element()], ["scroll", new Element()]])
  const update = vi.fn()
  channelSimulatorClient(
    { agent: "support", messages: [{ at: "2026-03-02T09:15:00.000Z", role: "user", text: "hi" }, { at: "2026-03-02T09:15:05.000Z", role: "assistant", text: "hello" }], platform: "Slack", user: "You" },
    { message: (view, index) => view.markdown(view.messages[index].text), update },
    { documentElement: { dataset: {} }, title: "", createElement: () => new Element(), getElementById: id => elements.get(id) ?? null },
    { location: { origin: "https://example.com" }, parent: { postMessage: vi.fn() } },
  )
  input.value = "anyone there?"
  form.requestSubmit()

  expect(input.setAttribute).toHaveBeenCalledWith("disabled", "")
  expect(input.focus).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(update.mock.lastCall?.[0]).toMatchObject({ busy: false, messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] })
})

it("posts the whole conversation in order, so an AI SDK chat route sees the earlier turns", async () => {
  const reply = (text: string) => new Response(`data: {"type":"text-delta","delta":"${text}"}\n\ndata: [DONE]\n\n`)
  const fetch = vi.fn(async () => reply(fetch.mock.calls.length === 1 ? "hello back" : "sure"))
  vi.stubGlobal("fetch", fetch)
  const { send, settled } = openPage([{ at: "2026-03-02T09:15:00.000Z", role: "assistant", text: "How can I help?" }])
  await vi.waitFor(() => { expect(settled).toHaveBeenCalledTimes(1) })
  send("one more thing")
  await vi.waitFor(() => { expect(settled).toHaveBeenCalledTimes(2) })

  const body = (call: number) => JSON.parse(String((fetch.mock.calls[call] as unknown as [string, RequestInit])[1].body))
  const turns = (call: number) => body(call).messages.map((message: { parts: { text: string }[], role: string }) => [message.role, message.parts[0]?.text])
  expect(turns(0)).toEqual([["assistant", "How can I help?"], ["user", "hello"]])
  expect(turns(1)).toEqual([["assistant", "How can I help?"], ["user", "hello"], ["assistant", "hello back"], ["user", "one more thing"]])
  expect(body(1).id).toBe(body(0).id)
  expect(new Set(body(1).messages.map((message: { id: string }) => message.id)).size).toBe(4)
})

it.each([discordSkin, slackSkin, teamsSkin, telegramSkin])("labels the days of $platform messages from their dates", (skin: SimulatorSkin) => {
  useFakeTimers({ now: new Date(2026, 10, 29, 12) })
  const day = new Element()
  const elements = new Map([["day", day], ["input", new Element()], ["form", new Element()], ["list", new Element()], ["scroll", new Element()]])
  const formatters = vi.spyOn(Intl, "DateTimeFormat")
  let view!: SimulatorView
  channelSimulatorClient(
    {
      agent: "support",
      messages: [
        { at: new Date(2026, 2, 2, 9, 15).toISOString(), role: "user", text: "hi" },
        { at: new Date(2026, 10, 28, 9, 15).toISOString(), role: "assistant", text: "hello" },
        { at: new Date(2026, 10, 29, 9, 15).toISOString(), role: "user", text: "thanks" },
      ],
      platform: skin.platform,
      user: "You",
    },
    { message: skin.message, update: (next, document) => { view = next; skin.update(next, document) } },
    { documentElement: { dataset: {} }, title: "", createElement: () => new Element(), getElementById: id => elements.get(id) ?? null },
    { location: { origin: "https://example.com" }, parent: { postMessage: vi.fn() } },
  )

  const created = formatters.mock.calls.length
  formatters.mockRestore()
  expect(created).toBe(skin === discordSkin ? 4 : 2)
  expect([view.day(new Date(2026, 2, 2)), view.day(new Date(2026, 10, 28)), view.day(new Date(2026, 10, 29, 23)), view.day(new Date(2025, 0, 5))])
    .toEqual(["Monday, March 2", "Yesterday", "Today", "January 5, 2025"])
  const html = [0, 1, 2].map(index => skin.message(view, index))
  const time = new Date(2026, 2, 2, 9, 15).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  expect(html[0]).toContain(time)
  if (skin === discordSkin) {
    expect(html[0]).toContain("March 2, 2026")
    expect(html[0]).toContain(`3/2/26 ${time}`)
  }
  expect(html[0]).not.toContain("Today")
  expect(html[1]).toContain("Yesterday")
  expect(html[2]).toContain("Today")
  if (skin !== discordSkin) expect(`${day.innerHTML}${day.textContent}`).toContain("Monday, March 2")
})
