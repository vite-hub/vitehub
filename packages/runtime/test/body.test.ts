import { setImmediate } from "node:timers/promises"
import { describe, expect, expectTypeOf, it } from "vitest"

import type { ReadBodyOptions } from "../src/body.ts"
import { readBody } from "../src/body.ts"
import { runtimeErrorDiagnostics } from "../src/error-diagnostics.ts"

function streamOf(chunks: Uint8Array[], onCancel?: () => void): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream({
    pull(controller) {
      const chunk = chunks[index++]
      if (chunk) controller.enqueue(chunk)
      else controller.close()
    },
    cancel: onCancel,
  })
}

const bytes = (size: number) => new Uint8Array(size).fill(97)

describe("readBody", () => {
  it("reads text and bytes that fit", async () => {
    expect(await readBody(new Response("héllo"), { maxBytes: 100 })).toBe("héllo")
    expect(await readBody(new Response(bytes(4)), { maxBytes: 4, as: "bytes" })).toEqual(bytes(4))
    expect(await readBody(new Response(null), { maxBytes: 4 })).toBe("")
  })

  it("requires an explicit bytes mode", () => {
    expectTypeOf<{ maxBytes: number }>().not.toMatchTypeOf<ReadBodyOptions<"bytes">>()
  })

  it("ignores a Content-Length on a response with no body", async () => {
    const response = new Response(null, { headers: { "content-length": "1000" } })
    expect(await readBody(response, { maxBytes: 10 })).toBe("")
  })

  it("counts decoded bytes instead of the encoded Content-Length", async () => {
    const headers = { "content-encoding": "gzip", "content-length": "25" }
    expect(await readBody(new Response("hello", { headers }), { maxBytes: 10 })).toBe("hello")
    await expect(readBody(new Response("hello", { headers }), { maxBytes: 4 })).rejects.toMatchObject({
      code: "RUNTIME_BODY_TOO_LARGE",
    })
  })

  it.each([NaN, Infinity, -1])("rejects an invalid maxBytes of %s", async (maxBytes) => {
    const response = new Response("hello")
    await expect(readBody(response, { maxBytes })).rejects.toMatchObject({ code: "RUNTIME_BODY_LIMIT_INVALID" })
    expect(response.bodyUsed).toBe(false)
  })

  it("refuses a Content-Length over the limit without reading", async () => {
    let read = false
    const body = new ReadableStream<Uint8Array>({ pull() { read = true }, cancel() {} })
    const response = new Response(body, { headers: { "content-length": "1000" } })
    const error = await readBody(response, { maxBytes: 10 }).catch((caught: unknown) => caught)
    expect(runtimeErrorDiagnostics.RUNTIME_BODY_TOO_LARGE.is(error)).toBe(true)
    expect(read).toBe(false)
    expect(body.locked).toBe(false)
  })

  it("stops reading at the first chunk over the limit when Content-Length is missing or false", async () => {
    let cancelled = false
    let pulled = 0
    const chunks = Array.from({ length: 50 }, () => bytes(10))
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(chunks[pulled - 1]!)
      },
      cancel() { cancelled = true },
    })
    const response = new Response(body, { headers: { "content-length": "5" } })
    const error = await readBody(response, { maxBytes: 25 }).catch((caught: unknown) => caught)
    expect(runtimeErrorDiagnostics.RUNTIME_BODY_TOO_LARGE.is(error)).toBe(true)
    expect(error).toMatchObject({ code: "RUNTIME_BODY_TOO_LARGE" })
    expect(cancelled).toBe(true)
    expect(pulled).toBeLessThan(10)
  })

  it("accepts a body of exactly maxBytes across chunks", async () => {
    const response = new Response(streamOf([bytes(5), bytes(5)]))
    expect(await readBody(response, { maxBytes: 10, as: "bytes" })).toEqual(bytes(10))
  })

  it.each([false, true])("rejects before a clone is read (Content-Length: %s)", async (hasLength) => {
    const response = new Response(streamOf(Array.from({ length: 5 }, () => bytes(20))), {
      headers: hasLength ? { "content-length": "100" } : {},
    })
    const clone = response.clone()
    const read = readBody(response, { maxBytes: 10 })
    const outcome = await Promise.race([read.catch((error: unknown) => error), setImmediate("pending")])
    try {
      expect(outcome).toMatchObject({ code: "RUNTIME_BODY_TOO_LARGE" })
    } finally {
      expect(await clone.bytes()).toEqual(bytes(100))
    }
  })

  it.each([false, true])("preserves the size error when cancellation fails (Content-Length: %s)", async (hasLength) => {
    const body = streamOf([bytes(20)], () => { throw new Error("Cancellation failed") })
    const response = new Response(body, { headers: hasLength ? { "content-length": "20" } : {} })
    await expect(readBody(response, { maxBytes: 10 })).rejects.toMatchObject({ code: "RUNTIME_BODY_TOO_LARGE" })
  })

  describe("truncate", () => {
    it("returns the first maxBytes bytes and cancels the rest of the stream", async () => {
      let cancelled = false
      let pulled = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++
          controller.enqueue(bytes(10))
        },
        cancel() { cancelled = true },
      })
      const response = new Response(body, { headers: { "content-length": "500" } })
      expect(await readBody(response, { maxBytes: 25, as: "bytes", truncate: true })).toEqual(bytes(25))
      expect(cancelled).toBe(true)
      expect(pulled).toBeLessThan(10)
    })

    it("stops at a chunk boundary without another read", async () => {
      let pulled = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++
          controller.enqueue(bytes(10))
        },
      }, { highWaterMark: 0 })
      expect(await readBody(new Response(body), { maxBytes: 20, truncate: true })).toBe("a".repeat(20))
      expect(pulled).toBe(2)
    })

    it.each([0.5, 1.5])("stops at the whole-byte budget for maxBytes %s", async (maxBytes) => {
      let pulled = 0
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (++pulled > Math.floor(maxBytes)) throw new Error("Unexpected pull past the whole-byte budget")
          controller.enqueue(bytes(2))
        },
        cancel() { cancelled = true },
      }, { highWaterMark: 0 })
      expect(await readBody(new Response(body), { maxBytes, as: "bytes", truncate: true })).toEqual(bytes(Math.floor(maxBytes)))
      expect(cancelled).toBe(true)
    })

    it("returns a body under the limit unchanged", async () => {
      expect(await readBody(new Response("héllo"), { maxBytes: 100, truncate: true })).toBe("héllo")
      expect(await readBody(new Response(null), { maxBytes: 0, truncate: true })).toBe("")
    })

    it("reads nothing with a maxBytes of 0", async () => {
      let read = false
      const body = new ReadableStream<Uint8Array>({ pull() { read = true } }, { highWaterMark: 0 })
      expect(await readBody(new Response(body), { maxBytes: 0, truncate: true })).toBe("")
      expect(read).toBe(false)
    })

    it.each([3, 3.5, 4, 5])("does not split a UTF-8 character with maxBytes %s", async (maxBytes) => {
      const text = "ab€"
      const response = new Response(text)
      expect(await readBody(response, { maxBytes, truncate: true })).toBe(maxBytes === 5 ? text : "ab")
    })

    it("keeps raw bytes when a limit cuts a UTF-8 character", async () => {
      const encoded = new TextEncoder().encode("ab€")
      expect(await readBody(new Response(encoded), { maxBytes: 3, as: "bytes", truncate: true })).toEqual(encoded.subarray(0, 3))
    })
  })
})
