import { describe, expect, it } from "vitest"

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
})
