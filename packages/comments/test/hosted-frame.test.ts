// @vitest-environment happy-dom
import { expect, it, vi } from "vitest"

import { embedChangedEvent, embedConnectType } from "../src/embed/protocol.ts"

const { onNotice } = vi.hoisted(() => ({ onNotice: vi.fn<(listener: (body: unknown) => void) => void>() }))

vi.mock("@vite-hub/realtime/client/notices", () => ({ connectRealtimeNotices: () => ({ onNotice, destroy: vi.fn() }) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

it("keeps listening for changes to the latest page when a prior session answer arrives late", async () => {
  const origin = "https://site.example.com"
  const parentWindow = window.open()!
  vi.stubGlobal("parent", parentWindow)
  document.documentElement.dataset.origin = origin
  document.documentElement.dataset.project = "p-1"
  sessionStorage.setItem("vitehub-comments:p-1:token", "token")
  const previous = deferred<Response>()
  const current = deferred<Response>()
  const fetchSession = vi.fn().mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise)
  vi.stubGlobal("fetch", fetchSession)
  const channel = new MessageChannel()
  const messages = vi.fn()
  channel.port1.onmessage = ({ data }) => messages(data)
  const session = (page: string) => Response.json({ data: {
    user: { id: "reader", name: "Reader" },
    can: { read: true, comment: false, resolve: false },
    realtime: true,
    subject: { kind: "page", id: page },
  } })

  try {
    await import("../src/embed/frame.ts")
    dispatchEvent(new MessageEvent("message", { source: parentWindow, origin, data: { type: embedConnectType }, ports: [channel.port2] }))
    channel.port1.postMessage({ id: 1, method: "session", input: "/previous" })
    channel.port1.postMessage({ id: 2, method: "session", input: "/current" })
    await vi.waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2))

    current.resolve(session("/current"))
    await vi.waitFor(() => expect(onNotice).toHaveBeenCalledOnce())
    previous.resolve(session("/previous"))
    await vi.waitFor(() => expect(messages).toHaveBeenCalledWith(expect.objectContaining({ id: 1, ok: true })))

    const notice = onNotice.mock.calls[0]![0]
    notice({ type: "comments", subject: { kind: "page", id: "/current" } })
    await vi.waitFor(() => expect(messages).toHaveBeenCalledWith({ event: embedChangedEvent }))
  }
  finally {
    channel.port1.close()
    channel.port2.close()
    vi.unstubAllGlobals()
  }
})
