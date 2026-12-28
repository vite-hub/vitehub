import { describe, expect, it, vi } from "vitest"

import { guardRequest } from "../src/guard.ts"

const origin = "https://site.test"

function post(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return new Request(`${origin}/_vitehub/comments/threads`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, ...headers },
    body: JSON.stringify(body),
  })
}

function streamedPost(text: string, type: string) {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.byteLength) return controller.close()
      controller.enqueue(bytes.slice(offset, offset + 1024))
      offset = Math.min(offset + 1024, bytes.byteLength)
    },
    cancel,
  }, { highWaterMark: 0 })
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "content-type": type, origin },
    body,
    duplex: "half",
  }
  return { request: new Request(`${origin}/_vitehub/comments/threads`, init), cancel }
}

describe("guardRequest", () => {
  it("returns the fields, page, and anchor of a request that passes", async () => {
    const [stopped, guarded] = await guardRequest(post({ body: "Hi", _page: "/docs", _anchor: { selector: "p", exact: "Hi", prefix: "", suffix: "" }, website: "" }), { key: "comments:create" })
    expect(stopped).toBeUndefined()
    expect(guarded).toEqual({ body: { body: "Hi" }, page: "/docs", anchor: { selector: "p", exact: "Hi", prefix: "", suffix: "" }, html: false })
  })

  it("asks the rate limit with the caller's key and policy", async () => {
    const rateLimit = vi.fn(async () => ({ allowed: false }))
    const [stopped] = await guardRequest(post({ body: "Hi" }), { key: "comments:guest", rateLimit: { limit: 10, window: "1h" } }, { rateLimit })
    expect(stopped?.status).toBe(429)
    expect(rateLimit).toHaveBeenCalledWith(expect.any(Request), "comments:guest", { limit: 10, window: "1h" })
  })

  it("runs the app check before the rate limit and body parsing", async () => {
    const rateLimit = vi.fn(async () => ({ allowed: true }))
    const request = post({ body: "Hi" })
    const check = vi.fn(async (incoming: Request) => (await incoming.json()).body === "Hi" ? { status: 401, message: "Sign in." } : undefined)
    const [stopped] = await guardRequest(request, { key: "comments:create", check }, { rateLimit })
    expect(stopped?.status).toBe(401)
    expect(await stopped?.json()).toEqual({ message: "Sign in." })
    expect(rateLimit).not.toHaveBeenCalled()
    const [passed, guarded] = await guardRequest(post({ body: "Yo" }), { key: "comments:create", check }, { rateLimit })
    expect([passed, guarded?.body]).toEqual([undefined, { body: "Yo" }])
    const html = new Request(`${origin}/_vitehub/forms/contact`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", origin, referer: `${origin}/pricing` }, body: "message=Hi" })
    const [back] = await guardRequest(html, { key: "form:contact", check: () => ({ status: 403, message: "No." }) })
    expect([back?.status, back?.headers.get("location")]).toEqual([303, "/pricing?form=error"])
  })

  it.each(["text", "json", "formData"] as const)("bounds a chunked body before the app check can call %s()", async (read) => {
    const text = "x".repeat(8192)
    const form = read === "formData"
    const { request, cancel } = streamedPost(form ? `body=${text}` : JSON.stringify({ body: text }), form ? "application/x-www-form-urlencoded" : "application/json")
    const check = vi.fn(async (incoming: Request) => {
      await incoming[read]()
      return { status: 401, message: "Sign in." }
    })
    const rateLimit = vi.fn(async () => ({ allowed: true }))
    const [stopped] = await guardRequest(request, { key: "comments:create", maxBytes: 2048, check }, { rateLimit })
    expect(stopped?.status).toBe(413)
    expect(check).not.toHaveBeenCalled()
    expect(rateLimit).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each(["urlencoded", "multipart"])("lets the app check read bounded %s data before the guard parses it", async (encoding) => {
    const body = encoding === "multipart" ? new FormData() : new URLSearchParams()
    body.set("body", "Hi")
    const request = new Request(`${origin}/write`, { method: "POST", headers: { origin }, body })
    const check = vi.fn(async (incoming: Request) => {
      expect(incoming.url).toBe(request.url)
      expect(incoming.headers.get("origin")).toBe(origin)
      expect((await incoming.formData()).get("body")).toBe("Hi")
      return undefined
    })
    const [stopped, guarded] = await guardRequest(request, { key: "comments:create", maxBytes: 2048, check })
    expect(stopped).toBeUndefined()
    expect(guarded?.body).toEqual({ body: "Hi" })
    expect(check).toHaveBeenCalledOnce()
  })

  it("preserves multipart file bytes for an app check that refuses the request", async () => {
    const bytes = new Uint8Array([0, 128, 255])
    const body = new FormData()
    body.set("file", new Blob([bytes]), "sample.bin")
    const request = new Request(`${origin}/write`, { method: "POST", headers: { origin }, body })
    const check = async (incoming: Request) => {
      const file = (await incoming.formData()).get("file")
      expect(file).toBeInstanceOf(File)
      if (file instanceof File) expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
      return { status: 403, message: "No files." }
    }
    const rateLimit = vi.fn(async () => ({ allowed: true }))
    const [stopped] = await guardRequest(request, { key: "comments:create", maxBytes: 2048, check }, { rateLimit })
    expect(stopped?.status).toBe(403)
    expect(rateLimit).not.toHaveBeenCalled()
  })

  it("stops other origins, a filled honeypot, and large bodies, and can turn the honeypot off", async () => {
    expect((await guardRequest(post({}, { origin: "https://evil.test" }), { key: "k" }))[0]?.status).toBe(403)
    expect((await guardRequest(post({ website: "x" }), { key: "k" }))[0]?.status).toBe(202)
    expect((await guardRequest(post({ text: "x".repeat(3000) }), { key: "k", maxBytes: 2048 }))[0]?.status).toBe(413)
    const [, kept] = await guardRequest(post({ website: "https://ada.dev" }), { key: "k", honeypot: false })
    expect(kept?.body).toEqual({ website: "https://ada.dev" })
  })

  it("decodes URL-encoded and multipart fields named after Object.prototype keys without prototype lookup", async () => {
    const urlEncoded = new Request(`${origin}/_vitehub/forms/contact`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin },
      body: "toString=label&constructor=acme&valueOf=first&valueOf=second&valueOf=first",
    })
    const [stopped, guarded] = await guardRequest(urlEncoded, { key: "form:contact" })
    expect(stopped).toBeUndefined()
    expect(guarded?.body).toEqual({
      toString: "label",
      constructor: "acme",
      valueOf: ["first", "second", "first"],
    })

    const formData = new FormData()
    formData.append("toString", "label")
    const multipart = new Request(`${origin}/_vitehub/forms/contact`, {
      method: "POST",
      headers: { origin },
      body: formData,
    })
    const [multipartStopped, multipartGuarded] = await guardRequest(multipart, { key: "form:contact" })
    expect(multipartStopped).toBeUndefined()
    expect(multipartGuarded?.body).toEqual({ toString: "label" })
  })

  it("skips cloning the Request when no app check is configured and clones when check is provided", async () => {
    const withoutCheck = post({ body: "Hi" })
    const withCheck = post({ body: "Hi" })
    const OriginalRequest = globalThis.Request
    const requestSpy = vi.fn(function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      return new OriginalRequest(input, init)
    }) as unknown as typeof Request
    vi.stubGlobal("Request", requestSpy)
    try {
      const [stoppedA, guardedA] = await guardRequest(withoutCheck, { key: "comments:create" })
      expect(stoppedA).toBeUndefined()
      expect(guardedA?.body).toEqual({ body: "Hi" })
      expect(requestSpy).not.toHaveBeenCalled()

      const check = vi.fn(async (incoming: Request) => {
        expect(await incoming.json()).toEqual({ body: "Hi" })
        return undefined
      })
      const [stoppedB, guardedB] = await guardRequest(withCheck, { key: "comments:create", check })
      expect(stoppedB).toBeUndefined()
      expect(guardedB?.body).toEqual({ body: "Hi" })
      expect(requestSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("decodes sequential UTF-8 and BOM-prefixed bodies cleanly with the shared TextDecoder", async () => {
    const bomPayload = new TextEncoder().encode(`\uFEFF${JSON.stringify({ body: "Héllo 🚀" })}`)
    const bomRequest = new Request(`${origin}/_vitehub/comments/threads`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: bomPayload,
    })
    const [stopped1, guarded1] = await guardRequest(bomRequest, { key: "comments:create" })
    expect(stopped1).toBeUndefined()
    expect(guarded1?.body).toEqual({ body: "Héllo 🚀" })

    const [stopped2, guarded2] = await guardRequest(post({ body: "café — 日本語" }), { key: "comments:create" })
    expect(stopped2).toBeUndefined()
    expect(guarded2?.body).toEqual({ body: "café — 日本語" })
  })
})
