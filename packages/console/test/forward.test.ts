import { consoleBodySha256, consoleSignatureWindowSeconds, createConsoleKeyPair, readConsolePublicKeys, verifyConsoleSignature } from "@vite-hub/internal/console-signature"
import { describe, expect, it, vi } from "vitest"

import { forwardContentRoom } from "../server/utils/live-forward.ts"
import { forwardProjectRequest, maxForwardBodyBytes } from "../src/forward.ts"
import { operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

import type { ConsoleCaller } from "@vite-hub/internal/console-signature"

const pair = await createConsoleKeyPair()
const caller: ConsoleCaller = { team: { id: "team-1", role: "owner" }, user: { email: "ada@example.com", id: "user-1", name: "Ada" }, via: "console" }
const target = { caller, key: { name: "CONSOLE_3F9A12BC", privateKey: pair.privateKey }, url: "https://app.example.com/portal" }
const rpc = "/_vitehub/rpc/project.get"

function upstream(response: Response = Response.json({ ok: true })) {
  return vi.fn<typeof fetch>(async () => response)
}

function call(init: RequestInit & { headers?: Record<string, string> } = {}): Request {
  return new Request("https://console.example.com/p/1/_vitehub/rpc/project.get", { method: "POST", body: "{}", ...init })
}

describe("forwardProjectRequest", () => {
  it("signs the call for the person, and sends no cookie, Origin, or Authorization of the page", async () => {
    const send = upstream()
    const body = JSON.stringify({})
    const response = await forwardProjectRequest(call({
      body,
      headers: { "authorization": "Bearer page", "content-type": "application/json", "cookie": "session=1", "origin": "https://console.example.com", "x-vitehub-console": "1" },
    }), target, "/_vitehub/rpc/project.get?x=1", send)
    expect(response.status).toBe(200)
    const [url, init] = send.mock.calls[0]!
    expect(String(url)).toBe("https://app.example.com/portal/_vitehub/rpc/project.get?x=1")
    const headers = new Headers(init?.headers)
    const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC: pair.publicKey })
    if (!(keys instanceof Map)) throw new Error(keys.message)
    const sent = new Uint8Array(await new Response(init?.body).arrayBuffer())
    await expect(verifyConsoleSignature({ headers, keys, method: "POST", origin: "https://app.example.com", url: String(url) })).resolves.toEqual({
      bodySha256: await consoleBodySha256(sent),
      caller,
      key: "CONSOLE_3F9A12BC",
      ok: true,
    })
    expect(new TextDecoder().decode(sent)).toBe(body)
    expect(headers.has("authorization")).toBe(false)
    expect(headers.get("x-vitehub-console")).toBe("1")
    expect(headers.get("content-type")).toBe("application/json")
    expect(headers.has("cookie")).toBe(false)
    expect(headers.has("origin")).toBe(false)
    expect(init?.redirect).toBe("manual")
    expect(init?.method).toBe("POST")
  })

  it("asks to upgrade an app that is older than the operation paths", async () => {
    const old = { code: "CONSOLE_NOT_FOUND", docs: "https://vitehub.dev/docs/console/limits-and-errors#error-codes", fix: "Reload the Console to see the current data.", message: "Nothing serves this path. ViteHub routes below /_vitehub have their own paths.", ok: false, status: 404 }
    const response = await forwardProjectRequest(call(), target, rpc, upstream(Response.json(old, { status: 404 })))
    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({ changed: "no", failure: { code: "CONSOLE_FORWARD_APP_OUTDATED", fix: "Upgrade vite-hub in the app and deploy it again.", status: 502 }, ok: false, operation: "project.get" })
  })

  it("passes on the 404 of an operation that the app does not serve", async () => {
    const response = await forwardProjectRequest(call(), target, rpc, upstream(operationRpcResponse(`${target.url}${rpc}`, { failure: { code: "WHOCALLS_UNKNOWN_OPERATION", status: 404, why: "No operation." }, ok: false })))
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ failure: { code: "WHOCALLS_UNKNOWN_OPERATION" } })
  })

  it("preserves a key mismatch from an app that supports section limits", async () => {
    const refusal = { changed: "no", durationMs: 0, failure: { code: "CONSOLE_SIGNATURE_INVALID", status: 401, why: "The signature does not match the request, or it was made with another key than `VITEHUB_CONSOLE_PUBLIC_KEY_CONSOLE_3F9A12BC`." }, ok: false, operation: "project.get" }
    const response = await forwardProjectRequest(call(), { ...target, caller: { ...caller, sections: ["comments:read"] } }, rpc, upstream(Response.json(refusal, { status: 401 })))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual(refusal)
  })

  it("sends the Console route", async () => {
    const send = upstream()
    expect((await forwardProjectRequest(call(), target, rpc, send)).status).toBe(200)
  })

  it.each([
    "/_vitehub",
    "/_vitehub/",
    "/_vitehub/kv",
    "/_vitehub/sign-in",
    "/_vitehub/mcp",
    "/_vitehub/api/env/manage",
    "/_vitehub/env/manage",
    "/_vitehub/page/tools",
    "/_vitehub/auth/manage",
    "/_vitehub/rpc",
    "/_vitehub/rpc/",
    "/_vitehub/rpc/__call",
    "/_vitehub/rpc/project.get/x",
    "/api/users",
    "/_vitehub/api/../../admin",
    "/_vitehub/api/%2e%2e/%2e%2e/admin",
    "//evil.example.com/_vitehub/rpc/project.get",
  ])("does not send %s", async (path) => {
    const send = upstream()
    const response = await forwardProjectRequest(call(), target, path, send)
    expect(response.status).toBe(404)
    expect(send).not.toHaveBeenCalled()
  })

  it.each(["GET", "PUT", "DELETE", "PATCH"])("does not send %s", async (method) => {
    const send = upstream()
    const request = new Request("https://console.example.com/p/1/_vitehub/rpc/project.get", { method, ...(method === "GET" ? {} : { body: "{}" }) })
    expect((await forwardProjectRequest(request, target, rpc, send)).status).toBe(405)
    expect(send).not.toHaveBeenCalled()
  })

  it("sends a 9 MiB file as base64, and refuses a larger body", async () => {
    const accepted = upstream()
    const file = JSON.stringify({ data: Buffer.alloc(9 * 1024 * 1024).toString("base64"), filename: "a.bin", section: "content" })
    expect((await forwardProjectRequest(call({ body: file }), target, "/_vitehub/rpc/media.upload", accepted)).status).toBe(200)
    const send = upstream()
    const response = await forwardProjectRequest(call({ body: new Uint8Array(maxForwardBodyBytes + 1) }), target, "/_vitehub/rpc/media.upload", send)
    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toMatchObject({ failure: { code: "CONSOLE_FORWARD_TOO_LARGE", status: 413 }, ok: false, operation: "media.upload" })
    expect(send).not.toHaveBeenCalled()
  })

  it("keeps the project's status and body, and drops its cookies", async () => {
    const send = upstream(new Response("{\"code\":\"CONSOLE_KEY_UNKNOWN\"}", {
      headers: { "content-type": "application/json", "set-cookie": "a=1", "www-authenticate": "VitehubSignature realm=\"vitehub-console\"" },
      status: 401,
    }))
    const response = await forwardProjectRequest(call(), target, rpc, send)
    expect(response.status).toBe(401)
    expect(response.headers.get("content-type")).toBe("application/json")
    expect(response.headers.has("set-cookie")).toBe(false)
    expect(response.headers.get("www-authenticate")).toBe("VitehubSignature realm=\"vitehub-console\"")
    await expect(response.json()).resolves.toEqual({ code: "CONSOLE_KEY_UNKNOWN" })
  })

  it.each([
    "text/html; charset=utf-8",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/javascript",
    "application/javascript",
    null,
  ])("contains project content with media type %s", async (type) => {
    const body = "<script>fetch('/api/projects')</script>"
    const headers = new Headers({
      "content-disposition": "inline",
      "content-security-policy": "default-src * 'unsafe-inline'",
      "x-content-type-options": "invalid",
    })
    if (type) headers.set("content-type", type)
    const send = upstream(new Response(new TextEncoder().encode(body), { headers }))
    const response = await forwardProjectRequest(call(), target, rpc, send)

    expect(response.headers.get("content-type")).toBe("application/octet-stream")
    expect(response.headers.get("content-disposition")).toBe("attachment")
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'; frame-ancestors 'none'")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    await expect(response.text()).resolves.toBe(body)
  })

  it("keeps binary Operations responses readable by the client", async () => {
    const body = new Uint8Array([0, 255, 60, 62])
    const send = upstream(new Response(body, { headers: { "content-type": "application/octet-stream" } }))
    const response = await forwardProjectRequest(call(), target, rpc, send)

    expect(response.headers.get("content-type")).toBe("application/octet-stream")
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(body)
  })

  it("forwards If-None-Match and passes through 304 Not Modified with ETag", async () => {
    const send = upstream(new Response(null, { headers: { "cache-control": "no-store", etag: 'W/"abc"' }, status: 304 }))
    const response = await forwardProjectRequest(call({ headers: { "if-none-match": 'W/"abc"' } }), target, rpc, send)
    expect(response.status).toBe(304)
    expect(response.headers.get("etag")).toBe('W/"abc"')
    expect(new Uint8Array(await response.arrayBuffer()).byteLength).toBe(0)
    const [, init] = send.mock.calls[0]!
    expect(new Headers(init?.headers).get("if-none-match")).toBe('W/"abc"')
  })

  it("stops at a redirect, so the signed request does not follow it", async () => {
    const send = upstream(new Response(null, { headers: { location: "http://169.254.169.254/" }, status: 302 }))
    const response = await forwardProjectRequest(call(), target, rpc, send)
    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({ failure: { code: "CONSOLE_FORWARD_REDIRECT", status: 502, why: "app.example.com answered with a redirect to http://169.254.169.254/." }, ok: false })
  })

  it("names Cloudflare Access when it sends the call to its sign-in page", async () => {
    const send = upstream(new Response("302 Found", {
      headers: {
        "location": "https://acme.cloudflareaccess.com/cdn-cgi/access/login/app.example.com?kid=1&redirect_url=%2Fportal%2F_vitehub%2Frpc%2Fproject.get",
        "www-authenticate": "Cloudflare-Access resource_metadata=\"https://app.example.com/.well-known/cloudflare-access-protected-resource/portal/_vitehub/rpc/project.get\"",
      },
      status: 302,
    }))
    const response = await forwardProjectRequest(call(), target, rpc, send)
    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toEqual({
      changed: "no",
      durationMs: 0,
      failure: {
        code: "CONSOLE_FORWARD_REDIRECT",
        fix: "In Cloudflare Zero Trust, delete the Access application that covers app.example.com/portal/_vitehub/rpc/project.get, or add an Access application for that path with a Bypass policy. The Console signs each call, so the app checks it without Access.",
        status: 502,
        why: "Cloudflare Access protects app.example.com/portal/_vitehub/rpc/project.get, so it sent the Console's call to its sign-in page.",
      },
      ok: false,
      operation: "project.get",
    })
  })

  it("says when the project cannot be reached", async () => {
    const send = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed")
    })
    const response = await forwardProjectRequest(call(), target, rpc, send)
    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({ changed: "unknown", failure: { code: "CONSOLE_FORWARD_UNREACHABLE", status: 502, why: "The Console could not reach app.example.com." }, ok: false, operation: "project.get" })
  })
})

describe("signed Content room requests", () => {
  const origin = "https://console.example.com"
  const path = "/p/1/_vitehub/realtime/content/blog/folder/post"
  const body = Uint8Array.of(0, 0xFE, 1)

  it("closes the peer when the Worker cannot upgrade the project connection", async () => {
    const peer = { close: vi.fn() }
    const room = new Request(origin + path + "?clientId=42", { headers: { origin, upgrade: "websocket" } })
    Object.assign(room, { runtime: { cloudflare: { env: {} } } })
    vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }))
    try {
      const response = await forwardContentRoom(room, target) as Response & { crossws: { open(p: typeof peer): Promise<void> } }
      await response.crossws.open(peer)
      expect(peer.close).toHaveBeenCalledOnce()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(["node", "worker"])("signs a %s handshake, relays queued updates and expires the connection", async (host) => {
    const peer = { close: vi.fn(), send: vi.fn() }
    class Socket extends EventTarget {
      static OPEN = 1
      readyState = 0
      bufferedAmount = 0
      accept = vi.fn(() => { this.readyState = Socket.OPEN })
      close = vi.fn()
      send = vi.fn()
    }
    const socket = new Socket()
    const worker = host === "worker"
    const connect = vi.fn()
    vi.stubGlobal("WebSocket", class extends Socket {
      constructor(url: URL, init: object) {
        super()
        connect(url.href, init)
        return socket
      }
    })
    vi.stubGlobal("fetch", async (url: URL, init: object) => {
      connect(url.href, init)
      return { webSocket: socket }
    })
    vi.useFakeTimers()
    try {
      const room = new Request(origin + path + "?clientId=42", { headers: { authorization: "Bearer token", cookie: "session=private", origin, upgrade: "websocket" } })
      if (worker) Object.assign(room, { runtime: { cloudflare: { env: {} } } })
      const response = await forwardContentRoom(room, target) as Response & { crossws: {
        open(p: typeof peer): Promise<void>
        message(p: typeof peer, message: { uint8Array(): Uint8Array }): void
      } }
      const opening = response.crossws.open(peer)
      response.crossws.message(peer, { uint8Array: () => body })
      await opening
      const [address, init] = connect.mock.calls[0]!
      const project = "https://app.example.com/portal/_vitehub/realtime/content/blog/folder/post?clientId=42"
      expect(address).toBe(worker ? project : project.replace("https:", "wss:"))
      const headers = new Headers(init.headers)
      expect(headers.has("cookie")).toBe(false)
      expect(headers.has("authorization")).toBe(false)
      const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC: pair.publicKey })
      if (!(keys instanceof Map)) throw new Error(keys.message)
      await expect(verifyConsoleSignature({ headers, keys, method: "GET", origin: "https://app.example.com", url: project })).resolves.toMatchObject({ ok: true, caller })
      if (worker) {
        expect(socket.accept).toHaveBeenCalledOnce()
        expect(init.redirect).toBe("manual")
      }
      else {
        expect(socket.send).not.toHaveBeenCalled()
        socket.readyState = Socket.OPEN
        socket.dispatchEvent(new Event("open"))
      }
      expect(socket.send).toHaveBeenCalledExactlyOnceWith(body)
      socket.dispatchEvent(Object.assign(new Event("message"), { data: body.buffer }))
      expect(peer.send).toHaveBeenCalledExactlyOnceWith(body)
      const ping = new TextEncoder().encode("ping")
      response.crossws.message(peer, { uint8Array: () => ping })
      expect(socket.send).toHaveBeenLastCalledWith(ping)
      socket.dispatchEvent(new MessageEvent("message", { data: "pong" }))
      expect(peer.send).toHaveBeenLastCalledWith("pong")
      expect(peer.close).not.toHaveBeenCalled()
      vi.advanceTimersByTime(consoleSignatureWindowSeconds * 1000)
      expect(socket.close).toHaveBeenCalledOnce()
      expect(peer.close).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it("binds the body to the mounted app and strips credentials and response cookies", async () => {
    const send = upstream(Response.json({ digest: "saved" }, { headers: { "set-cookie": "app=private" } }))
    vi.stubGlobal("fetch", send)
    try {
      const request = new Request(origin + path + "?document=save", {
        body,
        headers: { authorization: "Bearer token", cookie: "session=private", origin },
        method: "POST",
      })
      const response = await forwardContentRoom(request, target)
      expect(response.status).toBe(200)
      expect(response.headers.has("set-cookie")).toBe(false)
      const [url, init] = send.mock.calls[0]!
      expect(String(url)).toBe("https://app.example.com/portal/_vitehub/realtime/content/blog/folder/post?document=save")
      const headers = new Headers(init?.headers)
      expect([...headers.keys()]).toEqual(["x-vitehub-caller", "x-vitehub-signature"])
      expect(init?.redirect).toBe("manual")
      const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC: pair.publicKey })
      if (!(keys instanceof Map)) throw new Error(keys.message)
      const result = await verifyConsoleSignature({ headers, keys, method: "POST", origin: "https://app.example.com", url: String(url) })
      expect(result).toMatchObject({ ok: true, caller, bodySha256: await consoleBodySha256(body) })
      expect(new Uint8Array(await new Response(init?.body).arrayBuffer())).toEqual(body)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("does not forward a room outside a member's sections or save with read access or a read-only caller", async () => {
    const member = { via: "console", team: { id: "team-1" }, user: { id: "user-1" } } as const
    const save = new Request(origin + path + "?document=save", { method: "POST", body, headers: { origin } })
    const room = new Request(origin + path + "?clientId=42", { headers: { origin, upgrade: "websocket" } })
    await expect(forwardContentRoom(save, { ...target, caller: { ...member, sections: ["content:read"] } })).resolves.toMatchObject({ status: 403 })
    await expect(forwardContentRoom(save, { ...target, caller: { ...member, readOnly: true } })).resolves.toMatchObject({ status: 403 })
    await expect(forwardContentRoom(room, { ...target, caller: { ...member, sections: ["kv"] } })).resolves.toMatchObject({ status: 403 })
  })

  it("refuses other operations, oversized state and a cross-origin socket", async () => {
    const save = new Request(origin + path + "?document=save", { method: "POST", body, headers: { origin, "content-length": "8388609" } })
    await expect(forwardContentRoom(save, target)).resolves.toMatchObject({ status: 413 })
    for (const action of ["history=checkpoint", "document=refresh", "document=save&history=checkpoint"]) {
      const request = new Request(origin + path + "?" + action, { method: "POST", body, headers: { origin } })
      await expect(forwardContentRoom(request, target)).resolves.toMatchObject({ status: 404 })
    }
    const socket = new Request(origin + path + "?clientId=42", { headers: { origin: "https://other.example.com", upgrade: "websocket" } })
    await expect(forwardContentRoom(socket, target)).resolves.toMatchObject({ status: 403 })
  })
})
