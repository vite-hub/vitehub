import vm from "node:vm"
import { describe, expect, it, vi } from "vitest"
import { capabilityDataEqual, isBuiltinObject, snapshotCapabilityData } from "../src/internal/capability-data-snapshot.ts"
import { applyCapabilityToolTransforms, defineCapability, normalizeCapabilities, resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { setHostObservability } from "../src/internal/observability-host.ts"
import { applyStreamEvent, createMessage, isArrayBufferValue, isAttachmentData, isBlobValue, isUint8ArrayValue, validateMessage, type Message } from "../src/messages.ts"
import { validateToolInput } from "../src/provider-agent.ts"
import { toJsonCompatibleValue } from "../src/tool-runtime.ts"
import { defineBaseAgent } from "../src/definition/base-agent.ts"
import { baseAgentResolve } from "../src/definition/base-agent-keys.ts"
import type { AgentCapabilityDefinition, AgentToolDefinition, AgentToolSet } from "../src/types.ts"

function runtime() {
  return { capabilities: {}, memo: vi.fn(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: vi.fn() }
}

describe("capability data snapshot fast paths and bad conditions", () => {
  it("handles plain objects, null-prototype records, arrays, and every built-in type", () => {
    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { key: "value" })
    const date = new Date("2026-06-01T12:00:00.000Z")
    const regex = /hello/gi
    regex.lastIndex = 3
    const url = new URL("https://example.test/a?b=1")
    const params = new URLSearchParams("x=1&y=2")
    const map = new Map<unknown, unknown>([["k", { n: 1 }]])
    const set = new Set<unknown>(["a", 2])
    const buffer = new Uint8Array([1, 2, 3]).buffer
    const bytes = new Uint8Array([4, 5, 6])
    const payload = { plain: { nested: [1, 2, { ok: true }] }, nullProto, date, regex, url, params, map, set, buffer, bytes }

    const snapshot = snapshotCapabilityData(payload)
    expect(capabilityDataEqual(payload, snapshot)).toBe(true)

    date.setUTCFullYear(2027)
    expect(capabilityDataEqual(payload, snapshot)).toBe(false)
    date.setUTCFullYear(2026)
    expect(capabilityDataEqual(payload, snapshot)).toBe(true)

    regex.lastIndex = 0
    expect(capabilityDataEqual(payload, snapshot)).toBe(false)
    regex.lastIndex = 3

    params.append("z", "3")
    expect(capabilityDataEqual(payload, snapshot)).toBe(false)
    params.delete("z")

    new Uint8Array(buffer)[0] = 9
    expect(capabilityDataEqual(payload, snapshot)).toBe(false)
    new Uint8Array(buffer)[0] = 1
    expect(capabilityDataEqual(payload, snapshot)).toBe(true)
  })

  it("handles Date subclasses, fake prototypes, Proxies, and cross-realm objects", () => {
    class CustomDate extends Date {}
    const subDate = new CustomDate("2026-01-01T00:00:00.000Z")
    const fakeDate = Object.create(Date.prototype)
    const dateProxy = new Proxy(new Date("2026-01-01T00:00:00.000Z"), {})
    const throwingProxy = new Proxy({}, { getPrototypeOf() { throw new Error("trap") } })
    const crossDate = vm.runInNewContext("new Date('2026-01-01T00:00:00.000Z')") as Date
    const crossBytes = vm.runInNewContext("new Uint8Array([7, 8, 9])") as Uint8Array

    expect(isBuiltinObject({}, "[object Date]")).toBe(false)
    expect(isBuiltinObject([], "[object Map]")).toBe(false)
    expect(isBuiltinObject(subDate, "[object Date]")).toBe(true)
    expect(isBuiltinObject(fakeDate, "[object Date]")).toBe(false)
    expect(isBuiltinObject(dateProxy, "[object Date]")).toBe(false)
    expect(isBuiltinObject(throwingProxy, "[object Date]")).toBe(false)
    expect(isBuiltinObject(crossDate, "[object Date]")).toBe(true)

    const snapSub = snapshotCapabilityData(subDate)
    expect(capabilityDataEqual(subDate, snapSub)).toBe(true)
    subDate.setUTCFullYear(2030)
    expect(capabilityDataEqual(subDate, snapSub)).toBe(false)

    const snapBytes = snapshotCapabilityData(crossBytes)
    expect(capabilityDataEqual(crossBytes, snapBytes)).toBe(true)
    crossBytes[0] = 99
    expect(capabilityDataEqual(crossBytes, snapBytes)).toBe(false)
    expect(snapshotCapabilityData(dateProxy)).toBe(dateProxy)
  })
})

describe("messages brand guards and incremental text-delta validation", () => {
  it("guards attachment checks against primitives, plain records, proxies, and cross-realm values", () => {
    const crossBuffer = vm.runInNewContext("new Uint8Array([1, 2]).buffer") as ArrayBuffer
    const crossBytes = vm.runInNewContext("new Uint8Array([1, 2])") as Uint8Array
    const blob = new Blob(["abc"])
    const fakeBuffer = Object.create(ArrayBuffer.prototype)
    const fakeBytes = Object.create(Uint8Array.prototype)
    const throwingProxy = new Proxy({}, { getPrototypeOf() { throw new Error("trap") } })

    for (const invalid of [undefined, null, 0, false, {}, [], Object.create(null), fakeBuffer, fakeBytes, throwingProxy, new DataView(new ArrayBuffer(4))]) {
      expect(isBlobValue(invalid)).toBe(false)
      expect(isArrayBufferValue(invalid)).toBe(false)
      expect(isUint8ArrayValue(invalid)).toBe(false)
      expect(isAttachmentData(invalid)).toBe(false)
    }

    expect(isBlobValue(blob)).toBe(true)
    expect(isArrayBufferValue(blob)).toBe(false)
    expect(isUint8ArrayValue(blob)).toBe(false)
    expect(isAttachmentData(blob)).toBe(true)
    expect(isAttachmentData(crossBuffer)).toBe(true)
    expect(isAttachmentData(crossBytes)).toBe(true)
    expect(isAttachmentData(new Uint8Array(0))).toBe(false)
    expect(isAttachmentData(new ArrayBuffer(0))).toBe(false)
  })

  it("fast-paths valid text-delta appends while still rejecting invalid stream events or mutated messages", () => {
    let messages: Message[] = [createMessage({
      id: "msg-1",
      role: "assistant",
      parts: [
        { type: "tool-call", id: "c1", name: "lookup", state: "proposed", input: { q: "x" } },
        { type: "tool-result", id: "c1", name: "lookup", state: "completed", output: { rows: [1, 2, 3] } },
        { type: "text", id: "t1", text: "Hello" },
      ],
    })]

    for (let i = 0; i < 20; i++) {
      messages = applyStreamEvent(messages, { type: "text-delta", id: "t1", messageId: "msg-1", text: ` ${i}` })
    }
    expect(messages[0]?.parts[2]).toEqual({ type: "text", id: "t1", text: `Hello ${Array.from({ length: 20 }, (_, i) => i).join(" ")}` })
    expect(() => validateMessage(messages[0]!)).not.toThrow()

    const previous = structuredClone(messages)
    expect(() => applyStreamEvent(messages, { type: "text-delta", id: "t1", messageId: "msg-1", text: undefined as unknown as string })).toThrow()
    expect(messages).toEqual(previous)
    expect(() => applyStreamEvent(messages, { type: "text-delta", id: "t2", messageId: "msg-1", text: undefined as unknown as string })).toThrow()
    expect(() => applyStreamEvent(messages, { type: "text-delta", id: "t1", messageId: "msg-1", role: "invalid" as "assistant", text: "x" })).toThrow()

    messages[0]!.parts[0] = { type: "text", text: "replacement" }
    expect(() => applyStreamEvent(messages, { type: "text-delta", id: "t1", messageId: "msg-1", text: "!" })).toThrow("must follow a matching tool-call")

    const mutated = { ...messages[0]!, createdAt: new Date() as unknown as string }
    expect(() => applyStreamEvent([mutated], { type: "text-delta", id: "t1", messageId: "msg-1", text: "!" })).toThrow("must be serialized before storing")
  })
})

describe("capability runtime hooks, normalization cache, and O(T) MCP transforms", () => {
  it("still invokes capability hooks, agent hooks, and hook observers when present", async () => {
    const events: string[] = []
    const observed: string[] = []
    const cap = defineCapability({
      id: "alpha",
      hooks: {
        "capability:prepare"() { expect(this).toBeDefined(); events.push("cap:prepare") },
      },
    })
    await resolveAgentCapabilities({
      capabilities: [cap],
      hooks: {
        "capability:prepare:after"() { expect(this).toBeDefined(); events.push("agent:prepare:after") },
        "hook:observe": (event) => { observed.push(event.name) },
      },
    }, runtime(), { prompt: "hi" })

    expect(events).toEqual(["cap:prepare", "agent:prepare:after"])
    expect(observed).toContain("capability:prepare")
    expect(observed).toContain("capability:prepare:after")
  })

  it("updates normalizeCapabilities results when host observability or array contents change", () => {
    const capA = defineCapability({ id: "cap-a" })
    const capB = defineCapability({ id: "cap-b" })
    const list: AgentCapabilityDefinition[] = [capA]
    expect(normalizeCapabilities(list).map(c => c.id)).toEqual(["cap-a"])

    list.push(capB)
    expect(normalizeCapabilities(list).map(c => c.id)).toEqual(["cap-a", "cap-b"])

    const obsCap = defineCapability({ id: "host-obs" })
    try {
      setHostObservability({ capability: obsCap, status: () => ({ enabled: true }) } as never)
      expect(normalizeCapabilities(list).map(c => c.id)).toEqual(["cap-a", "cap-b", "host-obs"])
    }
    finally {
      setHostObservability(undefined)
    }
    expect(normalizeCapabilities(list).map(c => c.id)).toEqual(["cap-a", "cap-b"])
  })

  it("drops removed nested capabilities when the resolver reuses its list", () => {
    const children = [defineCapability({ id: "child" })]
    const list = [defineCapability({ id: "parent", capabilities: children })]
    expect(normalizeCapabilities(list).map(item => item.id)).toEqual(["child", "parent"])
    children.pop()
    expect(normalizeCapabilities(list).map(item => item.id)).toEqual(["parent"])
  })

  it("preserves MCP provenance and original names across renames and rejects unattributed replacements", async () => {
    const initial: AgentToolSet = {
      first: { name: "first", metadata: { mcpServer: "srv", originalName: "read" } },
      duplicate: { name: "duplicate", metadata: { mcpServer: "srv", originalName: "read" } },
      local: { name: "local" },
    }
    const renamed = await applyCapabilityToolTransforms(initial, [
      tools => ({
        renamedFirst: { name: "renamedFirst", metadata: { mcpServer: "srv", originalName: "read" } },
        local: tools!.local!,
      }),
    ])
    expect(renamed.originalNames.get("renamedFirst")).toBe("first")
    expect(renamed.originalNames.get("local")).toBe("local")

    await expect(applyCapabilityToolTransforms(initial, [
      () => ({ sneaky: { name: "sneaky" } }),
    ])).rejects.toThrow(/sneaky/)
  })
})

describe("cached JSON-Schema tool input validation", () => {
  it("reuses compiled validators per schema object and enforces constraints", async () => {
    const schema = {
      type: "object" as const,
      required: ["query"],
      properties: {
        query: { type: "string" as const, minLength: 2 },
        limit: { type: "integer" as const, minimum: 1 },
      },
      additionalProperties: false,
    }
    const tool: AgentToolDefinition = { name: "search", inputSchema: schema }
    const otherTool: AgentToolDefinition = {
      name: "count",
      inputSchema: { type: "object" as const, required: ["n"], properties: { n: { type: "number" as const } } },
    }

    await expect(validateToolInput(tool, { query: "ok", limit: 5 })).resolves.toEqual({ query: "ok", limit: 5 })
    await expect(validateToolInput(tool, { query: "ok2" })).resolves.toEqual({ query: "ok2" })
    await expect(validateToolInput(tool, { query: "a" })).rejects.toThrow('Invalid input for Agent tool "search"')
    await expect(validateToolInput(tool, { query: "ok", extra: true })).rejects.toThrow('Invalid input for Agent tool "search"')
    schema.required = ["query", "limit"]
    await expect(validateToolInput(tool, { query: "ok" })).rejects.toThrow('Invalid input for Agent tool "search"')
    await expect(validateToolInput(otherTool, { n: 3 })).resolves.toEqual({ n: 3 })
    await expect(validateToolInput(otherTool, { n: "bad" })).rejects.toThrow('Invalid input for Agent tool "count"')
  })
})

describe("toJsonCompatibleValue fast paths and bad conditions", () => {
  it("preserves exact JSON conversion semantics for primitives, plain structures, and exotic values", () => {
    const plain = { a: "text", b: 42, c: true, d: null, e: [1, "two", { nested: false }] }
    expect(toJsonCompatibleValue(plain)).toEqual(plain)

    const shared = { ok: true }
    const dag = { first: shared, second: shared }
    const snapshot = toJsonCompatibleValue(dag)
    shared.ok = false
    expect(snapshot).toEqual({ first: { ok: true }, second: { ok: true } })

    expect(toJsonCompatibleValue(undefined)).toBeNull()
    expect(toJsonCompatibleValue(null)).toBeNull()
    expect(toJsonCompatibleValue("hello")).toBe("hello")
    expect(toJsonCompatibleValue(true)).toBe(true)
    expect(toJsonCompatibleValue(false)).toBe(false)
    expect(toJsonCompatibleValue(Number.NaN)).toBeNull()
    expect(toJsonCompatibleValue(Number.POSITIVE_INFINITY)).toBeNull()
    expect(toJsonCompatibleValue(Number.NEGATIVE_INFINITY)).toBeNull()
    expect(Object.is(toJsonCompatibleValue(-0), 0)).toBe(true)
    expect(toJsonCompatibleValue(123n)).toBe("123")
    const callable = Object.assign(() => 1, { toJSON: () => "serialized" })
    expect(toJsonCompatibleValue(callable)).toBe("serialized")
    expect(toJsonCompatibleValue(() => 1)).toContain("1")
    expect(toJsonCompatibleValue(Symbol("s"))).toBe("Symbol(s)")

    const date = new Date("2026-01-02T03:04:05.000Z")
    expect(toJsonCompatibleValue(date)).toBe("2026-01-02T03:04:05.000Z")
    expect(toJsonCompatibleValue({ a: 1, b: undefined, c: Number.NaN, d: -0 })).toEqual({ a: 1, c: null, d: 0 })
    expect(Object.is((toJsonCompatibleValue({ d: -0 }) as { d: number }).d, 0)).toBe(true)

    const withToJson = { hidden: 1, toJSON() { return { serialized: true } } }
    expect(toJsonCompatibleValue(withToJson)).toEqual({ serialized: true })

    const circular: Record<string, unknown> = { a: 1 }
    circular.self = circular
    expect(toJsonCompatibleValue(circular)).toBe("[object Object]")

    const sparse: unknown[] = [1]
    sparse[2] = 3
    expect(toJsonCompatibleValue(sparse)).toEqual([1, null, 3])

    const arrWithProp = Object.assign([1, 2], { extra: "drop" })
    expect(toJsonCompatibleValue(arrWithProp)).toEqual([1, 2])
    expect("extra" in (toJsonCompatibleValue(arrWithProp) as object)).toBe(false)

    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 })
    const convertedNullProto = toJsonCompatibleValue(nullProto)
    expect(convertedNullProto).toEqual({ a: 1 })
    expect(Object.getPrototypeOf(convertedNullProto)).toBe(Object.prototype)
  })
})

describe("defineBaseAgent model adapter memoization", () => {
  it("reuses the same AI SDK adapter across repeated invocations", async () => {
    const fakeModel = {
      specificationVersion: "v3" as const,
      provider: "test",
      modelId: "memo-test",
      supportedUrls: {},
      doGenerate: async () => { throw new Error("unused") },
      doStream: async () => { throw new Error("unused") },
    }
    const definition = defineBaseAgent({ driver: { model: fakeModel as never } }) as unknown as Record<symbol, (ctx: unknown) => Promise<unknown>>
    const resolve = definition[baseAgentResolve]!
    const first = await resolve(runtime())
    const second = await resolve(runtime())
    expect(first).toBe(second)
  })
})
