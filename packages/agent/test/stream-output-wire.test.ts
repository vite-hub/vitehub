import { gzipSync } from "node:zlib"
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from "ai"
import { describe, expect, it } from "vitest"

import { createAgentUIMessageStreamResponse, encodeUIMessageStream, finalizeUiMessageStreamOutput, uiMessageStreamFromResponse } from "../src/stream-output.ts"

const realisticTokens = [
  "The", " build", " finished", " in", " 14", " seconds", " with", " zero", " warnings", ".",
  " Three", " routes", " updated", " after", " the", " cache", " entry", " expired", " on", " edge",
  " nodes", ",", " and", " every", " worker", " picked", " up", " the", " fresh", " manifest",
  " without", " dropping", " active", " connections", ".", " Next", ",", " check", " queue", " depth",
  " across", " primary", " and", " standby", " shards", " before", " enabling", " traffic", " shift", ".",
]

function twoHundredTokens(): string[] {
  return Array.from({ length: 200 }, (_, index) => realisticTokens[index % realisticTokens.length]!)
}

function parseSseFrames(body: string): unknown[] {
  return body
    .split("\n\n")
    .filter(Boolean)
    .map(frame => frame.startsWith("data: ") ? frame.slice(6) : frame)
    .filter(data => data !== "[DONE]")
    .map(data => JSON.parse(data))
}

async function collectFinalParts(response: Response & { body: ReadableStream<Uint8Array> }): Promise<UIMessage["parts"]> {
  let parts: UIMessage["parts"] = []
  for await (const message of readUIMessageStream({ stream: uiMessageStreamFromResponse(response) as ReadableStream<UIMessageChunk> })) {
    parts = message.parts
  }
  return parts
}

describe("Agent UI message roles", () => {
  it.each(["native", "plain", "user-only"])("filters user text from %s results without a projection", async (kind) => {
    const content = [{ type: "text", role: "user", text: "private question" }]
    if (kind !== "user-only") content.push({ type: "text", role: "assistant", text: "public reply" })
    const text = content.map(part => part.text).join("")
    const rendered = kind === "native"
      ? { text, toUIMessageStream: () => ReadableStream.from(content.map(part => ({ type: "text-delta", id: "0", role: part.role, delta: part.text }))) }
      : { content, text }
    const output = await finalizeUiMessageStreamOutput(rendered, false, () => undefined)
    const chunks = []
    for await (const chunk of output.value) chunks.push(chunk)
    expect(JSON.stringify(chunks)).not.toContain("private question")
    if (kind !== "user-only") expect(JSON.stringify(chunks)).toContain("public reply")
  })
})

describe("Agent SSE wire compaction", () => {
  it("assigns short sequential part IDs in async iterable UI streams", async () => {
    async function* events() {
      yield { text: "First ", type: "text-delta" }
      yield { text: "part.", type: "text-delta" }
      yield { id: "call-1", input: { query: "status" }, name: "inspect", type: "tool-call" }
      yield { id: "call-1", name: "inspect", output: "ok", type: "tool-result" }
      yield { text: "Second part.", type: "text-delta" }
      yield { type: "finish" }
    }

    const output = await finalizeUiMessageStreamOutput(events(), false, () => undefined)
    const chunks: unknown[] = []
    for await (const chunk of output.value) chunks.push(chunk)

    const textStarts = chunks.filter((chunk): chunk is { id: string, type: "text-start" } =>
      typeof chunk === "object" && chunk !== null && Reflect.get(chunk, "type") === "text-start")
    const textDeltas = chunks.filter((chunk): chunk is { delta: string, id: string, type: "text-delta" } =>
      typeof chunk === "object" && chunk !== null && Reflect.get(chunk, "type") === "text-delta")

    expect(textStarts.map(chunk => chunk.id)).toEqual(["0", "1"])
    expect(textDeltas.map(chunk => chunk.id)).toEqual(["0", "0", "1"])
  })

  it("compacts text IDs and batches reasoning deltas without changing reasoning IDs", async () => {
    const reasoningId = "550e8400-e29b-41d4-a716-446655440001"
    const textId = "550e8400-e29b-41d4-a716-446655440002"
    const stream = new ReadableStream<UIMessageChunk>({
      start(controller) {
        controller.enqueue({ messageId: "550e8400-e29b-41d4-a716-446655440000", type: "start" })
        controller.enqueue({ id: reasoningId, type: "reasoning-start" })
        controller.enqueue({ delta: "Plan ", id: reasoningId, type: "reasoning-delta" })
        controller.enqueue({ delta: "step ", id: reasoningId, type: "reasoning-delta" })
        controller.enqueue({ delta: "one.", id: reasoningId, type: "reasoning-delta" })
        controller.enqueue({ id: reasoningId, type: "reasoning-end" })
        controller.enqueue({ id: textId, type: "text-start" })
        controller.enqueue({ delta: "Answer ", id: textId, type: "text-delta" })
        controller.enqueue({ delta: "ready.", id: textId, type: "text-delta" })
        controller.enqueue({ id: textId, type: "text-end" })
        controller.enqueue({ finishReason: "stop", type: "finish" })
        controller.close()
      },
    })

    const response = createAgentUIMessageStreamResponse({ stream })
    const raw = await response.text()
    expect(raw).not.toContain(textId)

    const frames = parseSseFrames(raw)
    expect(frames.slice(1, 7)).toEqual([
      { id: reasoningId, type: "reasoning-start" },
      { delta: "Plan ", id: reasoningId, type: "reasoning-delta" },
      { delta: "step one.", id: reasoningId, type: "reasoning-delta" },
      { id: reasoningId, type: "reasoning-end" },
      { id: "0", type: "text-start" },
      { delta: "Answer ", id: "0", type: "text-delta" },
    ])
    expect(frames).toContainEqual({ id: "0", type: "text-end" })

    const replay = new Response(raw, { headers: response.headers }) as Response & { body: ReadableStream<Uint8Array> }
    const parts = await collectFinalParts(replay)
    expect(parts).toMatchObject([
      { id: reasoningId, text: "Plan step one.", type: "reasoning" },
      { text: "Answer ready.", type: "text" },
    ])
  })

  it("keeps coalesced deltas within 512 characters without splitting upstream chunks", async () => {
    const id = "text-part"
    const fullBatch = ["a".repeat(500), "b".repeat(12)]
    const largeDelta = "d".repeat(513)
    const deltas = ["first", ...fullBatch, "next", largeDelta, "last"]
    const response = createAgentUIMessageStreamResponse({ stream: ReadableStream.from<UIMessageChunk>([
      { id, type: "text-start" },
      ...deltas.map(delta => ({ delta, id, type: "text-delta" as const })),
      { id, type: "text-end" },
    ]) })

    expect(parseSseFrames(await response.text())).toEqual([
      { id: "0", type: "text-start" },
      ...["first", fullBatch.join(""), "next", largeDelta, "last"].map(delta => ({ delta, id: "0", type: "text-delta" })),
      { id: "0", type: "text-end" },
    ])
  })

  it("flushes the first token immediately and preserves metadata and errors around coalesced deltas", async () => {
    let releaseAfterFirst!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseAfterFirst = resolve
    })
    let step = 0
    const stream = new ReadableStream<unknown>({
      async pull(controller) {
        if (step === 0) controller.enqueue({ id: "part-uuid-1234567890", type: "text-start" })
        else if (step === 1) controller.enqueue({ delta: "First", id: "part-uuid-1234567890", type: "text-delta" })
        else if (step === 2) {
          await gate
          controller.enqueue({ delta: " second", id: "part-uuid-1234567890", type: "text-delta" })
          controller.enqueue({ delta: " third", id: "part-uuid-1234567890", type: "text-delta" })
          controller.enqueue({ delta: " meta", id: "part-uuid-1234567890", providerMetadata: { provider: { k: "v" } }, type: "text-delta" })
          controller.enqueue({ delta: " fourth", id: "part-uuid-1234567890", type: "text-delta" })
          controller.enqueue({ id: "part-uuid-1234567890", type: "text-end" })
          controller.close()
        }
        step++
      },
    })

    const reader = encodeUIMessageStream(stream).getReader()
    expect(await reader.read()).toEqual({ done: false, value: 'data: {"id":"0","type":"text-start"}\n\n' })
    const firstToken = await Promise.race([
      reader.read(),
      new Promise<"blocked">(resolve => setTimeout(() => resolve("blocked"), 50)),
    ])
    expect(firstToken).toEqual({ done: false, value: 'data: {"delta":"First","id":"0","type":"text-delta"}\n\n' })

    releaseAfterFirst()
    const rest: string[] = []
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      rest.push(next.value)
    }
    expect(rest).toEqual([
      'data: {"type":"text-delta","id":"0","delta":" second third"}\n\n',
      'data: {"delta":" meta","id":"0","providerMetadata":{"provider":{"k":"v"}},"type":"text-delta"}\n\n',
      'data: {"delta":" fourth","id":"0","type":"text-delta"}\n\n',
      'data: {"id":"0","type":"text-end"}\n\n',
      "data: [DONE]\n\n",
    ])
  })

  it("flushes coalesced deltas before reporting a downstream stream error", async () => {
    let phase = 0
    const stream = new ReadableStream<unknown>({
      pull(controller) {
        if (phase === 0) {
          controller.enqueue({ id: "550e8400-e29b-41d4-a716-446655440000", type: "text-start" })
          controller.enqueue({ delta: "A", id: "550e8400-e29b-41d4-a716-446655440000", type: "text-delta" })
          controller.enqueue({ delta: "B", id: "550e8400-e29b-41d4-a716-446655440000", type: "text-delta" })
          controller.enqueue({ delta: "C", id: "550e8400-e29b-41d4-a716-446655440000", type: "text-delta" })
          phase = 1
          return
        }
        controller.error(new Error("Upstream disconnected."))
      },
    })

    const body = await createAgentUIMessageStreamResponse({ stream }).text()
    expect(body.split("\n\n").filter(Boolean)).toEqual([
      'data: {"id":"0","type":"text-start"}',
      'data: {"delta":"A","id":"0","type":"text-delta"}',
      'data: {"type":"text-delta","id":"0","delta":"BC"}',
      'data: {"errorText":"Upstream disconnected.","type":"error"}',
      "data: [DONE]",
    ])
  })

  it("reduces raw and gzip wire bytes on a 200-token SSE stream", async () => {
    const tokens = twoHundredTokens()
    const uuid = "550e8400-e29b-41d4-a716-446655440000"
    const baselineChunks: UIMessageChunk[] = [
      { messageId: uuid, type: "start" },
      { id: uuid, type: "text-start" },
      ...tokens.map(delta => ({ delta, id: uuid, type: "text-delta" as const })),
      { id: uuid, type: "text-end" },
      { finishReason: "stop", type: "finish" },
    ]
    const baselineWire = `${baselineChunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`
    const baselineRaw = Buffer.byteLength(baselineWire, "utf8")
    const baselineGzip = gzipSync(Buffer.from(baselineWire, "utf8")).byteLength

    const burstResponse = createAgentUIMessageStreamResponse({
      stream: new ReadableStream<UIMessageChunk>({
        start(controller) {
          for (const chunk of baselineChunks) controller.enqueue(chunk)
          controller.close()
        },
      }),
    })
    const burstWire = await burstResponse.text()
    const burstRaw = Buffer.byteLength(burstWire, "utf8")
    const burstGzip = gzipSync(Buffer.from(burstWire, "utf8")).byteLength

    let pacedIndex = 0
    const pacedResponse = createAgentUIMessageStreamResponse({
      stream: new ReadableStream<UIMessageChunk>({
        async pull(controller) {
          const chunk = baselineChunks[pacedIndex++]
          if (!chunk) {
            controller.close()
            return
          }
          if (chunk.type === "text-delta") await new Promise(resolve => setTimeout(resolve, 0))
          controller.enqueue(chunk)
        },
      }),
    })
    const pacedWire = await pacedResponse.text()
    const pacedRaw = Buffer.byteLength(pacedWire, "utf8")
    const pacedGzip = gzipSync(Buffer.from(pacedWire, "utf8")).byteLength

    expect(burstRaw).toBeLessThan(baselineRaw * 0.25)
    expect(burstGzip).toBeLessThan(baselineGzip)
    expect(pacedRaw).toBeLessThan(baselineRaw * 0.7)
    expect(pacedGzip).toBeLessThan(baselineGzip)

    const replay = new Response(burstWire, { headers: burstResponse.headers }) as Response & { body: ReadableStream<Uint8Array> }
    const parts = await collectFinalParts(replay)
    expect(parts).toEqual([{ state: "done", text: tokens.join(""), type: "text" }])
  })

  it("parses SSE frames identically to the quadratic splitter at random chunk boundaries", async () => {
    const separators = ["\r\n\r\n", "\n\n", "\r\n\n", "\n\r\n"]
    const payloads = ['{"type":"text-delta","delta":"héllo 🌍 wörld"}', '{"type":"start"}', '{"n":1}', '{"emoji":"日本語"}']
    function reference(chunks: Uint8Array[]): unknown[][] {
      const decoder = new TextDecoder()
      const out: unknown[] = []
      const snapshots: unknown[][] = []
      let buffer = ""
      const enqueueFrames = (flush: boolean) => {
        const frames = buffer.split(/\r?\n\r?\n/)
        buffer = flush ? "" : frames.pop() || ""
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n")
          if (!data || data === "[DONE]") continue
          out.push(JSON.parse(data))
        }
      }
      for (const chunk of chunks) {
        buffer += decoder.decode(chunk, { stream: true })
        enqueueFrames(false)
        snapshots.push([...out])
      }
      buffer += decoder.decode()
      if (buffer.trim()) buffer += "\n\n"
      enqueueFrames(true)
      snapshots.push([...out])
      return snapshots
    }
    async function actual(chunks: Uint8Array[]): Promise<unknown[][]> {
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const body = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
      const response = new Response(body, { headers: { "x-vercel-ai-ui-message-stream": "v1" } }) as Response & { body: ReadableStream<Uint8Array> }
      const out: unknown[] = []
      const snapshots: unknown[][] = []
      const done = (async () => {
        const reader = uiMessageStreamFromResponse(response).getReader()
        for (let result = await reader.read(); !result.done; result = await reader.read()) out.push(result.value)
      })()
      for (const chunk of chunks) {
        controller.enqueue(chunk)
        await new Promise(resolve => setImmediate(resolve))
        snapshots.push([...out])
      }
      controller.close()
      await done
      snapshots.push([...out])
      return snapshots
    }
    for (let seed = 1; seed <= 500; seed++) {
      let state = seed * 2654435761 % 4294967296
      const random = (max: number) => {
        state = (state * 1664525 + 1013904223) % 4294967296
        return state % max
      }
      let text = ""
      for (let frame = random(8) + 1; frame > 0; frame--) {
        const payload = payloads[random(payloads.length)]!
        const kind = random(6)
        const body = kind === 0 ? "data: [DONE]"
          : kind === 1 ? ": keep-alive"
            : kind === 2 ? `event: message\ndata: {"multi":\ndata: ${random(100)}}`
              : kind === 3 ? `data:${payload}`
                : `data: ${payload}`
        text += body + (frame === 1 && random(3) === 0 ? "" : separators[random(separators.length)]!)
      }
      const bytes = new TextEncoder().encode(text)
      const chunks: Uint8Array[] = []
      for (let offset = 0; offset < bytes.length;) {
        const size = random(5) === 0 ? bytes.length : random(7) + 1
        chunks.push(bytes.slice(offset, offset + size))
        offset += size
      }
      let expected: unknown
      try { expected = reference(chunks) }
      catch (error) { expected = String(error) }
      let received: unknown
      try { received = await actual(chunks) }
      catch (error) { received = String(error) }
      expect(received, `seed ${seed}`).toEqual(expected)
    }
  })

  it("keeps a 4 MiB frame delivered in 64 KiB chunks linear", async () => {
    const bytes = new TextEncoder().encode(`data: {"text":"${"x".repeat(4 * 1024 * 1024)}"}\r\n\r\ndata: [DONE]\n\n`)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 65_536) controller.enqueue(bytes.slice(offset, offset + 65_536))
        controller.close()
      },
    })
    const response = new Response(body, { headers: { "x-vercel-ai-ui-message-stream": "v1" } }) as Response & { body: ReadableStream<Uint8Array> }
    const reader = uiMessageStreamFromResponse(response).getReader()
    const first = await reader.read()
    expect((first.value as { text: string }).text).toHaveLength(4 * 1024 * 1024)
    expect((await reader.read()).done).toBe(true)
  })
})

it("keeps all reported UI steps when a client cancels with a reason", async () => {
  const rendered = {
    toUIMessageStream: () => new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "finish-step", usage: { totalTokens: 150 } })
        controller.enqueue({ type: "finish-step", usage: { totalTokens: 5 } })
      },
    }),
  }
  const outcomes: unknown[] = []
  const output = await finalizeUiMessageStreamOutput(rendered, true, (outcome, _text, record) => {
    outcomes.push([outcome, record?.usage?.totalTokens])
  })
  if (!(output.value instanceof ReadableStream)) throw new Error("Expected a UI stream")
  const reader = output.value.getReader()
  await reader.read()
  await reader.read()
  await reader.cancel("client disconnected")
  expect(outcomes).toEqual([[{ completed: false, failed: false, reason: "client disconnected" }, 155]])
})
