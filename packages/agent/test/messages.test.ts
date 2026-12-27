import { describe, expect, expectTypeOf, it } from "vitest"

import { attachmentStringByteLength, attachmentStringBytes, createAgentChatData, getToolInvocations } from "../src/messages.ts"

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
