import { describe, expect, it } from "vitest"

import { readEvents } from "../src/client/live.ts"

function body(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

async function read(chunks: string[]) {
  const events = []
  for await (const event of readEvents(body(chunks))) events.push(event)
  return events
}

describe("readEvents", () => {
  it("reads events split across chunks, with CRLF, comments and data on many lines", async () => {
    expect(await read([
      ": ping\n\n",
      "event: pull\nid: 4\nda",
      "ta: {\"a\":1}\r",
      "\n\r\n",
      "data: one\ndata:two\n\n",
      "event: error\rdata: {}\r\r",
      "data: no end",
    ])).toEqual([
      { type: "pull", data: "{\"a\":1}" },
      { type: "message", data: "one\ntwo" },
      { type: "error", data: "{}" },
    ])
  })

  it("reads an event that ends with a `\\r` before the body ends", async () => {
    expect(await read(["event: change\rdata: ok\r\r"])).toEqual([{ type: "change", data: "ok" }])
    expect(await read(["data: a\r", "\r", "\ndata: b\r\n", "\r\n"])).toEqual([
      { type: "message", data: "a" },
      { type: "message", data: "b" },
    ])
    expect(await read(["event: pull\r", "\ndata: a\r", "\r"])).toEqual([{ type: "pull", data: "a" }])
  })

  it("yields an event that ends with a `\\r` while the body stays open", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start: c => void (controller = c) })
    controller.enqueue(new TextEncoder().encode("data: ok\r\r"))
    const events = readEvents(stream)
    expect((await events.next()).value).toEqual({ type: "message", data: "ok" })
    controller.close()
    expect((await events.next()).done).toBe(true)
  })

  it("decodes a character split across chunks", async () => {
    const bytes = new TextEncoder().encode("data: é\n\n")
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 7))
        controller.enqueue(bytes.slice(7))
        controller.close()
      },
    })
    const events = []
    for await (const event of readEvents(stream)) events.push(event)
    expect(events).toEqual([{ type: "message", data: "é" }])
  })

  it("reads a multi-chunk large event linearly and handles CR/LF and UTF-8 splits at chunk boundaries", async () => {
    const payload = "a".repeat(256 * 1024)
    const raw = `event: pull\r\ndata: ${payload}\r\n\r\n`
    const bytes = new TextEncoder().encode(raw)
    const chunks: Uint8Array[] = []
    for (let i = 0; i < bytes.length; i += 16 * 1024) {
      chunks.push(bytes.subarray(i, Math.min(i + 16 * 1024, bytes.length)))
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    })
    const events = []
    for await (const event of readEvents(stream)) events.push(event)
    expect(events).toEqual([{ type: "pull", data: payload }])

    const accent = new TextEncoder().encode("é")
    const boundaryStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder()
        controller.enqueue(enc.encode("data: first\r"))
        controller.enqueue(enc.encode("\n"))
        controller.enqueue(enc.encode("data: second\r"))
        controller.enqueue(enc.encode("\n\r"))
        controller.enqueue(enc.encode("\n"))
        controller.enqueue(enc.encode("data: third\r"))
        controller.enqueue(accent.slice(0, 1))
        controller.enqueue(new Uint8Array([...accent.slice(1), ...enc.encode("\n\n")]))
        controller.close()
      },
    })
    const boundaryEvents = []
    for await (const event of readEvents(boundaryStream)) boundaryEvents.push(event)
    expect(boundaryEvents).toEqual([
      { type: "message", data: "first\nsecond" },
      { type: "message", data: "third" },
    ])
  })
})
