import { request as httpRequest, IncomingMessage, ServerResponse } from "node:http"
import { Socket } from "node:net"
import { Readable } from "node:stream"
import { serve, toFetchHandler } from "srvx/node"
import { describe, expect, it } from "vitest"
import { installSecurity } from "../src/_internal/runtime/security.ts"

import type { IncomingHttpHeaders } from "node:http"
import type { ServerRequest } from "srvx"
import type { SecurityPolicy } from "../src/_internal/runtime/security.ts"

const defaults: Array<[string, string]> = [["X-Frame-Options", "SAMEORIGIN"]]

interface Answer {
  status: number | undefined
  headers: IncomingHttpHeaders
  body: string
}

interface SendOptions {
  method?: string
  body?: string
  length?: boolean
}

type Send = (path: string, options?: SendOptions) => Promise<Answer>

async function withServer(fetch: (request: ServerRequest) => Response | Promise<Response>, policy: SecurityPolicy, run: (send: Send) => Promise<void>): Promise<void> {
  const app = { fetch }
  installSecurity(app, policy)
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", silent: true })
  await server.ready()
  try {
    await run((path, { method = "GET", body, length = false }: SendOptions = {}) => new Promise((resolve, reject) => {
      const headers = body === undefined ? {} : length ? { "content-length": body.length } : { "transfer-encoding": "chunked" }
      const req = httpRequest(new URL(path, server.url), { method, headers }, (res) => {
        let text = ""
        res.on("data", chunk => text += chunk)
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }))
      })
      req.on("error", reject)
      if (body !== undefined) req.write(body)
      req.end()
    }))
  }
  finally {
    await server.close(true)
  }
}

const readSize = toFetchHandler(async (req: IncomingMessage, res: ServerResponse) => {
  let size = 0
  for await (const chunk of req) size += chunk.length
  if (req.url === "/own") res.setHeader("X-Frame-Options", "DENY")
  if (req.url === "/own-head") res.writeHead(200, { "x-frame-options": "DENY" })
  if (req.url === "/own-append") res.appendHeader("X-Frame-Options", "DENY")
  if (req.url === "/write-header") Reflect.apply(Reflect.get(res, "writeHeader"), res, [200])
  res.end(req.url === "/signal" ? String(req.signal.aborted || req.socket.listenerCount("close")) : JSON.stringify({ size }))
})

describe("native Node security", () => {
  it.each([true, false])("limits bodies and preserves native route headers (Content-Length: %s)", async (length) => {
    await withServer(readSize, { headers: defaults, maxBodySize: 16 }, async (send) => {
      const small = await send("/", { method: "POST", body: "x".repeat(8), length })
      expect(small.status).toBe(200)
      expect(JSON.parse(small.body)).toEqual({ size: 8 })
      expect(small.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect((await send("/write-header", { method: "POST", body: "x".repeat(8), length })).headers["x-frame-options"]).toBe("SAMEORIGIN")
      for (const path of ["/own", "/own-head", "/own-append"]) {
        expect((await send(path, { method: "POST", body: "x".repeat(8), length })).headers["x-frame-options"]).toBe("DENY")
      }
      const large = await send("/", { method: "POST", body: "x".repeat(64), length })
      expect(large.status).toBe(413)
      expect(large.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(JSON.parse(large.body)).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
    })
  })

  it("does not keep a signal listener on the keep-alive socket after a buffered request", async () => {
    await withServer(readSize, { headers: defaults, maxBodySize: 16 }, async (send) => {
      const counts = []
      for (let n = 0; n < 3; n++) counts.push((await send("/signal", { method: "POST", body: "x", length: true })).body)
      expect(new Set(counts).size).toBe(1)
    })
  })

  it("does not pass an unchecked GET body to a native handler", async () => {
    await withServer(readSize, { headers: defaults, maxBodySize: 16 }, async (send) => {
      const answer = await send("/", { body: "x".repeat(64) })
      expect(JSON.parse(answer.body)).toEqual({ size: 0 })
    })
  })

  it("rejects a GET request whose Content-Length exceeds maxBodySize", async () => {
    await withServer(readSize, { headers: defaults, maxBodySize: 16 }, async (send) => {
      const answer = await send("/", { body: "x".repeat(64), length: true })
      expect(answer.status).toBe(413)
      expect(answer.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(JSON.parse(answer.body)).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
    })
  })

  it("passes the original Node request through untouched for bodyless GET and HEAD requests", async () => {
    let seenRequest: ServerRequest | undefined
    let finishBefore = 0
    const inspect = (request: ServerRequest) => {
      seenRequest = request
      const node = request.runtime?.node
      return Response.json({
        sameReq: node?.res?.req === node?.req,
        addedFinishListeners: (node?.res?.listenerCount("finish") ?? 0) - finishBefore,
      })
    }
    const app = { fetch: inspect }
    installSecurity(app, { headers: defaults, maxBodySize: 16 })
    const server = serve({
      fetch: async (request) => {
        const original = request
        finishBefore = request.runtime?.node?.res?.listenerCount("finish") ?? 0
        const response = await app.fetch(request)
        expect(seenRequest).toBe(original)
        return response
      },
      port: 0,
      hostname: "127.0.0.1",
      silent: true,
    })
    await server.ready()
    try {
      for (const method of ["GET", "HEAD"]) {
        const res = await fetch(server.url!, { method })
        expect(res.status).toBe(200)
        expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN")
        if (method === "GET") {
          expect(await res.json()).toEqual({ sameReq: true, addedFinishListeners: 0 })
        }
      }
    }
    finally {
      await server.close(true)
    }
  })

  it("adds defaults to native responses when only headers are configured", async () => {
    const stream = toFetchHandler((_req: IncomingMessage, res: ServerResponse) => { Readable.from(["o", "k"]).pipe(res) })
    await withServer(stream, { headers: defaults }, async (send) => {
      const answer = await send("/")
      expect(answer.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(answer.body).toBe("ok")
    })
  })

  it("keeps one value for each header and every cookie of a Fetch response", async () => {
    const fetch = (request: Request) => {
      const headers = new Headers({ "set-cookie": "a=1" })
      headers.append("set-cookie", "b=2")
      if (request.url.endsWith("/own")) headers.set("x-frame-options", "DENY")
      return new Response("ok", { headers })
    }
    await withServer(fetch, { headers: defaults }, async (send) => {
      const answer = await send("/")
      expect(answer.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(answer.headers["set-cookie"]).toEqual(["a=1", "b=2"])
      expect((await send("/own")).headers["x-frame-options"]).toBe("DENY")
    })
  })

  it("streams chunks to a Node handler before the client finishes sending and does not buffer on early 401", async () => {
    let firstChunkSeen = () => {}
    const sawFirstChunk = new Promise<void>(resolve => (firstChunkSeen = resolve))
    const app = {
      fetch: async (request: ServerRequest) => {
        const path = new URL(request.url).pathname
        if (path === "/auth") return new Response("unauthorized", { status: 401 })
        let total = 0
        for await (const chunk of request.body!) {
          total += chunk.byteLength
          firstChunkSeen()
        }
        return Response.json({ total })
      },
    }
    installSecurity(app, { headers: defaults, maxBodySize: 1024 })
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", silent: true })
    await server.ready()
    try {
      const streamed = await new Promise<Answer>((resolve, reject) => {
        const req = httpRequest(new URL("/stream", server.url), { method: "POST", headers: { "transfer-encoding": "chunked" } }, (res) => {
          let text = ""
          res.on("data", chunk => text += chunk)
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }))
        })
        req.on("error", reject)
        req.write("hello-")
        void sawFirstChunk.then(() => {
          req.write("world")
          req.end()
        })
      })
      expect(streamed.status).toBe(200)
      expect(JSON.parse(streamed.body)).toEqual({ total: 11 })

      const early = await new Promise<Answer>((resolve, reject) => {
        const req = httpRequest(new URL("/auth", server.url), { method: "POST", headers: { "transfer-encoding": "chunked" } }, (res) => {
          let text = ""
          res.on("data", chunk => text += chunk)
          res.on("end", () => {
            req.destroy()
            resolve({ status: res.statusCode, headers: res.headers, body: text })
          })
        })
        req.on("error", (err: NodeJS.ErrnoException) => {
          if (err.code !== "ECONNRESET") reject(err)
        })
        req.write("part-1")
      })
      expect(early.status).toBe(401)
      expect(early.headers["x-frame-options"]).toBe("SAMEORIGIN")
    }
    finally {
      await server.close(true)
    }
  })

  it("rejects an oversized chunked POST even when the handler reads the body after an async pause", async () => {
    const delayed = toFetchHandler(async (req: IncomingMessage, res: ServerResponse) => {
      await new Promise(resolve => setTimeout(resolve, 20))
      let size = 0
      for await (const chunk of req) size += chunk.length
      res.end(JSON.stringify({ size }))
    })
    await withServer(delayed, { headers: defaults, maxBodySize: 16 }, async (send) => {
      const large = await send("/", { method: "POST", body: "x".repeat(64), length: false })
      expect(large.status).toBe(413)
      expect(large.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(JSON.parse(large.body)).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
    })
  })

  it("limits active readers even after the native response ends", async () => {
    const req = new IncomingMessage(new Socket())
    const res = new ServerResponse(req)
    const request = new Request("http://localhost/", { method: "POST" })
    Object.defineProperty(request, "runtime", { value: { node: { req, res } } })
    let bytes = 0
    let failure: Error | undefined
    const app = {
      fetch: async (_request: Request) => {
        req.on("data", (chunk: Buffer) => { bytes += chunk.length })
        req.on("error", error => { failure = error })
        res.end()
        return new Response(null, { status: 202 })
      },
    }
    installSecurity(app, { headers: [], maxBodySize: 16 })
    expect((await app.fetch(request)).status).toBe(202)
    req.push(Buffer.alloc(64))
    req.push(null)
    await new Promise(resolve => setImmediate(resolve))
    expect(bytes).toBe(0)
    expect(failure).toMatchObject({ status: 413 })
  })

  it("answers 413 for native data/end and resume readers with or without an error listener while preserving early responses", async () => {
    const dataEnd = toFetchHandler(async (req: IncomingMessage, res: ServerResponse) => {
      if (req.url === "/auth") {
        await new Promise(resolve => setTimeout(resolve, 20))
        res.writeHead(401)
        res.end("unauthorized")
        return
      }
      if (req.url === "/delayed") await new Promise(resolve => setTimeout(resolve, 20))
      if (req.url === "/staged") {
        res.setHeader("content-length", "2")
        res.setHeader("content-encoding", "gzip")
      }
      if (req.url === "/alias" || req.url === "/async") {
        req.on("error", async () => {
          if (req.url === "/async") await Promise.resolve()
          Reflect.apply(Reflect.get(res, req.url === "/alias" ? "writeHeader" : "writeHead"), res, [400])
          res.end("bad request")
        })
      }
      if (req.url === "/respond") {
        req.on("error", () => {
          res.writeHead(400)
          res.end("bad request")
        })
      }
      if (req.url === "/observe") req.on("error", () => {})
      if (req.url === "/resume") {
        req.on("end", () => res.end("drained"))
        req.resume()
        return
      }
      let size = 0
      req.on("data", (chunk: Buffer) => { size += chunk.length })
      req.on("end", () => res.end(JSON.stringify({ size })))
    })
    await withServer(dataEnd, { headers: defaults, maxBodySize: 16 }, async (send) => {
      const small = await send("/", { method: "POST", body: "x".repeat(8), length: false })
      expect(small.status).toBe(200)
      expect(JSON.parse(small.body)).toEqual({ size: 8 })
      expect(small.headers["x-frame-options"]).toBe("SAMEORIGIN")

      for (const path of ["/", "/delayed", "/resume", "/observe", "/respond", "/async", "/alias", "/staged"]) {
        const large = await send(path, { method: "POST", body: "x".repeat(64), length: false })
        expect(large.status, path).toBe(413)
        expect(large.headers["x-frame-options"], path).toBe("SAMEORIGIN")
        expect(JSON.parse(large.body), path).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
      }

      const auth = await send("/auth", { method: "POST", body: "x".repeat(64), length: false })
      expect(auth.status).toBe(401)
      expect(auth.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(auth.body).toBe("unauthorized")
    })
  })
})
