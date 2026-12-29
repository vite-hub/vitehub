import * as zlib from "node:zlib"
import { describe, expect, it } from "vitest"

import { BODY_TAG, createWebCodecs } from "../src/codecs.ts"
import { createZlibCodecs } from "../src/codecs.node.ts"
import { bodyTag } from "../src/etag.ts"
import { createCompressor } from "../src/index.node.ts"
import type { Encoding } from "../src/types.ts"

const zlibCodecs = createZlibCodecs()
const webCodecs = createWebCodecs()
const encoder = new TextEncoder()
const text = "vitehub compress round-trips this line through codecs. ".repeat(400)
const bytes = encoder.encode(text)

const decode: Record<Encoding, (input: Uint8Array) => Uint8Array> = {
  zstd: input => zlib.zstdDecompressSync(input, { finishFlush: zlib.constants.ZSTD_e_continue }),
  br: input =>
    zlib.brotliDecompressSync(input, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }),
  gzip: input => zlib.gunzipSync(input, { finishFlush: zlib.constants.Z_SYNC_FLUSH }),
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  encoding: Encoding,
  expected: string,
): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = []
  for (;;) {
    const next = await reader.read()
    if (next.done) throw new Error("ended early")
    chunks.push(next.value)
    const prefix = decode[encoding](Buffer.concat(chunks))
    if (new TextDecoder().decode(prefix) === expected) return chunks
  }
}

async function readAll(reader: ReadableStreamDefaultReader<Uint8Array>, chunks: Uint8Array[]) {
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    chunks.push(next.value)
  }
  return Buffer.concat(chunks)
}

function source(chunks: Uint8Array<ArrayBuffer>[]): ReadableStream<Uint8Array<ArrayBuffer>> {
  return new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift()
      if (chunk) controller.enqueue(chunk)
      else controller.close()
    },
  })
}

describe("node:zlib codecs", () => {
  it("offers zstd, br and gzip with canFlush enabled on this Node", () => {
    expect(Object.keys(zlibCodecs).sort()).toEqual(["br", "gzip", "zstd"])
    for (const encoding of ["zstd", "br", "gzip"] as const) {
      expect(zlibCodecs[encoding]?.canFlush).toBe(true)
    }
  })

  describe.each(["zstd", "br", "gzip"] as const)("%s", (encoding) => {
    const codec = zlibCodecs[encoding]
    if (!codec) throw new Error(`no ${encoding} codec`)

    it("round-trips buffered bytes", async () => {
      const encoded = await codec.encode(bytes)
      expect(encoded.byteLength).toBeLessThan(bytes.byteLength)
      expect(encoded.buffer.byteLength).toBe(encoded.byteLength)
      expect(new TextDecoder().decode(decode[encoding](encoded))).toBe(text)
    })

    it("round-trips buffered bytes at every level it is given", async () => {
      for (const level of [1, 9]) {
        expect(new TextDecoder().decode(decode[encoding](await codec.encode(bytes, level)))).toBe(text)
      }
    })

    it("round-trips a stream", async () => {
      const chunks = [bytes.slice(0, 5000), bytes.slice(5000, 9000), bytes.slice(9000)]
      const encoded = await collect(source(chunks).pipeThrough(codec.stream()))
      expect(new TextDecoder().decode(decode[encoding](encoded))).toBe(text)
    })

    it("round-trips an unbuffered oversized stream with flush: false at equal or better compression", async () => {
      const chunks = Array.from({ length: 16 }, (_, index) => bytes.slice(index * 1024, (index + 1) * 1024))
      const flushed = await collect(source([...chunks]).pipeThrough(codec.stream(undefined, { flush: true })))
      const buffered = await collect(source([...chunks]).pipeThrough(codec.stream(undefined, { flush: false })))
      const expected = text.slice(0, 16 * 1024)
      expect(new TextDecoder().decode(decode[encoding](buffered))).toBe(expected)
      expect(buffered.byteLength).toBeLessThanOrEqual(flushed.byteLength)
    })

    it("round-trips an empty stream", async () => {
      const encoded = await collect(source([]).pipeThrough(codec.stream()))
      expect(decode[encoding](encoded).byteLength).toBe(0)
    })

    it("preserves bytes when the producer reuses a buffer after each write", async () => {
      const stream = codec.stream()
      const output = collect(stream.readable)
      const writer = stream.writable.getWriter()
      const buffer = new Uint8Array(32 * 1024)
      const expected: Uint8Array[] = []
      for (const size of [11, buffer.length, 10000, 10000]) {
        const chunk = buffer.fill(expected.length + 1).subarray(0, size)
        expected.push(chunk.slice())
        await writer.write(chunk)
      }
      buffer.fill(0)
      await writer.close()
      expect(Buffer.from(decode[encoding](await output)).equals(Buffer.concat(expected))).toBe(true)
    })

    it("round-trips a stream without intermediate flushes when flush is false", async () => {
      const chunks = Array.from({ length: 200 }, (_, i) =>
        encoder.encode(`<li data-id="${i}">item ${i} vitehub compress streaming batch</li>\n`))
      const expected = chunks.map(c => new TextDecoder().decode(c)).join("")
      const encoded = await collect(source(chunks).pipeThrough(codec.stream(undefined, { flush: false })))
      expect(new TextDecoder().decode(decode[encoding](encoded))).toBe(expected)
      const oneShot = await codec.encode(encoder.encode(expected))
      expect(encoded.byteLength).toBeLessThan(oneShot.byteLength * 1.5 + 64)
    })

    it("coalesces burst chunks on live streams without per-chunk flush bloat and still flushes on pause", async () => {
      let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
      const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (c) => {
          controller = c
        },
      })
      const reader = input.pipeThrough(codec.stream()).getReader()
      const head = "<!doctype html><head><title>SSR</title></head><body>"
      controller.enqueue(encoder.encode(head))
      controller.enqueue(new Uint8Array(0))
      const flushed = await readUntil(reader, encoding, head)

      const bodyParts = Array.from({ length: 200 }, (_, i) =>
        `<article data-id="${i}"><h3>Product #${i}</h3><p>Description ${i} price $${(10 + i).toFixed(2)}</p></article>\n`)
      for (const part of bodyParts) {
        controller.enqueue(encoder.encode(part))
      }
      controller.close()

      const whole = await readAll(reader, flushed)
      const fullText = head + bodyParts.join("")
      expect(new TextDecoder().decode(decode[encoding](whole))).toBe(fullText)
      const oneShot = await codec.encode(encoder.encode(fullText))
      expect(whole.byteLength).toBeLessThan(oneShot.byteLength * 1.5 + 128)
    })

    it("settles the final batch when the reader cancels during close", async () => {
      const stream = codec.stream()
      const writer = stream.writable.getWriter()
      const reader = stream.readable.getReader()
      const read = reader.read()
      await writer.write(encoder.encode("final batch"))
      const close = writer.close()
      await Promise.resolve()
      await Promise.all([reader.cancel(), close])
      expect((await read).done).toBe(true)
    })

    it("cleans up cleanly when a live stream is cancelled while a flush is pending", async () => {
      let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
      const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (c) => {
          controller = c
        },
      })
      const reader = input.pipeThrough(codec.stream()).getReader()
      controller.enqueue(encoder.encode("pending chunk"))
      await reader.cancel("client disconnected")
    })

    it("emits the first chunk before the source writes the second", async () => {
      let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
      const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (c) => {
          controller = c
        },
      })
      const reader = input.pipeThrough(codec.stream()).getReader()
      controller.enqueue(encoder.encode("first chunk, "))
      const chunks = await readUntil(reader, encoding, "first chunk, ")
      controller.enqueue(encoder.encode("second chunk"))
      controller.close()
      const whole = await readAll(reader, chunks)
      expect(new TextDecoder().decode(decode[encoding](whole))).toBe("first chunk, second chunk")
    })
  })

  it("produces byte-identical weak ETags from the Node SHA-1 hasher and Web Crypto bodyTag", async () => {
    const nodeHasher = zlibCodecs[BODY_TAG]
    if (!nodeHasher) throw new Error("expected Node body tagger")
    for (const sample of [new Uint8Array(0), encoder.encode("hello"), bytes]) {
      expect(await nodeHasher(sample)).toBe(await bodyTag(sample))
    }
  })

  it("streams a live body to the client before its source writes the second chunk", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start: (c) => {
        controller = c
      },
    })
    const request = new Request("http://localhost/", { headers: { "accept-encoding": "gzip" } })
    const response = await createCompressor().respond(
      request,
      new Response(body, { headers: { "content-type": "text/plain" } }),
    )
    expect(response.headers.get("content-encoding")).toBe("gzip")
    expect(response.headers.has("content-length")).toBe(false)
    if (!response.body) throw new Error("expected response body")
    const reader = response.body.getReader()
    controller.enqueue(encoder.encode("hello "))
    const chunks = await readUntil(reader, "gzip", "hello ")
    controller.enqueue(encoder.encode("world"))
    controller.close()
    expect(new TextDecoder().decode(decode.gzip(await readAll(reader, chunks)))).toBe("hello world")
  })
})

describe("web CompressionStream codecs", () => {
  it("marks every Web codec with canFlush: false", () => {
    expect(webCodecs.gzip?.canFlush).toBe(false)
    for (const codec of Object.values(webCodecs)) {
      expect(codec?.canFlush).toBe(false)
    }
  })

  it.each([0, 16384, 16385])("round-trips a %i-byte gzip input view", async (size) => {
    const codec = webCodecs.gzip
    if (!codec) throw new Error("expected gzip")
    const input = crypto.getRandomValues(new Uint8Array(size + 6)).subarray(3, size + 3)
    const encoded = await codec.encode(input)
    expect(zlib.gunzipSync(encoded).equals(input)).toBe(true)
  })

  it("round-trips buffered and streamed bodies on every supported Web codec", async () => {
    for (const encoding of ["zstd", "br", "gzip"] as const) {
      const codec = webCodecs[encoding]
      if (!codec) continue
      const encoded = await codec.encode(bytes)
      expect(encoded.byteLength).toBeLessThan(bytes.byteLength)
      expect(new TextDecoder().decode(decode[encoding](encoded))).toBe(text)
      const chunks = [bytes.slice(0, 5000), bytes.slice(5000)]
      const streamed = await collect(source(chunks).pipeThrough(codec.stream()))
      expect(new TextDecoder().decode(decode[encoding](streamed))).toBe(text)
    }
  })
})
