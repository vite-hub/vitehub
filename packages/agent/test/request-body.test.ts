import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

import { defineAgent } from "../src/index.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"
import { captureAgentInboundBody, maximumAgentInboundBodyBytes } from "../src/server/request-body.ts"
import { verifyAgentWebhookRequest } from "../src/trigger-runtime.ts"

const encoder = new TextEncoder()

function streamingRequest(chunks: string[], headers?: Record<string, string>) {
  const cancel = vi.fn()
  let index = 0
  const body = new ReadableStream<Uint8Array>({
    cancel,
    pull(controller) {
      const value = chunks[index++]
      if (value === undefined) controller.close()
      else controller.enqueue(encoder.encode(value))
    },
  })
  const init: RequestInit & { duplex: "half" } = {
    body,
    headers,
    method: "POST",
    duplex: "half",
  }
  const request = new Request("https://example.com/webhook", init)
  return { cancel, request }
}

describe("Agent inbound request bodies", () => {
  it.each([
    ["Node", {}],
    ["Cloudflare", { cloudflare: { env: {} } }],
    ["Vercel", { runtime: "vercel" }],
  ])("rejects a declared body larger than the route limit on the %s Request path", async (_host, runtimeOptions) => {
    const body = JSON.stringify({ messages: [{ id: "message-1", parts: [{ text: "hello", type: "text" }], role: "user" }] })
    const run = vi.fn(() => "unused")
    const handler = createChannelChatRouteHandler(
      defineAgent({ driver: { run } }) as never,
    )
    const options = { agentName: "support", maxBodyBytes: body.length - 1, ...runtimeOptions } as never
    const response = await handler(new Request("https://example.com/_vitehub/agents/support/chat", {
      body,
      headers: { "content-length": String(body.length), "content-type": "application/json" },
      method: "POST",
    }), options)

    expect(response.status).toBe(413)
    expect(run).not.toHaveBeenCalled()
  })

  it("accepts an exact Content-Length and preserves the captured bytes", async () => {
    const raw = "{\"value\":\"ø\"}"
    const bytes = encoder.encode(raw)
    const captured = await captureAgentInboundBody(new Request("https://example.com/webhook", {
      body: bytes,
      headers: { "content-length": String(bytes.byteLength) },
      method: "POST",
    }), bytes.byteLength)

    expect(captured.bytes).toEqual(bytes)
    expect(captured.text).toBe(raw)
    await expect(captured.request.arrayBuffer()).resolves.toEqual(bytes.buffer)
  })

  it("preserves host metadata on the replayable request", async () => {
    const request = new Request("https://example.com/webhook", {
      body: "payload",
      method: "POST",
      referrer: "https://referrer.example.com/path",
      referrerPolicy: "origin",
    })
    const cf = { colo: "SJC" }
    Object.defineProperty(request, "cf", { enumerable: true, value: cf })

    const captured = await captureAgentInboundBody(request)

    expect(Reflect.get(captured.request, "cf")).toBe(cf)
    expect(captured.request.referrer).toBe(request.referrer)
    expect(captured.request.referrerPolicy).toBe(request.referrerPolicy)
    await expect(captured.request.text()).resolves.toBe("payload")
  })

  it("replays a present zero-byte body after capture", async () => {
    const captured = await captureAgentInboundBody(new Request("https://example.com/webhook", {
      body: "",
      method: "POST",
    }))

    expect(captured.bytes).toHaveLength(0)
    await expect(captured.request.text()).resolves.toBe("")
  })

  it.each([
    ["absent", undefined],
    ["lying", "1"],
  ])("counts a chunked body when Content-Length is %s", async (_case, contentLength) => {
    const { cancel, request } = streamingRequest(["12", "34"], contentLength ? { "content-length": contentLength } : undefined)
    await expect(captureAgentInboundBody(request, 3)).rejects.toMatchObject({ statusCode: 413 })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("answers 413 promptly on a cloned streaming request while the sibling branch stays unread", async () => {
    const cancel = vi.fn()
    const chunks = ["12", "34"]
    let index = 0
    const body = new ReadableStream<Uint8Array>({
      cancel,
      pull(controller) {
        const value = chunks[index++]
        if (value !== undefined) controller.enqueue(encoder.encode(value))
      },
    })
    const init: RequestInit & { duplex: "half" } = { body, duplex: "half", method: "POST" }
    const request = new Request("https://example.com/_vitehub/agents/support/chat", init)
    const sibling = request.clone()
    const handler = createChannelChatRouteHandler(
      defineAgent({ driver: { run: () => "unused" } }) as never,
    )
    const outcome = await Promise.race([
      handler(request, { agentName: "support", maxBodyBytes: 3 } as never),
      new Promise<"timed-out">(resolve => setTimeout(() => resolve("timed-out"), 250)),
    ])

    expect(outcome).not.toBe("timed-out")
    expect((outcome as Response).status).toBe(413)
    expect(cancel).not.toHaveBeenCalled()

    await sibling.body?.cancel()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("answers 413 promptly for a cloned request with an oversized Content-Length while the sibling stays unread", async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      cancel,
      pull() {},
    })
    const init: RequestInit & { duplex: "half" } = { body, duplex: "half", headers: { "content-length": "4" }, method: "POST" }
    const request = new Request("https://example.com/webhook", init)
    const sibling = request.clone()
    const outcome = await Promise.race([
      captureAgentInboundBody(request, 3).then(() => "resolved", error => error),
      new Promise<"timed-out">(resolve => setTimeout(() => resolve("timed-out"), 250)),
    ])

    expect(outcome).not.toBe("timed-out")
    expect(outcome).toMatchObject({ statusCode: 413 })
    expect(cancel).not.toHaveBeenCalled()

    await sibling.body?.cancel()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("cancels a slow stream when the client aborts", async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    let timer: ReturnType<typeof setTimeout> | undefined
    const body = new ReadableStream<Uint8Array>({
      cancel(reason) {
        if (timer) clearTimeout(timer)
        cancel(reason)
        return Promise.reject(new Error("host stream cancellation failed"))
      },
      pull(stream) {
        timer = setTimeout(() => stream.enqueue(encoder.encode("later")), 100)
      },
    })
    const init: RequestInit & { duplex: "half" } = {
      body,
      method: "POST",
      signal: controller.signal,
      duplex: "half",
    }
    const request = new Request("https://example.com/webhook", init)
    const captured = captureAgentInboundBody(request, 100)
    controller.abort(new Error("client disconnected"))

    await expect(captured).rejects.toMatchObject({ statusCode: 499 })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("answers 499 without reading when the client is already gone", async () => {
    const controller = new AbortController()
    controller.abort(new DOMException("This operation was aborted", "AbortError"))
    const request = new Request("https://example.com/webhook", { body: "{}", method: "POST", signal: controller.signal })
    await expect(captureAgentInboundBody(request, 100)).rejects.toMatchObject({ statusCode: 499 })
  })

  it.each([true, false])("classifies a rejected body read with request abort: %s", async (aborted) => {
    const controller = new AbortController()
    const failure = Object.assign(new Error("body stream failed"), { code: "ABORT_ERR" })
    const body = new ReadableStream<Uint8Array>({
      pull(stream) {
        stream.error(failure)
        if (aborted) controller.abort()
      },
    })
    const init: RequestInit & { duplex: "half" } = {
      body,
      method: "POST",
      signal: controller.signal,
      duplex: "half",
    }
    const captured = captureAgentInboundBody(new Request("https://example.com/webhook", init))
    if (aborted) await expect(captured).rejects.toMatchObject({ statusCode: 499 })
    else await expect(captured).rejects.toBe(failure)
  })

  it("rejects malformed JSON after the bounded capture", async () => {
    const handler = createChannelChatRouteHandler(
      defineAgent({ driver: { run: () => "unused" } }) as never,
    )
    const options = { maxBodyBytes: 100 } as never
    const response = await handler(new Request("https://example.com/_vitehub/agents/support/chat", {
      body: "{not-json",
      method: "POST",
    }), options)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: "Malformed agent chat payload." })
  })

  it("verifies GitHub signatures against the original bytes", async () => {
    const secret = "secret-token"
    const bytes = new Uint8Array([0xff, 0x00, 0x61])
    const signature = `sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`
    const request = new Request("https://example.com/webhook", {
      body: bytes,
      headers: { "x-hub-signature-256": signature },
      method: "POST",
    })

    await expect(verifyAgentWebhookRequest([{
      id: "github",
      provider: "github",
      secretHeader: "x-hub-signature-256",
      secret: () => secret,
      signature: "github",
    }], request)).resolves.toMatchObject({ verified: true })
  })

  it("rejects limits above the package safety ceiling", async () => {
    await expect(captureAgentInboundBody(new Request("https://example.com", { method: "POST" }), maximumAgentInboundBodyBytes + 1))
      .rejects.toThrow("maxBodyBytes")
  })
})
