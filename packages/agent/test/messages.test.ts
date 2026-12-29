import { describe, expect, expectTypeOf, it } from "vitest"

import { applyStreamEvent, attachmentStringByteLength, attachmentStringBytes, createAgentChatData, createMessage, getToolInvocations } from "../src/messages.ts"

describe("createAgentChatData", () => {
  it("derives the latest values from native data parts", () => {
    const data = createAgentChatData([
      { data: { title: "Provisional" }, id: "title", type: "data-title" },
      { data: { summary: "Checking inventory" }, type: "data-progress-summary" },
      { data: { title: "Inventory health" }, id: "title", type: "data-title" },
      { data: { internal: true }, type: "data" },
    ])

    expect(data.get("title")).toEqual({ title: "Inventory health" })
    expect(data.get("title", "title")).toBe("Inventory health")
    expectTypeOf(data.get("title")).toEqualTypeOf<{ title: string, type: "title" } | undefined>()
    expectTypeOf(data.get("title", "title")).toEqualTypeOf<string | undefined>()
    expectTypeOf(data.get("unregistered")).toEqualTypeOf<unknown>()
    expectTypeOf(data.get("unregistered", "field")).toEqualTypeOf<unknown>()
    expect(data.entries()).toEqual([
      ["title", { title: "Inventory health" }],
      ["progress-summary", { summary: "Checking inventory" }],
    ])
  })
})

describe("getToolInvocations", () => {
  it("associates approval requests with their tool calls", () => {
    expect(getToolInvocations({
      id: "message-1",
      parts: [
        { id: "call-1", input: { path: "README.md" }, name: "write", state: "proposed", type: "tool-call" },
        { id: "approval-1", name: "write", toolCallId: "call-1", type: "approval-request" },
      ],
      role: "assistant",
    })).toEqual([{
      id: "call-1",
      input: { path: "README.md" },
      name: "write",
      state: "approval-required",
    }])
  })
})

describe("string attachments", () => {
  it.each(["100% ready", "π 😀 \uD800", "data:text/plain,%25😀"])("counts text bytes for %j", (value) => {
    expect(attachmentStringByteLength(value, "text/plain")).toBe(attachmentStringBytes(value, "text/plain").byteLength)
  })

  it.each([
    ["", []],
    ["AA==", [0]],
    ["+/8=", [251, 255]],
    ["-_8", [251, 255]],
    ["data:image/png;BASE64,\u00A0+\n/8= ", [251, 255]],
    ["YQ= \t=\n", [97]],
  ] as const)("counts and decodes %j", (value, bytes) => {
    expect(attachmentStringByteLength(value, "image/png")).toBe(bytes.length)
    expect(attachmentStringBytes(value, "image/png")).toEqual(Uint8Array.from(bytes))
  })

  it("counts code points in malformed input and rejects it on decode", () => {
    expect(attachmentStringByteLength("😀AA", "image/png")).toBe(2)
    for (const value of ["😀AA", "A", "A===", "A!AA"]) {
      expect(() => attachmentStringBytes(value, "image/png")).toThrow()
    }
  })
})

describe("applyStreamEvent incremental validation and immutability", () => {
  it("clones only the active message and updated parts without mutating caller inputs", () => {
    const first = createMessage({ id: "msg-1", role: "user", text: "Hello" })
    const initialText = { id: "text-0", text: "Hi", type: "text" as const }
    const initialCall = { id: "call-1", input: { step: 1 }, name: "lookup", state: "running" as const, type: "tool-call" as const }
    const active = createMessage({ id: "msg-2", parts: [initialCall, initialText], role: "assistant" })
    const messages = [first, active]

    const afterDelta = applyStreamEvent(messages, { id: "text-0", messageId: "msg-2", text: " there", type: "text-delta" })
    expect(afterDelta[0]).toBe(first)
    expect(afterDelta[1]).not.toBe(active)
    expect(initialText.text).toBe("Hi")
    expect(afterDelta[1]?.parts[1]).toEqual({ id: "text-0", text: "Hi there", type: "text" })

    const afterCallUpdate = applyStreamEvent(afterDelta, { id: "call-1", input: { step: 2 }, messageId: "msg-2", name: "lookup", type: "tool-call" })
    expect(initialCall.input).toEqual({ step: 1 })
    expect(afterCallUpdate[1]?.parts[0]).toMatchObject({ id: "call-1", input: { step: 2 } })
  })

  it("rejects unserializable tool-result payloads and unmatched tool-result or approval-decision events", () => {
    const openCall = createMessage({
      id: "msg-a",
      parts: [
        { id: "call-1", input: { q: "x" }, name: "search", state: "proposed", type: "tool-call" },
        { id: "appr-1", name: "deploy", type: "approval-request" },
      ],
      role: "assistant",
    })
    const base = [openCall]

    for (const badOutput of [1n, () => {}, new Date(), Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => applyStreamEvent(base, {
        id: "call-1",
        messageId: "msg-a",
        name: "search",
        output: badOutput,
        type: "tool-result",
      })).toThrow()
    }
    expect(openCall.parts).toHaveLength(2)

    expect(() => applyStreamEvent(base, {
      id: "missing-call",
      messageId: "msg-a",
      name: "search",
      output: { ok: true },
      type: "tool-result",
    })).toThrow(/must follow a matching tool-call or approval-request/)

    const closed = applyStreamEvent(base, { id: "call-1", messageId: "msg-a", name: "search", output: { ok: true }, type: "tool-result" })
    expect(() => applyStreamEvent(closed, { id: "call-1", messageId: "msg-a", name: "search", output: { ok: true }, type: "tool-result" }))
      .toThrow(/must follow a matching tool-call or approval-request/)
    const nextCall = applyStreamEvent(closed, { id: "call-2", input: { q: "y" }, messageId: "msg-a", name: "search", type: "tool-call" })
    const nextClosed = applyStreamEvent(nextCall, { id: "call-2", messageId: "msg-a", name: "search", output: { ok: 2 }, type: "tool-result" })
    expect(nextClosed[0]?.parts.at(-1)).toMatchObject({ id: "call-2", output: { ok: 2 }, type: "tool-result" })

    expect(() => applyStreamEvent(base, { approved: true, id: "missing-appr", messageId: "msg-a", type: "approval-decision" }))
      .toThrow(/must follow a matching approval-request/)
    expect(() => applyStreamEvent(base, { approved: "yes" as unknown as boolean, id: "appr-1", messageId: "msg-a", type: "approval-decision" }))
      .toThrow(/must be a boolean/)

    expect(() => applyStreamEvent([], { id: "orphan", name: "search", output: { ok: true }, type: "tool-result" }))
      .toThrow(/must follow a matching tool-call or approval-request/)

    expect(() => applyStreamEvent(base, { messageId: "msg-a", role: "invalid" as unknown as "assistant", text: "x", type: "text-delta" }))
      .toThrow(/Unsupported message role/)
  })
})
