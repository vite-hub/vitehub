import { createUIMessageStream, createUIMessageStreamResponse } from "ai"
import { StrictMode } from "react"
import { hydrateRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { useAgent, useChat } from "../src/react.ts"
import { mount, Page, react } from "./react.tsx"
import { svelte } from "./svelte.svelte.ts"
import { vue } from "./vue.ts"

import type { UIMessage, UIMessageStreamWriter } from "ai"
import type { AgentInvocationRequester } from "../src/internal/invocation-client.ts"
import type { AgentInvocationRecord } from "../src/invocations.ts"
import type { Framework, Mounted } from "./framework.ts"

function restored(): UIMessage[] {
  return [{ id: "user-1", parts: [{ text: "Hello", type: "text" }], role: "user" }]
}

function stubFetch(implementation: typeof globalThis.fetch) {
  const fetch = vi.fn<typeof globalThis.fetch>(implementation)
  vi.stubGlobal("fetch", fetch)
  return fetch
}

function answer(text: string, write?: (writer: UIMessageStreamWriter) => void, headers?: Record<string, string>) {
  return createUIMessageStreamResponse({
    headers,
    stream: createUIMessageStream({
      execute({ writer }) {
        write?.(writer)
        writer.write({ id: "answer", type: "text-start" })
        writer.write({ delta: text, id: "answer", type: "text-delta" })
        writer.write({ id: "answer", type: "text-end" })
      },
    }),
  })
}

function record(id: string): AgentInvocationRecord {
  return {
    createdAt: "2026-08-22T12:00:00.000Z",
    cursor: id,
    id,
    observations: [],
    status: "running",
    traceId: `trace-${id}`,
    updatedAt: "2026-08-22T12:00:00.000Z",
  }
}

function requester(respond: (path: string) => unknown) {
  const signals: AbortSignal[] = []
  const paths: string[] = []
  const request: AgentInvocationRequester = async (path, options) => {
    paths.push(path)
    if (options.signal) signals.push(options.signal)
    return await respond(path)
  }
  return { paths, request, signals }
}

async function settle() {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
  if (!vi.isFakeTimers()) await new Promise(resolve => setTimeout(resolve, 0))
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

function mounted<View, Props>(mount: Mounted<View, Props>) {
  let live = true
  const unmount = () => {
    if (live) mount.unmount()
    live = false
  }
  onTestFinished(unmount)
  return { ...mount, unmount }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each<Framework>([vue, react, svelte])("Agent hooks in $name", (framework) => {
  it("sends to the route of the Agent and shows the streamed answer", async () => {
    const fetch = stubFetch(async () => answer("Hello from ViteHub", undefined, { "x-vitehub-invocation-id": "invocation-1" }))
    const { view } = mounted(framework.chat("team/review", { id: "chat-1" }))

    await view.sendMessage({ text: "Hello" })
    await settle()

    expect(fetch).toHaveBeenCalledOnce()
    const [api, request] = fetch.mock.calls[0]!
    expect(api).toBe("/_vitehub/agents/team%2Freview/chat")
    expect(new Headers(request?.headers).get("x-vitehub-submission-id")).toBeTruthy()
    expect(JSON.parse(String(request?.body))).toMatchObject({
      id: "chat-1",
      messages: [{ parts: [{ text: "Hello", type: "text" }], role: "user" }],
      trigger: "submit-message",
    })
    expect(view.status).toBe("ready")
    expect(view.invocationId).toBe("invocation-1")
    expect(view.messages.at(-1)).toMatchObject({ parts: [{ text: "Hello from ViteHub", type: "text" }], role: "assistant" })
  })

  it("uses the latest options without starting a new chat", async () => {
    const fetch = stubFetch(async input => answer(String(input)))
    const first = vi.fn()
    const second = vi.fn()
    const chat = mounted(framework.chat("support", { api: "/chat/first", id: "chat-1", onFinish: first }))

    await chat.view.sendMessage({ text: "One" })
    await settle()
    chat.update({ api: "/chat/second", id: "chat-1", onFinish: second })
    await settle()
    expect(chat.view.messages).toHaveLength(2)
    await chat.view.sendMessage({ text: "Two" })
    await settle()

    expect(fetch.mock.calls.map(([api]) => api)).toEqual(["/chat/first", "/chat/second"])
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    expect(chat.view.messages).toHaveLength(4)
  })

  it("starts a new chat when the id changes", async () => {
    stubFetch(async () => answer("Done", undefined, { "x-vitehub-invocation-id": "invocation-1" }))
    const chat = mounted(framework.chat("support", { id: "chat-1" }))
    await chat.view.sendMessage({ text: "One" })
    await settle()
    expect(chat.view.invocationId).toBe("invocation-1")

    chat.update({ id: "chat-2", messages: restored() })
    await settle()

    expect(chat.view.messages).toEqual(restored())
    expect(chat.view.invocationId).toBeUndefined()
    expect(chat.view.status).toBe("ready")
  })

  it("reconnects a resumable chat when the id changes after a stop", async () => {
    const fetch = stubFetch(async () => new Response(null, { status: 204 }))
    const chat = mounted(framework.chat("support", { api: "/chat/support", id: "chat-1", resume: true }))
    await chat.view.stop()
    await settle()
    expect(fetch).not.toHaveBeenCalled()

    chat.update({ api: "/chat/support", id: "chat-2", messages: restored(), resume: true })
    await settle()

    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith("/chat/support?id=chat-2", expect.objectContaining({ method: "GET" }))
  })

  it("leaves the stream of the previous chat when the id changes", async () => {
    let signal: AbortSignal | undefined
    let write!: () => void
    stubFetch(async (_input, request) => {
      signal = request?.signal ?? undefined
      return createUIMessageStreamResponse({
        stream: createUIMessageStream({
          async execute({ writer }) {
            await new Promise<void>((resolve) => { write = resolve })
            writer.write({ data: { step: 2 }, transient: true, type: "data-progress" })
          },
        }),
      })
    })
    const chat = mounted(framework.chat("support", { id: "chat-1" }))
    void chat.view.sendMessage({ text: "Hello" })
    await vi.waitFor(() => expect(write).toBeDefined())

    chat.update({ id: "chat-2", messages: restored() })
    await settle()
    write()
    await settle()

    expect(signal?.aborted).toBe(true)
    expect(chat.view.data.toJSON()).toEqual({})
    expect(chat.view.messages).toEqual(restored())
  })

  it("reads Agent data from stored and streamed data parts", async () => {
    stubFetch(async () => answer("Done", (writer) => {
      writer.write({ data: { title: "Stored" }, id: "plan", type: "data-plan" })
      writer.write({ data: { step: 2 }, transient: true, type: "data-progress" })
    }))
    const { view } = mounted(framework.chat("support", { id: "chat-1" }))

    await view.sendMessage({ text: "Plan" })
    await settle()

    expect(view.data.toJSON()).toEqual({ plan: { title: "Stored" }, progress: { step: 2 } })
  })

  it("reconnects a resumable chat once and shows it as submitted", async () => {
    let finish!: (response: Response) => void
    const fetch = stubFetch(async (_input, request) => request?.method === "GET"
      ? await new Promise<Response>((resolve) => { finish = resolve })
      : new Response(null, { status: 204 }))
    const { view } = mounted(framework.chat("support", { api: "/chat/support?source=portal", id: "chat-1", messages: restored(), resume: true }))

    await settle()
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith("/chat/support?source=portal&id=chat-1", expect.objectContaining({ method: "GET" }))
    expect(view.status).toBe("submitted")

    finish(answer("Still here"))
    await vi.waitFor(() => expect(view.messages.at(-1)).toMatchObject({ parts: [{ text: "Still here", type: "text" }] }))
    await vi.waitFor(() => expect(view.status).toBe("ready"))
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("does not reconnect when the component unmounts at once", async () => {
    const fetch = stubFetch(async () => new Response(null, { status: 204 }))
    const chat = mounted(framework.chat("support", { id: "chat-1", messages: restored(), resume: true }))

    chat.unmount()
    await settle()

    expect(fetch).not.toHaveBeenCalled()
  })

  it("aborts the stream when the component unmounts and leaves the run on the server", async () => {
    let signal: AbortSignal | undefined
    const fetch = stubFetch(async (_input, request) => {
      signal = request?.signal ?? undefined
      return createUIMessageStreamResponse({ stream: new ReadableStream({ start() {} }) })
    })
    const chat = mounted(framework.chat("support", { api: "/chat/support", id: "chat-1", resume: true }))
    void chat.view.sendMessage({ text: "Hello" })
    await vi.waitFor(() => expect(signal).toBeDefined())

    chat.unmount()
    await settle()

    expect(signal?.aborted).toBe(true)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("stops a resumable run on the server with its submission id", async () => {
    let submissionId: string | null = null
    const fetch = stubFetch(async (_input, request) => {
      if (request?.method !== "POST") return new Response(null, { status: 204 })
      submissionId = new Headers(request.headers).get("x-vitehub-submission-id")
      return createUIMessageStreamResponse({ stream: new ReadableStream({ start() {} }) })
    })
    const { view } = mounted(framework.chat("support", { api: "/chat/support", id: "chat-1", resume: true }))
    void view.sendMessage({ text: "Hello" })
    await vi.waitFor(() => expect(submissionId).toBeTruthy())

    await view.stop()
    await settle()

    expect(fetch).toHaveBeenLastCalledWith(`/chat/support?id=chat-1&submissionId=${submissionId}`, {
      credentials: "same-origin",
      method: "DELETE",
    })
    expect(view.status).toBe("ready")
  })

  it("loads the Agent Invocations once when the component mounts", async () => {
    const onSuccess = vi.fn()
    const { paths, request } = requester(() => ({ cursor: "next", invocations: [record("inv-1")] }))
    const { view } = mounted(framework.invocations({ onSuccess, request }))

    expect(view.invocations).toEqual([])
    await settle()

    expect(paths).toEqual(["/api/invocations"])
    expect(view.invocations.map(invocation => invocation.id)).toEqual(["inv-1"])
    expect(view.cursor).toBe("next")
    expect(view.isLoading).toBe(false)
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it("loads again when the query or the endpoint changes", async () => {
    const { paths, request } = requester(() => ({ invocations: [] }))
    const list = mounted(framework.invocations({ query: { status: "running" }, request }))
    await settle()

    list.update({ query: { status: "running" }, request })
    await settle()
    list.update({ query: { status: "failed" }, request })
    await settle()
    list.update({ baseURL: "/admin/invocations", query: { status: "failed" }, request })
    await settle()

    expect(paths).toEqual([
      "/api/invocations?status=running",
      ...(framework.name === "vue" ? ["/api/invocations?status=running"] : []),
      "/api/invocations?status=failed",
      "/admin/invocations?status=failed",
    ])
  })

  it("appends the next page", async () => {
    const { paths, request } = requester(path => path.includes("cursor=")
      ? { invocations: [record("inv-2")] }
      : { cursor: "inv-1", invocations: [record("inv-1")] })
    const { view } = mounted(framework.invocations({ request }))
    await settle()

    await view.loadMore()
    await settle()

    expect(paths.at(-1)).toBe("/api/invocations?cursor=inv-1")
    expect(view.invocations.map(invocation => invocation.id)).toEqual(["inv-1", "inv-2"])
    expect(view.cursor).toBeUndefined()
  })

  it("polls on the interval, follows a new interval and stops with the component", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { paths, request } = requester(() => ({ invocations: [record("inv-1")] }))
    const list = mounted(framework.invocations({ pollInterval: 100, request }))
    await settle()
    expect(paths).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(100)
    expect(paths).toHaveLength(2)

    list.update({ pollInterval: 1000, request })
    await settle()
    await vi.advanceTimersByTimeAsync(500)
    expect(paths).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(500)
    expect(paths).toHaveLength(3)

    list.unmount()
    await vi.advanceTimersByTimeAsync(5000)
    expect(paths).toHaveLength(3)
  })

  it("aborts the request in flight when the component unmounts", async () => {
    const { request, signals } = requester(() => new Promise(() => {}))
    const list = mounted(framework.invocations({ request }))
    await settle()
    expect(signals).toHaveLength(1)

    list.unmount()

    expect(signals[0]!.aborted).toBe(true)
  })

  it("waits for refresh() when it must not load or watch by itself", async () => {
    const { paths, request } = requester(() => ({ invocations: [record("inv-1")] }))
    const list = mounted(framework.invocations({ immediate: false, query: { status: "running" }, request, watch: false }))
    await settle()
    list.update({ immediate: false, query: { status: "failed" }, request, watch: false })
    await settle()
    expect(paths).toEqual([])

    await list.view.refresh()
    await settle()

    expect(paths).toEqual(["/api/invocations?status=failed"])
    expect(list.view.invocations).toHaveLength(1)
  })

  it("loads one Agent Invocation and follows its id", async () => {
    const { paths, request } = requester(path => ({ invocation: record(path.split("/").at(-1)!), observations: [] }))
    const detail = mounted(framework.invocation({ id: undefined, request }))
    await settle()
    expect(paths).toEqual([])
    expect(detail.view.invocation).toBeNull()

    detail.update({ id: "inv 1", request })
    await settle()
    expect(paths).toEqual(["/api/invocations/inv%201"])
    expect(detail.view.invocation?.id).toBe("inv%201")

    detail.update({ id: "inv-2", request })
    await settle()
    expect(paths).toEqual(["/api/invocations/inv%201", "/api/invocations/inv-2"])
    expect(detail.view.invocation?.id).toBe("inv-2")
  })
})

describe("React Agent", () => {
  it("starts a new chat with the new Agent when the name changes", async () => {
    const fetch = stubFetch(async input => answer(String(input)))
    const chat = mounted(mount({ agent: "support" }, ({ agent }) => useChat(useAgent(agent))))
    await chat.view.sendMessage({ text: "One" })
    await settle()
    expect(chat.view.messages).toHaveLength(2)

    chat.update({ agent: "billing" })
    await settle()
    expect(chat.view.messages).toEqual([])
    await chat.view.sendMessage({ text: "Two" })
    await settle()

    expect(fetch.mock.calls.map(([api]) => api)).toEqual(["/_vitehub/agents/support/chat", "/_vitehub/agents/billing/chat"])
    expect(chat.view.messages).toHaveLength(2)
  })
})

describe("React hydration", () => {
  it("hydrates a server render without a warning and then reconnects once", async () => {
    const errors = vi.spyOn(console, "error")
    const fetch = stubFetch(async () => new Response(null, { status: 204 }))
    const { paths, request } = requester(() => ({ invocations: [record("inv-1")] }))
    const page = { chat: { id: "chat-1", messages: restored(), resume: true }, list: { request } }
    const container = document.createElement("div")
    container.innerHTML = renderToString(<StrictMode><Page page={page} /></StrictMode>)
    expect(fetch).not.toHaveBeenCalled()
    expect(paths).toEqual([])
    const onRecoverableError = vi.fn()

    const root = hydrateRoot(container, <StrictMode><Page page={page} /></StrictMode>, { onRecoverableError })
    onTestFinished(() => root.unmount())
    await vi.waitFor(() => expect(container.textContent).toBe("1 messages, 1 invocations"))

    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledOnce()
    expect(paths).toHaveLength(1)
  })
})
