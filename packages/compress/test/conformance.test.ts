import * as zlib from "node:zlib"
import { describe, expect, it, vi } from "vitest"

import { BODY_TAG, createWebCodecs } from "../src/codecs.ts"
import { createZlibCodecs } from "../src/codecs.node.ts"
import { createCompressorInternal } from "../src/compressor.ts"
import { bodyTag } from "../src/etag.ts"
import { createCompressor as createWebCompressor } from "../src/index.ts"
import { createCompressor as createNodeCompressor } from "../src/index.node.ts"
import type { CompressorOptions } from "../src/types.ts"

const text = "vitehub compress tests this sentence. ".repeat(100)
const html = { "content-type": "text/html; charset=utf-8" }
const all = { "accept-encoding": "zstd, br, gzip" }
const gzip = { "accept-encoding": "gzip" }
const etagFormat = /^W\/"[0-9a-f]+-[\w-]+"$/

function request(headers: Record<string, string> = {}, method = "GET"): Request {
  return new Request("http://localhost/", { method, headers })
}

async function decode(response: Response): Promise<string> {
  const bytes = new Uint8Array(await response.arrayBuffer())
  const encoding = response.headers.get("content-encoding")
  const plain =
    encoding === "zstd"
      ? zlib.zstdDecompressSync(bytes)
      : encoding === "br"
        ? zlib.brotliDecompressSync(bytes)
        : encoding === "gzip"
          ? zlib.gunzipSync(bytes)
          : bytes
  return new TextDecoder().decode(plain)
}

function live(...chunks: string[]): ReadableStream<Uint8Array<ArrayBuffer>> {
  return new ReadableStream({
    async pull(controller) {
      await new Promise(resolve => setTimeout(resolve, 2))
      const chunk = chunks.shift()
      if (chunk === undefined) controller.close()
      else controller.enqueue(new TextEncoder().encode(chunk))
    },
  })
}

function chunked(...chunks: string[]): ReadableStream<Uint8Array<ArrayBuffer>> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
      controller.close()
    },
  })
}

type Compressor = ReturnType<typeof createCompressorInternal>
type ResponseBody = ConstructorParameters<typeof Response>[0]
type ResponseHeaders = NonNullable<NonNullable<ConstructorParameters<typeof Response>[1]>["headers"]>

function answer(compressor: Pick<Compressor, "respond">, accept: Record<string, string>, body: ResponseBody = text, headers: ResponseHeaders = html) {
  return compressor.respond(request(accept), new Response(body, { headers }))
}

function decide(compressor: Pick<Compressor, "respondWithDecision">, accept: Record<string, string>, body: ResponseBody = text, headers: ResponseHeaders = html) {
  return compressor.respondWithDecision(request(accept), new Response(body, { headers }))
}

it("keeps a single chunk stable while Web Crypto computes its ETag", async () => {
  const chunk = new TextEncoder().encode("original")
  const compressor = createCompressorInternal({
    [BODY_TAG](bytes) {
      const tag = bodyTag(bytes)
      chunk.fill(0)
      return tag
    },
  }, {})
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(chunk)
      controller.close()
    },
  })
  const response = await answer(compressor, {}, body)
  expect(response.headers.get("etag")).toBe(await bodyTag(new Uint8Array(await response.arrayBuffer())))
})

it.each([8, 16])("preserves reused chunks across reads with maxBuffer %i", async (maxBuffer) => {
  const chunk = new Uint8Array(4)
  let count = 0
  const body = new ReadableStream({
    pull(controller) {
      if (count === 3) controller.close()
      else controller.enqueue(chunk.fill(++count))
    },
  }, { highWaterMark: 0 })
  const response = await answer(createCompressorInternal(createZlibCodecs(), { maxBuffer }), {}, body)
  const expected = Uint8Array.of(1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3)
  expect(await response.bytes()).toEqual(expected)
  expect(response.headers.get("etag")).toBe(maxBuffer >= expected.length ? await bodyTag(expected) : null)
})

const webBest = createWebCodecs().zstd ? "zstd" : createWebCodecs().br ? "br" : "gzip"

describe.each([
  { entry: "node", create: createNodeCompressor, codecs: createZlibCodecs, best: "zstd", canFlush: true },
  { entry: "web", create: createWebCompressor, codecs: createWebCodecs, best: webBest, canFlush: false },
])("$entry entry", ({ create, codecs, best, canFlush }) => {
  const respond = (req: Request, res: Response, options?: CompressorOptions) =>
    create(options).respond(req, res)
  const serve = (accept: Record<string, string> | Request, body: ResponseBody = text, headers: ResponseHeaders = html, options?: CompressorOptions) =>
    respond(accept instanceof Request ? accept : request(accept), new Response(body, { headers }), options)

  describe("rule 1: untouched responses", () => {
    it("returns the same response for bodiless statuses, ranges, encoded and used bodies", async () => {
      const used = new Response(text, { headers: html })
      await used.text()
      const responses = [
        new Response(null, { status: 204, headers: html }),
        new Response(null, { status: 205, headers: html }),
        new Response(text, { status: 206, headers: { ...html, "content-range": "bytes 0-9/99" } }),
        new Response(null, { status: 304, headers: html }),
        new Response(text, { headers: { ...html, "content-range": "bytes */99" } }),
        new Response(text, { headers: { ...html, "content-encoding": "gzip" } }),
        new Response(text, { headers: { ...html, "content-encoding": "identity" } }),
        used,
      ]
      for (const response of responses) {
        expect(await respond(request(all), response)).toBe(response)
      }
    })
  })

  describe("rule 2: compressible media types only", () => {
    it("compresses text, JSON, XML, JavaScript, SVG and wasm", async () => {
      for (const type of [
        "text/html",
        "text/css",
        "application/json",
        "application/vnd.api+json",
        "application/atom+xml",
        "application/javascript",
        "application/x-ndjson",
        "image/svg+xml",
        "application/wasm",
      ]) {
        const out = await serve(gzip, text, { "content-type": type })
        expect(out.headers.get("content-encoding"), type).toBe("gzip")
      }
    })

    it("returns event streams untouched and leaves non-compressible bodies untouched when etag is false", async () => {
      const sse = new Response(`data: ${text}\n\n`, { headers: { "content-type": "text/event-stream" } })
      expect(await respond(request(all), sse)).toBe(sse)
      expect(sse.headers.get("etag")).toBeNull()
      expect(sse.headers.get("content-encoding")).toBeNull()
      expect(sse.headers.get("vary")).toBeNull()

      for (const headers of [
        { "content-type": "image/png" },
        { "content-type": "application/octet-stream" },
        {},
      ]) {
        const response = new Response(new TextEncoder().encode(text), { headers })
        expect(await respond(request(all), response, { etag: false })).toBe(response)
      }
    })

    it("adds weak ETag and 304 to binary and non-compressible types without compressing or adding Vary", async () => {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new TextEncoder().encode(text)])
      for (const headers of [
        { "content-type": "image/png" },
        { "content-type": "image/jpeg" },
        { "content-type": "application/pdf" },
        { "content-type": "application/octet-stream" },
        {},
      ]) {
        const out = await serve(all, bytes, headers)
        expect(out.status).toBe(200)
        expect(out.headers.get("content-encoding")).toBeNull()
        expect(out.headers.get("vary")).toBeNull()
        const tag = out.headers.get("etag") ?? ""
        expect(tag).toMatch(etagFormat)
        expect(new Uint8Array(await out.arrayBuffer())).toEqual(bytes)

        const cached = await serve({ ...all, "if-none-match": tag }, bytes, headers)
        expect(cached.status).toBe(304)
        expect(cached.body).toBeNull()
        expect(cached.headers.get("etag")).toBe(tag)
        expect(cached.headers.get("content-encoding")).toBeNull()
        expect(cached.headers.get("vary")).toBeNull()
      }

      const strongBinary = await serve({ ...all, "if-none-match": '"png-v1"' }, bytes, { "content-type": "image/png", etag: '"png-v1"' })
      expect(strongBinary.status).toBe(304)
      expect(strongBinary.headers.get("etag")).toBe('"png-v1"')
      expect(strongBinary.headers.get("vary")).toBeNull()

      const oversizedBinary = new Response(new ReadableStream({ start() {} }), {
        headers: { "content-type": "image/jpeg", "content-length": String(2 * 1024 * 1024) },
      })
      const untouched = await respond(request(all), oversizedBinary)
      expect(untouched).toBe(oversizedBinary)
      expect(untouched.headers.get("etag")).toBeNull()
      expect(untouched.headers.get("vary")).toBeNull()
    })
  })

  describe("rule 3: Vary", () => {
    const vary = async (value: string | undefined, accept: Record<string, string> = all) => {
      const headers = value === undefined ? html : { ...html, vary: value }
      return (await serve(accept, text, headers)).headers.get("vary")
    }

    it("adds Accept-Encoding to an eligible response, encoded or not", async () => {
      expect(await vary(undefined)).toBe("Accept-Encoding")
      expect(await vary(undefined, {})).toBe("Accept-Encoding")
    })

    it("merges into an existing Vary without duplicates", async () => {
      expect(await vary("Origin")).toBe("Origin, Accept-Encoding")
      expect(await vary("Origin, accept-encoding")).toBe("Origin, accept-encoding")
    })

    it("leaves Vary: * alone", async () => {
      expect(await vary("*")).toBe("*")
    })
  })

  describe("rule 4: negotiation", () => {
    it("picks the highest q, then the preferred encoding", async () => {
      const encoding = async (accept: string, options?: CompressorOptions) =>
        (
          await serve({ "accept-encoding": accept }, text, html, options)
        ).headers.get("content-encoding")
      expect(await encoding("gzip;q=0.5, br;q=0.8")).toBe("br")
      expect(await encoding("gzip, br")).toBe("br")
      expect(await encoding("zstd, br, gzip")).toBe(best)
      expect(await encoding("br, gzip", { encodings: ["gzip", "br"] })).toBe("gzip")
      expect(await encoding("gzip;q=0.1, identity;q=1")).toBeNull()
      expect(await encoding("compress, deflate")).toBeNull()
    })

    it("prefers request.cf.clientAcceptEncoding over a rewritten Accept-Encoding header", async () => {
      const cfRequest = (clientAcceptEncoding: string) => Object.assign(
        request({ "accept-encoding": "br, gzip" }),
        { cf: { clientAcceptEncoding } },
      )
      const rejected = await serve(cfRequest("br;q=1, gzip;q=0, identity;q=0"), text, html, { encodings: ["gzip"] })
      expect(rejected.status).toBe(406)
      expect(rejected.headers.get("vary")).toBe("Accept-Encoding")

      const identity = await serve(cfRequest("gzip;q=0.1, identity;q=1"), text, html, { encodings: ["gzip"] })
      expect(identity.status).toBe(200)
      expect(identity.headers.get("content-encoding")).toBeNull()
      expect(await identity.text()).toBe(text)
    })

    it("never offers an encoding the runtime cannot write", async () => {
      const out = await serve({ "accept-encoding": "zstd" })
      expect(out.headers.get("content-encoding")).toBe(best === "zstd" ? "zstd" : null)
      expect(await decode(out)).toBe(text)
    })
  })

  describe("rule 5: refused identity and 406", () => {
    it("answers 406 with an empty body when no encoding fits", async () => {
      for (const accept of ["identity;q=0", "*;q=0", "compress, identity;q=0"]) {
        const out = await serve({ "accept-encoding": accept })
        expect(out.status, accept).toBe(406)
        expect(out.headers.get("vary")).toBe("Accept-Encoding")
        expect(await out.text()).toBe("")
      }
    })

    it("encodes below the threshold and without a saving when identity is refused", async () => {
      const accept = { "accept-encoding": "gzip, identity;q=0" }
      const out = await serve(accept, "tiny")
      expect(out.headers.get("content-encoding")).toBe("gzip")
      expect(await decode(out)).toBe("tiny")
    })

    it("streams gzip or cancels the live body when the client refuses identity", async () => {
      const cancel = vi.fn()
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("first"))
        },
        cancel,
      })
      const { response: out, decision, durationMs } = await decide(create(), { "accept-encoding": "gzip, identity;q=0" }, body, { ...html, vary: "Origin" })
      expect(decision).toBe(canFlush ? "gzip" : "not-acceptable")
      expect(durationMs).toBeGreaterThanOrEqual(0)
      expect(out.headers.has("server-timing")).toBe(false)
      expect(out.headers.get("vary")).toBe("Origin, Accept-Encoding")
      if (canFlush) {
        expect(out.status).toBe(200)
        expect(out.headers.get("content-encoding")).toBe("gzip")
        await out.body?.cancel()
      }
      else {
        expect(out.status).toBe(406)
        expect(out.body).toBeNull()
        expect(cancel).toHaveBeenCalledOnce()
      }
    })

    it.each(['W/"v1"', "*"])("checks live encoding before accepting validator %s", async (condition) => {
      const cancel = vi.fn()
      const { response, decision } = await decide(create(), { "accept-encoding": "gzip, identity;q=0", "if-none-match": condition }, new ReadableStream({ cancel }), { ...html, etag: 'W/"v1"', vary: "Origin" })
      expect(response.status).toBe(canFlush ? 304 : 406)
      expect(decision).toBe(canFlush ? "not-modified" : "not-acceptable")
      expect(response.headers.get("etag")).toBe(canFlush ? 'W/"v1"' : null)
      expect(response.headers.get("vary")).toBe("Origin, Accept-Encoding")
      expect(response.body).toBeNull()
      expect(cancel).toHaveBeenCalledOnce()
    })

    it("keeps conditional validation for an acceptable buffered encoding", async () => {
      const compressor = create()
      const accept = { "accept-encoding": "gzip, identity;q=0" }
      const initial = await answer(compressor, accept, "tiny")
      const tag = initial.headers.get("etag") ?? ""
      expect(tag).toMatch(etagFormat)
      const { response, decision } = await decide(compressor, { ...accept, "if-none-match": tag }, "tiny")
      expect(response.status).toBe(304)
      expect(response.headers.get("etag")).toBe(tag)
      expect(decision).toBe("not-modified")
    })

    it("never answers 406 on non-2xx responses and preserves their headers", async () => {
      const forbidden = await respond(
        request({ "accept-encoding": "identity;q=0" }),
        new Response("forbidden", {
          status: 403,
          headers: { ...html, "cache-control": "no-store", "x-reason": "denied" },
        }),
      )
      expect(forbidden.status).toBe(403)
      expect(forbidden.headers.get("cache-control")).toBe("no-store")
      expect(forbidden.headers.get("x-reason")).toBe("denied")
      expect(forbidden.headers.get("vary")).toBe("Accept-Encoding")
      expect(await forbidden.text()).toBe("forbidden")
    })

    it("cancels the upstream body stream when answering 406", async () => {
      const cancel = vi.fn()
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text))
        },
        cancel,
      })
      const out = await serve({ "accept-encoding": "identity;q=0" }, stream)
      expect(out.status).toBe(406)
      await Promise.resolve()
      expect(cancel).toHaveBeenCalledTimes(1)
    })
  })

  describe("rule 6: Cache-Control: no-transform", () => {
    it("skips compression but keeps the ETag and the 304", async () => {
      const headers = { ...html, "cache-control": "public, no-transform" }
      const out = await serve(all, text, headers)
      expect(out.headers.get("content-encoding")).toBeNull()
      expect(out.headers.get("vary")).toBe("Accept-Encoding")
      const tag = out.headers.get("etag") ?? ""
      expect(tag).toMatch(etagFormat)
      expect(await out.text()).toBe(text)
      const again = await serve({ ...all, "if-none-match": tag }, text, headers)
      expect(again.status).toBe(304)
    })
  })

  describe("rule 7: settled body", () => {
    it("buffers a body that reads before setTimeout(0): Content-Length and ETag", async () => {
      for (const body of [text, chunked(text.slice(0, 100), text.slice(100))]) {
        const out = await serve(gzip, body)
        expect(out.headers.get("content-encoding")).toBe("gzip")
        expect(out.headers.get("etag")).toMatch(etagFormat)
        const bytes = await out.clone().arrayBuffer()
        expect(out.headers.get("content-length")).toBe(String(bytes.byteLength))
        expect(await decode(out)).toBe(text)
      }
    })

    it("treats a known-length body with a delayed second chunk as live without stalling", async () => {
      const encoder = new TextEncoder()
      const part1 = "first-chunk ".repeat(100)
      const part2 = "second-chunk ".repeat(100)
      const totalLength = encoder.encode(part1).byteLength + encoder.encode(part2).byteLength
      let releaseSecond!: () => void
      const secondGate = new Promise<void>((resolve) => {
        releaseSecond = resolve
      })
      const slowKnownLength = new ReadableStream<Uint8Array<ArrayBuffer>>({
        async start(controller) {
          controller.enqueue(encoder.encode(part1))
          await secondGate
          controller.enqueue(encoder.encode(part2))
          controller.close()
        },
      })
      const out = await serve(gzip, slowKnownLength, { ...html, "content-length": String(totalLength) })
      expect(out.headers.has("etag")).toBe(false)
      expect(out.headers.get("content-encoding")).toBe(canFlush ? "gzip" : null)
      if (canFlush) expect(out.headers.has("content-length")).toBe(false)
      releaseSecond()
      expect(await decode(out)).toBe(part1 + part2)
    })

    it("deletes Transfer-Encoding whenever setting Content-Length on a buffered response", async () => {
      const encodedOut = await serve(gzip, text, { ...html, "transfer-encoding": "chunked" })
      expect(encodedOut.headers.get("content-encoding")).toBe("gzip")
      expect(encodedOut.headers.has("content-length")).toBe(true)
      expect(encodedOut.headers.has("transfer-encoding")).toBe(false)
      expect(await decode(encodedOut)).toBe(text)

      const identityOut = await serve({}, "short", { ...html, "transfer-encoding": "chunked" })
      expect(identityOut.headers.get("content-encoding")).toBeNull()
      expect(identityOut.headers.get("content-length")).toBe("5")
      expect(identityOut.headers.has("transfer-encoding")).toBe(false)
      expect(await identityOut.text()).toBe("short")
    })

    it("serves identity below the threshold", async () => {
      const out = await serve(all, "short")
      expect(out.headers.get("content-encoding")).toBeNull()
      expect(out.headers.get("content-length")).toBe("5")
      expect(await out.text()).toBe("short")
    })

    it("serves identity when compression saves nothing", async () => {
      const noise = crypto.getRandomValues(new Uint8Array(4096))
      const out = await serve(all, noise, { "content-type": "text/plain" })
      expect(out.headers.get("content-encoding")).toBeNull()
      expect(new Uint8Array(await out.arrayBuffer())).toEqual(noise)
    })
  })

  describe("rule 8: live or oversized body", () => {
    it("handles a live body according to codec flush support without Content-Length or generated ETag", async () => {
      const out = await serve(gzip, live("one ", "two ", "three"))
      expect(out.headers.get("content-encoding")).toBe(canFlush ? "gzip" : null)
      expect(out.headers.has("content-length")).toBe(false)
      expect(out.headers.has("etag")).toBe(false)
      expect(await decode(out)).toBe("one two three")
    })

    it("streams a body past maxBuffer, replaying the chunks it read", async () => {
      const parts = [text.slice(0, 1200), text.slice(1200, 2400), text.slice(2400)]
      const internal = createCompressorInternal(codecs(), { maxBuffer: 2000 })
      const out = await answer(internal, gzip, chunked(...parts))
      expect(out.headers.get("content-encoding")).toBe("gzip")
      expect(out.headers.has("content-length")).toBe(false)
      expect(out.headers.has("etag")).toBe(false)
      expect(await decode(out)).toBe(text)
    })

    it("keeps the source paused during replay and forwards cancellation", async () => {
      const cancel = vi.fn()
      let pulls = 0
      const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
        pull(controller) {
          controller.enqueue(Uint8Array.of(++pulls))
        },
        cancel,
      }, { highWaterMark: 0 })
      const internal = createCompressorInternal(codecs(), { maxBuffer: 3 })
      const out = await answer(internal, {}, source)
      if (!out.body) throw new Error("expected response body")
      const reader = out.body.getReader()
      expect((await reader.read()).value).toEqual(Uint8Array.of(1))
      expect((await reader.read()).value).toEqual(Uint8Array.of(2))
      expect(pulls).toBe(4)
      await reader.cancel("stop")
      expect(cancel).toHaveBeenCalledWith("stop")
    })

    it("streams a body whose Content-Length is past maxBuffer", async () => {
      const length = String(new TextEncoder().encode(text).byteLength)
      const internal = createCompressorInternal(codecs(), { maxBuffer: 100 })
      const out = await answer(internal, gzip, text, { ...html, "content-length": length })
      expect(out.headers.get("content-encoding")).toBe("gzip")
      expect(out.headers.has("content-length")).toBe(false)
      expect(await decode(out)).toBe(text)
    })

    it("passes a live body through when no encoding fits", async () => {
      const out = await serve({}, live("one ", "two"))
      expect(out.headers.get("content-encoding")).toBeNull()
      expect(out.headers.get("vary")).toBe("Accept-Encoding")
      expect(await out.text()).toBe("one two")
    })
  })

  describe("rule 9: ETag", () => {
    it("generates a weak ETag of the identity bytes, the same for every encoding", async () => {
      const tags = new Set<string | null>()
      for (const accept of [{}, gzip, all]) {
        const out = await serve(accept)
        tags.add(out.headers.get("etag"))
      }
      expect(tags.size).toBe(1)
      const [tag] = tags
      const length = new TextEncoder().encode(text).byteLength.toString(16)
      expect(tag).toMatch(etagFormat)
      expect(tag?.startsWith(`W/"${length}-`)).toBe(true)
    })

    it("weakens a strong ETag when compression is applied and leaves it on identity", async () => {
      const headers = { ...html, etag: '"abc"' }
      const coded = await serve(gzip, text, headers)
      expect(coded.headers.get("etag")).toBe('W/"abc"')
      const identity = await serve({}, text, headers)
      expect(identity.headers.get("etag")).toBe('"abc"')
      const streamed = await serve(gzip, live(text), headers)
      expect(streamed.headers.get("etag")).toBe(canFlush ? 'W/"abc"' : '"abc"')
      const oversized = await createCompressorInternal(codecs(), { maxBuffer: 100 }).respond(
        request(gzip),
        new Response(text, { headers: { ...headers, "content-length": String(text.length) } }),
      )
      expect(oversized.headers.get("etag")).toBe('W/"abc"')
    })

    it("keeps a weak ETag as it is", async () => {
      const out = await serve(gzip, text, { ...html, etag: 'W/"abc"' })
      expect(out.headers.get("etag")).toBe('W/"abc"')
    })

    it("adds no ETag with etag: false or on a status other than 200", async () => {
      const off = await serve(gzip, text, html, {
        etag: false,
      })
      expect(off.headers.has("etag")).toBe(false)
      const missing = await respond(
        request(gzip),
        new Response(text, { status: 404, headers: html }),
      )
      expect(missing.headers.has("etag")).toBe(false)
      expect(missing.headers.get("content-encoding")).toBe("gzip")
    })

    it("only auto-generates ETags on GET and skips responses with Cache-Control: no-store", async () => {
      const json = JSON.stringify({ data: text })
      const post = await serve(request(gzip, "POST"), json, { "content-type": "application/json" })
      expect(post.status).toBe(200)
      expect(post.headers.has("etag")).toBe(false)
      expect(post.headers.get("content-encoding")).toBe("gzip")
      expect(await decode(post)).toBe(json)

      const postBinary = await serve(request(gzip, "POST"), new Uint8Array([1, 2, 3]), { "content-type": "image/png" })
      expect(postBinary.status).toBe(200)
      expect(postBinary.headers.has("etag")).toBe(false)

      for (const cacheControl of [
        "no-store",
        "private, no-store",
        "private, NO-STORE, max-age=0",
      ]) {
        const res = await serve(gzip, json, { "content-type": "application/json", "cache-control": cacheControl })
        expect(res.status, cacheControl).toBe(200)
        expect(res.headers.has("etag"), cacheControl).toBe(false)
        expect(res.headers.get("content-encoding"), cacheControl).toBe("gzip")
        expect(await decode(res)).toBe(json)

        const binaryRes = await serve(gzip, new Uint8Array([1, 2, 3]), { "content-type": "image/png", "cache-control": cacheControl })
        expect(binaryRes.status, cacheControl).toBe(200)
        expect(binaryRes.headers.has("etag"), cacheControl).toBe(false)
      }

      const routeSupplied = await respond(
        request({ "if-none-match": '"route-tag"' }),
        new Response(json, {
          headers: {
            "content-type": "application/json",
            "cache-control": "private, no-store",
            etag: '"route-tag"',
          },
        }),
      )
      expect(routeSupplied.status).toBe(304)
    })
  })

  describe("rule 10: 304 Not Modified", () => {
    const buildHeaders = () => {
      const headers = new Headers({
        ...html,
        "accept-ranges": "bytes",
        "access-control-allow-credentials": "true",
        "access-control-allow-origin": "https://app.example",
        "cache-control": "max-age=60",
        "content-digest": "sha-256=:x:",
        "content-language": "en",
        "content-length": String(new TextEncoder().encode(text).byteLength),
        "content-location": "/page",
        "content-md5": "abc",
        date: "Thu, 01 Jan 2026 00:00:00 GMT",
        digest: "SHA-256=x",
        expires: "Thu, 01 Jan 2099 00:00:00 GMT",
        "repr-digest": "sha-256=:y:",
        "strict-transport-security": "max-age=31536000",
        "transfer-encoding": "chunked",
        "x-custom": "1",
        "x-frame-options": "DENY",
      })
      headers.append("set-cookie", "a=1; Path=/")
      headers.append("set-cookie", "b=2; Path=/")
      return headers
    }
    const tagOf = async () =>
      (await serve({})).headers.get("etag") ?? ""

    it("answers a matching If-None-Match with a bodiless 304 keeping Set-Cookie, CORS, and security headers while dropping representation headers", async () => {
      const tag = await tagOf()
      const out = await serve({ ...gzip, "if-none-match": tag }, text, buildHeaders())
      expect(out.status).toBe(304)
      expect(out.body).toBeNull()
      for (const dropped of [
        "accept-ranges",
        "content-digest",
        "content-encoding",
        "content-language",
        "content-length",
        "content-md5",
        "content-range",
        "content-type",
        "digest",
        "repr-digest",
        "transfer-encoding",
      ]) {
        expect(out.headers.has(dropped), dropped).toBe(false)
      }
      expect(out.headers.get("etag")).toBe(tag)
      expect(out.headers.get("vary")).toBe("Accept-Encoding")
      expect(out.headers.get("cache-control")).toBe("max-age=60")
      expect(out.headers.get("content-location")).toBe("/page")
      expect(out.headers.get("date")).toBe("Thu, 01 Jan 2026 00:00:00 GMT")
      expect(out.headers.get("expires")).toBe("Thu, 01 Jan 2099 00:00:00 GMT")
      expect(out.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])
      expect(out.headers.get("access-control-allow-origin")).toBe("https://app.example")
      expect(out.headers.get("access-control-allow-credentials")).toBe("true")
      expect(out.headers.get("strict-transport-security")).toBe("max-age=31536000")
      expect(out.headers.get("x-frame-options")).toBe("DENY")
      expect(out.headers.get("x-custom")).toBe("1")
    })

    it("matches *, tag lists and weak against strong", async () => {
      const tag = await tagOf()
      for (const condition of ["*", `"x", ${tag}`, `"a,b", ${tag.slice(2)}`]) {
        const out = await serve({ "if-none-match": condition })
        expect(out.status, condition).toBe(304)
      }
      const strong = { ...html, etag: '"abc"' }
      const coded = await serve({ ...gzip, "if-none-match": '"abc"' }, text, strong)
      expect(coded.status).toBe(304)
      expect(coded.headers.get("etag")).toBe('W/"abc"')
      const plain = await serve({ "if-none-match": 'W/"abc"' }, text, strong)
      expect(plain.status).toBe(304)
      expect(plain.headers.get("etag")).toBe('"abc"')
    })

    it("answers 200 to a mismatch, a POST and a status other than 200", async () => {
      const tag = await tagOf()
      const mismatch = await serve({ "if-none-match": '"other"' })
      expect(mismatch.status).toBe(200)
      const post = await serve(request({ "if-none-match": "*" }, "POST"))
      expect(post.status).toBe(200)
      const created = await respond(
        request({ "if-none-match": "*" }),
        new Response(text, { status: 201, headers: { ...html, etag: tag } }),
      )
      expect(created.status).toBe(201)
    })

    it("skips If-None-Match 304 evaluation when etag is false, even with an existing ETag or wildcard", async () => {
      const withExisting = await serve({ ...gzip, "if-none-match": '"abc"' }, text, { ...html, etag: '"abc"' }, { etag: false })
      expect(withExisting.status).toBe(200)
      expect(withExisting.headers.get("content-encoding")).toBe("gzip")
      expect(await decode(withExisting)).toBe(text)

      const withWildcard = await serve({ "if-none-match": "*" }, text, html, { etag: false })
      expect(withWildcard.status).toBe(200)
      expect(await withWildcard.text()).toBe(text)
    })

    it("answers 304 for If-None-Match: * on untagged HEAD and live GET responses and cancels the upstream body", async () => {
      const headOut = await serve(request({ "if-none-match": "*" }, "HEAD"), null)
      expect(headOut.status).toBe(304)

      const liveCancel = vi.fn()
      const stalledStream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start() {},
        cancel: liveCancel,
      })
      const liveOut = await serve({ "if-none-match": "*" }, stalledStream)
      expect(liveOut.status).toBe(304)
      await Promise.resolve()
      expect(liveCancel).toHaveBeenCalledTimes(1)

      const taggedCancel = vi.fn()
      const taggedStream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text))
        },
        cancel: taggedCancel,
      })
      const taggedOut = await serve({ "if-none-match": '"abc"' }, taggedStream, { ...html, etag: '"abc"' })
      expect(taggedOut.status).toBe(304)
      await Promise.resolve()
      expect(taggedCancel).toHaveBeenCalledTimes(1)
    })
  })

  describe("rule 11: headers of an encoded response", () => {
    it("sets Content-Encoding and Content-Length and drops range and digest headers", async () => {
      const headers = {
        ...html,
        "accept-ranges": "bytes",
        "content-digest": "sha-256=:x:",
        "repr-digest": "sha-256=:x:",
        digest: "SHA-256=x",
        "content-md5": "x",
      }
      const buffered = await serve(gzip, text, headers)
      expect(buffered.headers.get("content-encoding")).toBe("gzip")
      const dropped = ["accept-ranges", "content-digest", "repr-digest", "digest", "content-md5"]
      for (const name of dropped) {
        expect(buffered.headers.has(name), name).toBe(false)
      }
      expect(await decode(buffered)).toBe(text)

      const streamed = await serve(gzip, live(text), headers)
      expect(streamed.headers.get("content-encoding")).toBe(canFlush ? "gzip" : null)
      for (const name of dropped) {
        expect(streamed.headers.has(name), name).toBe(!canFlush)
      }
      expect(await decode(streamed)).toBe(text)
    })

    it("keeps range and digest headers on identity", async () => {
      const headers = { ...html, "accept-ranges": "bytes", "content-digest": "sha-256=:x:" }
      const out = await serve({}, text, headers)
      expect(out.headers.get("accept-ranges")).toBe("bytes")
      expect(out.headers.get("content-digest")).toBe("sha-256=:x:")
    })
  })

  describe("rule 12: HEAD", () => {
    it("gets Vary only: no encoding and no generated ETag", async () => {
      const out = await serve(request(all, "HEAD"))
      expect(out.headers.get("vary")).toBe("Accept-Encoding")
      expect(out.headers.has("content-encoding")).toBe(false)
      expect(out.headers.has("etag")).toBe(false)
    })

    it("answers 304 when an existing ETag matches", async () => {
      const out = await serve(request({ ...all, "if-none-match": '"abc"' }, "HEAD"), text, { ...html, etag: '"abc"' })
      expect(out.status).toBe(304)
    })

    it("never answers 406", async () => {
      const out = await serve(request({ "accept-encoding": "identity;q=0" }, "HEAD"))
      expect(out.status).toBe(200)
    })
  })

  describe("rule 13: Set-Cookie", () => {
    it("keeps every Set-Cookie on encoded, identity and live responses", async () => {
      const make = (body: ConstructorParameters<typeof Response>[0]) => {
        const headers = new Headers(html)
        headers.append("set-cookie", "a=1; Path=/")
        headers.append("set-cookie", "b=2; Path=/")
        return new Response(body, { headers })
      }
      for (const [accept, body] of [
        [gzip, text],
        [{}, text],
        [gzip, live(text)],
      ] as const) {
        const out = await respond(request(accept), make(body))
        expect(out.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"])
      }
    })
  })

  describe("empty encodings (host delegation)", () => {
    it("skips negotiation, Vary, 406 and compression while still running weak ETag and 304", async () => {
      const first = await serve({ "accept-encoding": "gzip, identity;q=0" }, text, html, { encodings: [] })
      expect(first.status).toBe(200)
      expect(first.headers.get("content-encoding")).toBeNull()
      expect(first.headers.get("vary")).toBeNull()
      const tag = first.headers.get("etag") ?? ""
      expect(tag).toMatch(etagFormat)
      expect(await first.text()).toBe(text)

      const refused = await serve({ "accept-encoding": "identity;q=0" }, text, html, { encodings: [] })
      expect(refused.status).toBe(200)
      expect(refused.headers.get("vary")).toBeNull()

      const cached = await serve({ "accept-encoding": "identity;q=0", "if-none-match": tag }, text, html, { encodings: [] })
      expect(cached.status).toBe(304)
      expect(cached.body).toBeNull()
      expect(cached.headers.get("etag")).toBe(tag)
      expect(cached.headers.get("vary")).toBeNull()
    })

    it("returns the response untouched when encodings is [] and etag is false", async () => {
      const original = new Response(text, { headers: html })
      const out = await respond(
        request({ "accept-encoding": "identity;q=0" }),
        original,
        { encodings: [], etag: false },
      )
      expect(out).toBe(original)
      expect(out.headers.get("vary")).toBeNull()
      expect(out.headers.get("etag")).toBeNull()
    })

    it("passes live bodies through without Vary or generated ETag when encodings is []", async () => {
      const out = await serve(all, live("a", "b"), html, { encodings: [] })
      expect(out.status).toBe(200)
      expect(out.headers.get("content-encoding")).toBeNull()
      expect(out.headers.get("vary")).toBeNull()
      expect(out.headers.get("etag")).toBeNull()
      expect(await out.text()).toBe("ab")
    })
  })
})

describe("resilience, live flush gating, and observability", () => {
  const failing = createCompressorInternal({
    gzip: {
      canFlush: true,
      encode: async () => { throw new Error("codec encode boom") },
      stream: () => { throw new Error("codec stream boom") },
    },
  })

  it("answers 406 on a codec failure only for a successful response that cannot use identity", async () => {
    const req = request({ "accept-encoding": "gzip, *;q=0" })
    const cancel = vi.fn()
    for (const body of [text, new ReadableStream({ cancel })]) {
      const { response, decision } = await failing.respondWithDecision(req, new Response(body, { headers: html }))
      expect(decision).toBe("not-acceptable")
      expect(response.status).toBe(406)
      expect(response.body).toBeNull()
      expect([...response.headers]).toEqual([["vary", "Accept-Encoding"]])
    }
    expect(cancel).toHaveBeenCalledOnce()
    const error = await failing.respond(req, new Response("error", { status: 500, headers: html }))
    expect(error.status).toBe(500)
    expect(await error.text()).toBe("error")
  })

  it("rejects failing encodings even when an existing or generated ETag matches", async () => {
    const accept = { "accept-encoding": "gzip, identity;q=0" }
    const cancel = vi.fn()
    const tagged = { ...html, etag: '"v1"' }
    const plain = await answer(failing, {})
    const generated = plain.headers.get("etag") ?? ""
    expect(generated).toMatch(etagFormat)
    const cases = [
      { body: text, headers: tagged, condition: tagged.etag },
      { body: text, headers: html, condition: generated },
      { body: new ReadableStream({ cancel }), headers: tagged, condition: tagged.etag },
    ]
    for (const { body, headers, condition } of cases) {
      const { response, decision } = await decide(failing, { ...accept, "if-none-match": condition }, body, headers)
      expect(response.status).toBe(406)
      expect(decision).toBe("not-acceptable")
      expect(response.body).toBeNull()
    }
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("falls back to identity bytes without throwing when codec.encode rejects", async () => {
    const { response, decision } = await decide(failing, gzip, text, { ...html, etag: '"strong"', "accept-ranges": "bytes" })
    expect(decision).toBe("identity:error")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(response.headers.get("etag")).toBe('"strong"')
    expect(response.headers.get("accept-ranges")).toBe("bytes")
    expect(response.headers.get("content-length")).toBe(String(new TextEncoder().encode(text).byteLength))
    expect(await response.text()).toBe(text)
  })

  it("falls back to identity stream without throwing when codec.stream throws", async () => {
    const { response, decision } = await decide(failing, gzip, live("hello ", "world"), { ...html, etag: '"strong"', "accept-ranges": "bytes" })
    expect(decision).toBe("identity:error")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(response.headers.get("etag")).toBe('"strong"')
    expect(response.headers.get("accept-ranges")).toBe("bytes")
    expect(await response.text()).toBe("hello world")
  })

  it.each([true, false])("flushes oversized Brotli streams on pause (declared length: %s)", async (declared) => {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("hello world"))
      },
    })
    const out = await answer(createCompressorInternal(createZlibCodecs(), { maxBuffer: declared ? 1024 : 10 }),
      { "accept-encoding": "br" }, body, declared ? { ...html, "content-length": "1048577" } : html)
    expect(out.headers.get("content-encoding")).toBe("br")
    const reader = out.body!.getReader()
    try {
      const { value } = await reader.read()
      expect(value?.byteLength).toBeGreaterThan(0)
    }
    finally {
      await reader.cancel()
    }
  })

  it("never calls stream() for live bodies on codecs with canFlush: false and forwards chunks immediately", async () => {
    const streamSpy = vi.fn(() => new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array>())
    const internal = createCompressorInternal({
      gzip: {
        canFlush: false,
        encode: async bytes => bytes,
        stream: streamSpy,
      },
    })
    let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start: (c) => {
        controller = c
      },
    })
    const { response, decision } = await decide(internal, gzip, body)
    expect(decision).toBe("identity:live")
    expect(streamSpy).not.toHaveBeenCalled()
    expect(response.headers.get("content-encoding")).toBeNull()
    if (!response.body) throw new Error("expected response body")
    const reader = response.body.getReader()
    controller.enqueue(new TextEncoder().encode("first"))
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe("first")
    controller.enqueue(new TextEncoder().encode(" second"))
    controller.close()
    const second = await reader.read()
    expect(new TextDecoder().decode(second.value)).toBe(" second")
    expect((await reader.read()).done).toBe(true)
  })

  it("reports accurate CompressDecision values and non-negative durations", async () => {
    const nodeInternal = createCompressorInternal(createZlibCodecs())
    const webInternal = createCompressorInternal(createWebCodecs())
    const hostInternal = createCompressorInternal(createZlibCodecs(), { encodings: [] })

    const encoded = await decide(nodeInternal, all)
    expect(encoded.decision).toBe("zstd")
    expect(encoded.durationMs).toBeGreaterThanOrEqual(0)

    const small = await decide(nodeInternal, all, "hi")
    expect(small.decision).toBe("identity:threshold")

    const image = await decide(nodeInternal, all, new Uint8Array(2048), { "content-type": "image/png" })
    expect(image.decision).toBe("identity:type")

    const noTransform = await decide(nodeInternal, all, text, { ...html, "cache-control": "no-transform" })
    expect(noTransform.decision).toBe("identity:no-transform")

    const noise = crypto.getRandomValues(new Uint8Array(4096))
    const incompressible = await decide(nodeInternal, all, noise, { "content-type": "text/plain" })
    expect(incompressible.decision).toBe("identity:incompressible")

    const negotiated = await nodeInternal.respondWithDecision(request(), new Response(text, { headers: html }))
    expect(negotiated.decision).toBe("identity:negotiated")

    const liveIdentity = await decide(webInternal, gzip, live("chunk"))
    expect(liveIdentity.decision).toBe("identity:live")

    const host = await decide(hostInternal, all)
    expect(host.decision).toBe("identity:host")

    const devInternal = createCompressorInternal(createZlibCodecs(), { compressor: "off", dev: true, encodings: [] })
    const devBuffered = await decide(devInternal, all)
    expect(devBuffered.decision).toBe("identity:dev")
    const devLive = await decide(devInternal, all, live("a", "b"))
    expect(devLive.decision).toBe("identity:dev")
    const devUntagged = await createCompressorInternal(createZlibCodecs(), { compressor: "off", dev: true, encodings: [], etag: false })
      .respondWithDecision(request(all), new Response(text, { headers: html }))
    expect(devUntagged.decision).toBe("identity:dev")

    const offInternal = createCompressorInternal(createZlibCodecs(), { compressor: "off", dev: false, encodings: [] })
    const offDecision = await decide(offInternal, all)
    expect(offDecision.decision).toBe("identity:off")

    const tag = encoded.response.headers.get("etag") ?? ""
    const notMod = await decide(nodeInternal, { ...all, "if-none-match": tag })
    expect(notMod.decision).toBe("not-modified")

    const notAcc = await decide(nodeInternal, { "accept-encoding": "identity;q=0" })
    expect(notAcc.decision).toBe("not-acceptable")

    const passthrough = await nodeInternal.respondWithDecision(
      request(all),
      new Response(null, { status: 204, headers: html }),
    )
    expect(passthrough.decision).toBe("passthrough")
  })
})
