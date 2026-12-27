import * as zlib from "node:zlib"
import { describe, expect, it } from "vitest"

import { createWebCodecs } from "../src/codecs.ts"
import { createZlibCodecs } from "../src/codecs.node.ts"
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
