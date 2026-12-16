import { afterEach, describe, expect, it, vi } from "vitest"
import { runInNewContext } from "node:vm"
import { executeHttpRequest as executePackagedHttpRequest } from "../dist/http-request.js"

import {
  defaultHttpMaxResponseBytes,
  defaultHttpRequestTimeout,
  executeHttpRequest,
  maximumHttpMaxResponseBytes,
  normalizeHttpRequest,
  readBoundedHttpBody,
} from "../src/http-request.ts"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("HTTP request", () => {
  it("keeps records with a forged ArrayBuffer tag as JSON", async () => {
    const body = { byteLength: 4, [Symbol.toStringTag]: "ArrayBuffer" }
    let captured: RequestInit | undefined
    await executeHttpRequest({ body, method: "POST", url: "https://example.com/upload" }, {
      fetch: async (_url, init) => {
        captured = init
        return new Response("ok")
      },
      responseType: "text",
    })
    expect(captured?.body).toBe('{"byteLength":4}')
    expect(new Headers(captured?.headers).get("content-type")).toBe("application/json")
  })

  it("normalizes native Blob bodies without reading bytes or shadowed properties", async () => {
    const body = new Blob(["test"], { type: "text/plain" })
    Object.setPrototypeOf(body, null)
    Object.defineProperty(body, "arrayBuffer", { value: () => Promise.reject(new Error("shadowed")) })
    Object.defineProperty(body, "type", { value: "application/evil" })
    Object.defineProperty(body, "slice", { value: () => { throw new Error("shadowed") } })
    const readBytes = vi.spyOn(Blob.prototype, "arrayBuffer")
    const spoof = { size: 4, type: "text/plain", arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) }
    Object.defineProperty(spoof, Symbol.toStringTag, { value: "Blob" })
    let captured: RequestInit | undefined
    const send = vi.fn(async (_url: string, init: RequestInit) => {
      captured = init
      return new Response("ok")
    })

    await executeHttpRequest({ body, method: "POST", url: "https://api.example.com/upload" }, { fetch: send, responseType: "text" })

    expect(readBytes).not.toHaveBeenCalled()
    readBytes.mockRestore()
    expect(captured?.body).toBeInstanceOf(Blob)
    expect(new Response(captured?.body).headers.get("content-type")).toBe("text/plain")
    await expect(new Response(captured?.body).text()).resolves.toBe("test")
    expect(new Headers(captured?.headers).has("content-type")).toBe(false)

    captured = undefined
    await executeHttpRequest({ body: spoof, method: "POST", url: "https://api.example.com/upload" }, { fetch: send, responseType: "text" })
    expect(captured?.body).toBe(JSON.stringify(spoof))
    expect(new Headers(captured?.headers).get("content-type")).toBe("application/json")
  })

  it("sends through a custom fetch and never calls the global fetch", async () => {
    const global = vi.fn(async () => new Response("unexpected"))
    vi.stubGlobal("fetch", global)
    const send = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ ok: true }), {
      headers: { "content-type": "application/json" },
      status: 200,
    }))

    const result = await executeHttpRequest({ query: { page: "2" }, url: "https://api.example.com/items" }, { fetch: send })

    expect(global).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]?.[0]).toBe("https://api.example.com/items?page=2")
    expect(result.data).toEqual({ ok: true })
  })

  it("does not retry a fetch rejection excluded by the caller", async () => {
    const failure = new Error("policy rejected")
    const send = vi.fn(async () => { throw failure })
    const retryFetchError = vi.fn(() => false)
    await expect(executeHttpRequest({ url: "https://api.example.com/items" }, { fetch: send, retryFetchError })).rejects.toBe(failure)
    expect(send).toHaveBeenCalledOnce()
    expect(retryFetchError).toHaveBeenCalledWith(failure)
  })

  it("applies cookies to fetch while redacting them from summaries", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), {
      headers: { "content-type": "application/json" },
      status: 200,
    }))
    vi.stubGlobal("fetch", fetch)

    const result = await executeHttpRequest({
      cookies: {
        sid: "secret",
        workspace: "portal",
      },
      headers: {
        authorization: "Bearer token",
        cookie: "locale=en",
      },
      query: { region: "eu" },
      url: "https://portal.example.com/inventory?cached=1",
    })

    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("https://portal.example.com/inventory?cached=1&region=eu")
    expect(new Headers(init.headers).get("cookie")).toBe("locale=en; sid=secret; workspace=portal")
    expect(result.summary).toMatchObject({
      cookies: "redacted",
      hasQuery: true,
      headers: "redacted",
      url: "https://portal.example.com/inventory",
    })
  })

  it("retries safe requests without retrying writes", async () => {
    const unavailable = new Error("unavailable")
    const fetch = vi.fn()
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce(new Response("ok"))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ url: "https://example.com" }, { responseType: "text" }))
      .resolves.toMatchObject({ data: "ok", status: 200 })
    expect(fetch).toHaveBeenCalledTimes(2)

    fetch.mockClear()
    fetch.mockRejectedValueOnce(unavailable)
    await expect(executeHttpRequest({ method: "POST", url: "https://example.com" }))
      .rejects.toBe(unavailable)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("retries only transient response statuses", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("ok"))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ url: "https://example.com/missing" }, { responseType: "text" }))
      .rejects.toMatchObject({ message: "[vitehub] HTTP request failed with status 404." })
    expect(fetch).toHaveBeenCalledOnce()

    await expect(executeHttpRequest({ url: "https://example.com/transient" }, { responseType: "text" }))
      .resolves.toMatchObject({ data: "ok", status: 200 })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("reports response status without waiting for body cancellation", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status: 404 }))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ timeout: 10, url: "https://example.com/missing" }, { responseType: "text" }))
      .rejects.toMatchObject({ message: "[vitehub] HTTP request failed with status 404." })
    expect(fetch).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("rejects a streamed response above the configured byte limit without retrying", async () => {
    const cancel = vi.fn()
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      cancel,
      start(controller) {
        controller.enqueue(new TextEncoder().encode("1234"))
      },
    })))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes: 3, url: "https://example.com/large" }, { responseType: "text" }))
      .rejects.toThrow("response exceeds")
    expect(fetch).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("rejects an oversized Content-Length before reading and cancels the body", async () => {
    const cancel = vi.fn()
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), {
      headers: { "content-length": "4" },
    }))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes: 3, url: "https://example.com/declared-large" }))
      .rejects.toThrow("configured 3-byte limit")
    expect(fetch).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([
    ["declared", { "content-length": "4" }],
    ["streamed", undefined],
  ])("reports a %s size failure without waiting for stream cancellation", async (_, headers) => {
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      cancel,
      start(controller) {
        controller.enqueue(new TextEncoder().encode("1234"))
      },
    }), { headers }))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes: 3, timeout: 10, url: "https://example.com/large" }))
      .rejects.toThrow("configured 3-byte limit")
    expect(fetch).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("allows an oversized Content-Length on an empty HEAD response", async () => {
    const fetch = vi.fn(async () => new Response(null, {
      headers: { "content-length": "4" },
    }))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes: 3, method: "HEAD", url: "https://example.com/head" }))
      .resolves.toMatchObject({ data: undefined })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("counts decoded bytes instead of rejecting an encoded Content-Length", async () => {
    const fetch = vi.fn(async () => new Response("123", {
      headers: {
        "content-encoding": "gzip",
        "content-length": "4",
      },
    }))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes: 3, url: "https://example.com/compressed" }, { responseType: "text" }))
      .resolves.toMatchObject({ data: "123" })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("counts streamed bytes when Content-Length is missing or understated", async () => {
    for (const contentLength of [undefined, "2"]) {
      const cancel = vi.fn()
      const headers = contentLength ? { "content-length": contentLength } : undefined
      const fetch = vi.fn(async () => new Response(new ReadableStream({
        cancel,
        start(controller) {
          controller.enqueue(new TextEncoder().encode("1234"))
        },
      }), { headers }))
      vi.stubGlobal("fetch", fetch)

      await expect(executeHttpRequest({ maxResponseBytes: 3, url: "https://example.com/stream" }, { responseType: "text" }))
        .rejects.toThrow("configured 3-byte limit")
      expect(cancel).toHaveBeenCalledOnce()
    }
  })

  it("decodes bounded text and JSON through the Node WHATWG Response path", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("hello"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes: 5, url: "https://example.com/text" }, { responseType: "text" }))
      .resolves.toMatchObject({ data: "hello" })
    await expect(executeHttpRequest({ maxResponseBytes: 11, url: "https://example.com/json" }))
      .resolves.toMatchObject({ data: { ok: true } })
  })

  it("decodes bounded arrayBuffer and blob responses without bypassing the reader", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])))
      .mockResolvedValueOnce(new Response("blob", { headers: { "content-type": "text/custom" } }))
    vi.stubGlobal("fetch", fetch)

    const arrayBuffer = await executeHttpRequest({ maxResponseBytes: 3, url: "https://example.com/buffer" }, { responseType: "arrayBuffer" })
    expect(arrayBuffer.data).toBeInstanceOf(ArrayBuffer)
    if (!(arrayBuffer.data instanceof ArrayBuffer)) throw new TypeError("Expected an ArrayBuffer response")
    expect(new Uint8Array(arrayBuffer.data)).toEqual(new Uint8Array([1, 2, 3]))
    const blob = await executeHttpRequest({ maxResponseBytes: 4, url: "https://example.com/blob" }, { responseType: "blob" })
    expect(blob.data).toBeInstanceOf(Blob)
    if (!(blob.data instanceof Blob)) throw new TypeError("Expected a Blob response")
    expect(blob.data.type).toBe("text/custom")
    await expect(blob.data.text()).resolves.toBe("blob")
  })

  it("does not retry deterministic response schema failures", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: false })))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ url: "https://example.com/schema" }, {
      schema: {
        "~standard": {
          validate: () => ({ issues: ["expected ok"] }),
        },
      },
    })).rejects.toThrow("Invalid HTTP response")
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("stops the request timeout before asynchronous response schema validation", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true })))
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ timeout: 1, url: "https://example.com/schema" }, {
      schema: {
        "~standard": {
          validate: async value => new Promise(resolve => setTimeout(() => resolve({ value }), 10)),
        },
      },
    })).resolves.toMatchObject({ data: { ok: true } })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("normalizes safe outbound defaults", () => {
    expect(normalizeHttpRequest({ url: "https://example.com" })).toMatchObject({
      maxResponseBytes: defaultHttpMaxResponseBytes,
      timeout: defaultHttpRequestTimeout,
    })
  })

  it("ignores inherited request options", async () => {
    const send = vi.fn(async () => new Response("ok"))
    const definition = Object.assign(Object.create({ method: "POST", timeout: 1, maxResponseBytes: 1 }), {
      url: "https://example.com",
    }) as { url: string }

    await expect(executeHttpRequest(definition, { fetch: send, responseType: "text" }))
      .resolves.toMatchObject({ data: "ok" })
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]?.[1]?.method).toBe("GET")
  })

  it("interrupts an active request with the caller's exact abort reason", async () => {
    const reason = new Error("caller stopped")
    const controller = new AbortController()
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
    }))
    vi.stubGlobal("fetch", fetch)

    const request = executeHttpRequest(
      { url: "https://example.com" },
      { signal: controller.signal },
    )
    controller.abort(reason)

    await expect(request).rejects.toBe(reason)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("keeps cancellation active while consuming the response body", async () => {
    const reason = new Error("stop response body")
    const controller = new AbortController()
    let bodyStarted!: () => void
    const started = new Promise<void>(resolve => bodyStarted = resolve)
    let fetchSignal: AbortSignal | undefined
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined
      return new Response(new ReadableStream({
        start(stream) {
          bodyStarted()
          fetchSignal?.addEventListener("abort", () => stream.error(fetchSignal?.reason), { once: true })
        },
      }))
    })
    vi.stubGlobal("fetch", fetch)

    const request = executeHttpRequest(
      { url: "https://example.com/stream" },
      { responseType: "text", signal: controller.signal },
    )
    await started
    controller.abort(reason)

    await expect(request).rejects.toBe(reason)
    expect(fetchSignal?.aborted).toBe(true)
  })

  it("interrupts timed out fetches without retaining a timer", async () => {
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
    }))
    vi.stubGlobal("fetch", fetch)

    const error = await executeHttpRequest({ timeout: 1, url: "https://example.com" }).catch(error => error)

    expect(error).toMatchObject({ name: "AbortError" })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls.every(call => call[1]?.signal?.aborted)).toBe(true)
  })

  it("cancels response readers when response-body decoding times out", async () => {
    const cancel = vi.fn()
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel })))
    vi.stubGlobal("fetch", fetch)

    const error = await executeHttpRequest({ timeout: 1, url: "https://example.com/slow-body" }, { responseType: "text" })
      .catch(error => error)

    expect(error).toMatchObject({ name: "AbortError" })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2_147_483_648,
  ])("rejects invalid timeout %s before dispatch", async (timeout) => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ timeout, url: "https://example.com" })).rejects.toThrow("positive finite number")
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    maximumHttpMaxResponseBytes + 1,
  ])("rejects invalid maxResponseBytes %s before dispatch", async (maxResponseBytes) => {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)

    await expect(executeHttpRequest({ maxResponseBytes, url: "https://example.com" })).rejects.toThrow("positive safe integer")
    expect(fetch).not.toHaveBeenCalled()
  })
})


it.each([
  ["source", executeHttpRequest],
  ["packaged", executePackagedHttpRequest],
] as const)("sends foreign ArrayBuffer bytes through native fetch from %s", async (_entry, execute) => {
  const { createServer } = await import("node:http")
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ bytes: Array.from(Buffer.concat(chunks)), contentType: request.headers["content-type"] ?? null }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing server address")
    const body: unknown = runInNewContext("new Uint8Array([0, 128, 255, 42]).buffer")
    expect(body).not.toBeInstanceOf(ArrayBuffer)
    const result = await execute({ body, method: "POST", url: `http://127.0.0.1:${address.port}/upload` })
    expect(result.data).toEqual({ bytes: [0, 128, 255, 42], contentType: null })
  }
  finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

it("sends a streamed POST body through native Node fetch", async () => {
  const { createServer } = await import("node:http")
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    response.end(Buffer.concat(chunks))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing server address")
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("streamed upload"))
        controller.close()
      },
    })
    const result = await executeHttpRequest({
      body,
      method: "POST",
      url: `http://127.0.0.1:${address.port}/upload`,
    }, { responseType: "text" })
    expect(result.data).toBe("streamed upload")
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

it("rejects an oversized clone before its original stream is read", async () => {
  const request = new Request("https://example.test", { method: "POST", body: "abc" })
  await expect(readBoundedHttpBody(request.clone(), 2)).resolves.toBeUndefined()
  await expect(request.text()).resolves.toBe("abc")
})
